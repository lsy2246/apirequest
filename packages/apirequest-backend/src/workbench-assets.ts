import { randomUUID } from 'node:crypto';
import {
  copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { RequestHandler } from 'express';

const day = 86_400_000;
const assetName = /^[\w.-]+-[\w-]{8,}\.(?:js|css|wasm|woff2?|ttf|svg|png|webp)(?:\.(?:br|gz))?$/;
const manifestName = /^index-[\w-]+\.js\.json$/;

// 只自动识别现有的 releases/<版本>/web 布局。自定义目录由部署方指定，不能公开共享目录本身。
export function webAssetStore(root: string, configured?: string) {
  if (configured) return resolve(configured);
  const web = realpathSync(root);
  const releases = dirname(dirname(web));
  if (basename(web) === 'web' && basename(releases) === 'releases')
    return join(dirname(releases), 'shared', 'workbench-assets');
}

function replaceFile(file: string, content: string) {
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, content, { flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function webEntry(root: string): string {
  const { entry } = JSON.parse(readFileSync(join(root, 'frontend-version.json'), 'utf8'));
  if (typeof entry !== 'string' || !/^\/assets\/index-[\w-]+\.js$/.test(entry))
    throw new Error('Invalid workbench entry');
  return entry;
}

// 同名不可变 URL 必须对应同一内容。先写临时文件再原子发布，不能覆盖旧标签页仍在引用的资源。
export function stageWebAssets(root: string, store: string) {
  const entry = webEntry(root);
  const source = join(root, 'assets');
  const assets = readdirSync(source).filter(name => assetName.test(name)).sort();
  if (!assets.includes(basename(entry))) throw new Error('Missing workbench entry');
  const dir = join(store, 'assets');
  mkdirSync(dir, { recursive: true });
  for (const name of assets) {
    const src = join(source, name);
    const dest = join(dir, name);
    if (!lstatSync(src).isFile()) throw new Error('Invalid asset: ' + name);
    if (existsSync(dest)) {
      if (!lstatSync(dest).isFile() || !readFileSync(src).equals(readFileSync(dest)))
        throw new Error('Immutable asset conflict: ' + name);
      continue;
    }
    const temp = dest + '.' + randomUUID();
    try {
      copyFileSync(src, temp);
      linkSync(temp, dest);
    } finally {
      rmSync(temp, { force: true });
    }
  }
  const manifest = basename(entry) + '.json';
  replaceFile(join(store, manifest), JSON.stringify(assets));
  return manifest;
}

// 仅回收过期清单独占的文件。先完整读取所有清单，解析异常时保留资源。
export function pruneWebAssets(store: string, now = Date.now()) {
  const active = readFileSync(join(store, 'active'), 'utf8');
  if (!manifestName.test(active) || !existsSync(join(store, active)))
    throw new Error('Missing active asset manifest');
  const keep = new Set<string>();
  const stale = new Set<string>();
  const expired: string[] = [];
  for (const name of readdirSync(store).filter(name => manifestName.test(name))) {
    const file = join(store, name);
    const assets: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(assets) || !assets.every(item => typeof item === 'string' && assetName.test(item)))
      throw new Error('Invalid asset manifest: ' + name);
    const retire = name !== active && now - statSync(file).mtimeMs >= 7 * day;
    if (retire) expired.push(file);
    for (const asset of assets) (retire ? stale : keep).add(asset);
  }
  for (const name of stale) {
    if (!keep.has(name)) rmSync(join(store, 'assets', name), { force: true });
  }
  for (const file of expired) rmSync(file);
}

export function activateWebAssets(root: string, store: string) {
  const manifest = stageWebAssets(root, store);
  const active = join(store, 'active');
  if (existsSync(active)) {
    const previous = readFileSync(active, 'utf8');
    // 保留期从下线时算起，即便旧版本已经连续运行数月也不能立即清理。
    if (manifestName.test(previous) && previous !== manifest) {
      const now = new Date();
      utimesSync(join(store, previous), now, now);
    }
  }
  replaceFile(active, manifest);
  const prune = () => {
    try {
      pruneWebAssets(store);
    } catch (error) {
      console.warn('Workbench asset cleanup skipped', error);
    }
  };
  prune();
  return setInterval(prune, day).unref();
}

// 仅允许构建产生的带哈希文件名，禁止通过共享目录访问源码映射、配置、HTML 或其他版本的清单。
export function retainedWebAssets(store: string): RequestHandler {
  return (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method) || !req.path.startsWith('/assets/')) return next();
    const name = req.path.slice('/assets/'.length);
    if (!assetName.test(name) || /\.(br|gz)$/.test(name)) return next();
    let file = join(store, 'assets', name);
    if (!existsSync(file) || !lstatSync(file).isFile()) return next();
    res.vary('Accept-Encoding');
    if (!req.headers.range) {
      const encoding = req.acceptsEncodings('br', 'gzip');
      const compressed = file + (encoding === 'br' ? '.br' : '.gz');
      if (encoding && existsSync(compressed) && lstatSync(compressed).isFile()) {
        res.setHeader('Content-Encoding', encoding);
        res.type(name);
        file = compressed;
      }
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(file, error => { if (error) next(error); });
  };
}

// 发布脚本可在切换 current 前预先登记旧版和新版。激活及回收只由实际启动的服务执行。
if (require.main === module) {
  const [, , store, ...roots] = process.argv;
  if (!store || !roots.length) throw new Error('Usage: workbench-assets.js <store> <web-root> ...');
  for (const root of roots) stageWebAssets(realpathSync(root), resolve(store));
}
