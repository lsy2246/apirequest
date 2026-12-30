import express from 'express';
import request from 'supertest';
import { existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { activateWebAssets, pruneWebAssets, retainedWebAssets, stageWebAssets, webAssetStore } from './workbench-assets';

let dir: string;
let store: string;
const day = 86400000;

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'workbench-assets-'));
  store = join(dir, 'shared', 'workbench-assets');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function build(id: string) {
  const root = join(dir, 'releases', id, 'web');
  const assets = join(root, 'assets');
  const entry = '/assets/index-' + id + '.js';
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(root, 'frontend-version.json'), JSON.stringify({ entry }));
  writeFileSync(join(root, 'index.html'), id);
  writeFileSync(join(root, entry), id);
  writeFileSync(join(assets, 'shared-aaaaaaaa.css'), 'shared');
  writeFileSync(join(assets, 'history-' + id + '.js'), 'history-' + id);
  writeFileSync(join(assets, 'history-' + id + '.js.gz'), gzipSync('history-' + id));
  writeFileSync(join(assets, 'history-' + id + '.js.map'), 'private map');
  return root;
}

it('keeps old lazy imports available without publishing older HTML, maps or metadata', async () => {
  const old = build('11111111');
  const next = build('22222222');
  symlinkSync(join(dir, 'releases/22222222'), join(dir, 'current'));
  expect(webAssetStore(join(dir, 'current/web'))).toBe(store);
  stageWebAssets(old, store);
  clearInterval(activateWebAssets(next, store));
  rmSync(old, { recursive: true });
  const app = express().use(express.static(next)).use(retainedWebAssets(store));
  await request(app).get('/assets/history-11111111.js').set('Accept-Encoding', 'gzip')
    .expect(200, 'history-11111111').expect('Content-Encoding', 'gzip').expect('Cache-Control', /immutable/);
  await request(app).get('/assets/history-11111111.js').set('Range', 'bytes=0-6').expect(206, 'history');
  await request(app).head('/assets/history-11111111.js').expect(200);
  await request(app).get('/assets/history-11111111.js.map').expect(404);
  await request(app).get('/assets/index-11111111.js.json').expect(404);
  await request(app).get('/assets/unknown-11111111.js').expect(404);
  await request(app).get('/index.html').expect(200, '22222222');
  await request(app).get('/frontend-version.json').expect(200, { entry: '/assets/index-22222222.js' });
});

it('starts the seven days at retirement and keeps every file shared with the current build', () => {
  clearInterval(activateWebAssets(build('11111111'), store));
  const old = join(store, 'index-11111111.js.json');
  utimesSync(old, new Date(0), new Date(0));
  clearInterval(activateWebAssets(build('22222222'), store));
  const exists = (name: string) => existsSync(join(store, 'assets', name));
  pruneWebAssets(store, Date.now() + 6 * day);
  expect(exists('history-11111111.js')).toBe(true);
  pruneWebAssets(store, Date.now() + 8 * day);
  expect(exists('history-11111111.js')).toBe(false);
  expect(exists('history-11111111.js.gz')).toBe(false);
  expect(exists('history-22222222.js')).toBe(true);
  expect(exists('shared-aaaaaaaa.css')).toBe(true);
  expect(existsSync(old)).toBe(false);
});

it('rejects conflicting immutable content before changing the active release', () => {
  clearInterval(activateWebAssets(build('11111111'), store));
  const next = build('22222222');
  writeFileSync(join(next, 'assets/shared-aaaaaaaa.css'), 'bad change');
  expect(() => stageWebAssets(next, store)).toThrow('Immutable asset conflict');
  expect(readFileSync(join(store, 'active'), 'utf8')).toBe('index-11111111.js.json');
  expect(readFileSync(join(store, 'assets/shared-aaaaaaaa.css'), 'utf8')).toBe('shared');
});
