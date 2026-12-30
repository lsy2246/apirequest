import { exportTables } from '../data-tables/portable'
import { tableOptions,tableDependencies,tableScope,tableCopy } from '@apirequest/data'
import { capacityLimit } from 'src/capacity/capacity.service';
import { requestPayload } from 'src/request-payload';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Interval } from '@nestjs/schedule';
import { CaseSchema, EnvironmentVariable, GlobalEnvironment, createWorkbenchCloud, workbenchSyncModel as model, type Connection } from '@apirequest/data';
import { LOCAL_WORKSPACE_UID } from 'src/auth/local-workspace/policy';
import { PrismaService } from 'src/prisma/prisma.service';
import { decrypt, encrypt } from 'src/utils';
import { WorkbenchDataSyncService } from './data-sync.service';
import { object } from './contract';

const kind = 'cloud_sync_settings';
const modules: Record<string, model.Entry['kind'][]> = {
  interfaces: ['collection', 'request', 'load_test', 'websocket'],
  environments: ['environment'],
  automation: ['automation'],
  mock: ['mock'],
  tables: ['table'],
};
type State = {
  auto: boolean;
  connection: Connection;
  selected: string[];
  tableOptions?:Record<string,boolean>;
  baseline: Record<string, string>;
  lastSync?: string;
  error?: string;
};

type Prepared = {
  state: State;
  revision: number;
  expires: number;
  rows: model.SyncRow[];
  local: model.Entry[];
  remote: import('@apirequest/data').Remote;
  pack: model.ConfigPackage;
};

const decode = (value: string) => JSON.parse(decrypt(value)) as State;
const info = (state: State) => ({ auto: state.auto, lastSync: state.lastSync, error: state.error });

@Injectable()
export class WorkbenchCloudSync {
  private running = false;
  private readonly previews = new Map<string, Prepared>();
  constructor(private readonly prisma: PrismaService, private readonly data: WorkbenchDataSyncService) {}

  private async read(uid: string) {
    return this.prisma.workbenchConfig.findFirst({ where: { ownerUid: uid, kind } });
  }

  async configuration(uid:string) {
    const row=await this.read(uid);
    return {...(row ? decode(row.value) : {auto:false}), running:this.running};
  }

  async status(uid: string) {
    const row = await this.read(uid);
    return row ? { ...info(decode(row.value)), running: this.running } : { auto: false, running: false };
  }

  async configure(uid: string, input: unknown) {
    object(input);
    if (this.running) throw new ConflictException('自动同步正在运行，请稍后保存设置');
    const { auto, connection, selected, baseline, lastSync } = input;
    if (typeof auto !== 'boolean' || !Array.isArray(selected) || new Set(selected).size !== selected.length ||
      selected.some((value) => typeof value !== 'string'))
      throw new BadRequestException('无效的自动同步设置');
    object(connection);
    if (connection.provider !== 'webdav' && connection.provider !== 'google')
      throw new BadRequestException('无效的同步源');
    if (auto && (!selected.length || selected.some((value) => !Object.hasOwn(modules, value))))
      throw new BadRequestException('网页自动同步支持接口、环境、自动化测试、Mock 和数据表。设备偏好和抓包请使用手动同步。');

    const row = await this.read(uid);
    const previous = row ? decode(row.value) : undefined;
    const sameTarget = previous?.connection.provider === connection.provider &&
      previous.connection.url === connection.url && previous.connection.fileName === connection.fileName &&
      previous.connection.username === connection.username && previous.connection.account === connection.account &&
      previous.connection.clientId === connection.clientId;
    const state: State = { auto, connection: connection as Connection, selected, tableOptions:tableOptions(input.tableOptions), baseline: sameTarget ? previous.baseline : {} };
    if (sameTarget && previous.lastSync) state.lastSync = previous.lastSync;
    if (typeof lastSync === 'string' && Number.isFinite(Date.parse(lastSync)) &&
      (!state.lastSync || Date.parse(lastSync) > Date.parse(state.lastSync)) &&
      baseline && typeof baseline === 'object' && !Array.isArray(baseline)) {
      state.baseline = {};
      for (const [key, value] of Object.entries(baseline)) {
        if (key.length <= 512 && typeof value === 'string' && /^(missing|[a-f0-9]{64})$/.test(value))
          state.baseline[key] = value;
      }
      state.lastSync = lastSync;
    }
    const id = uid + ':cloud-sync';
    await this.prisma.workbenchConfig.upsert({
      where: { id },
      create: { id, ownerUid: uid, kind, value: encrypt(JSON.stringify(state)) },
      update: { value: encrypt(JSON.stringify(state)), revision: { increment: 1 } },
    });
    return info(state);
  }

  @Interval(60000)
  async tick() {
    if (this.running || [...this.previews.values()].some((preview) => preview.expires > Date.now())) return;
    this.running = true;
    try {
      const row = await this.read(LOCAL_WORKSPACE_UID);
      if (!row) return;
      const state = decode(row.value);
      if (!state.auto) return;
      try {
        await this.run(row.ownerUid, state);
        state.error = undefined;
        state.lastSync = new Date().toISOString();
      } catch (error) {
        state.error = error instanceof Error ? error.message : '自动同步失败';
      }
      await this.prisma.workbenchConfig.updateMany({
        where: { id: row.id, revision: row.revision, kind },
        data: { value: encrypt(JSON.stringify(state)), revision: { increment: 1 } },
      });
    } finally {
      this.running = false;
    }
  }

  private async prepare(uid: string, state: State) {
    const kinds = new Set(state.selected.flatMap((module) => modules[module] ?? []));
    const cloud = createWorkbenchCloud((input) => this.data.http(input));
    const [remote, raw] = await Promise.all([
      cloud.readCloud(state.connection),
      this.snapshot(uid, kinds,state.tableOptions),
    ]);
    const local = raw.map((entry) => model.sanitizeEntry(entry, false, true));
    const pack = remote.text === null ? model.makePackage([]) : await model.decodePackage(remote.text);
    const normalized = pack.entries.map((entry) => model.sanitizeEntry(tableScope(entry,state.tableOptions,undefined), false, true));
    const ids = model.mergeCatalog(local, normalized).filter((entry) => kinds.has(entry.kind)).map((entry) => entry.id);
    const rows = await model.compare(local, normalized, ids, state.baseline);
    return { rows, local: raw, remote, pack };
  }

  async preview(uid: string, input: unknown) {
    await this.configure(uid, input);
    const row = await this.read(uid);
    if (!row) throw new BadRequestException('请先保存同步设置');
    const state = decode(row.value);
    if (!state.selected.length || state.selected.some((value) => !Object.hasOwn(modules, value)))
      throw new BadRequestException('所选模块需要在设备上同步');
    const prepared = await this.prepare(uid, state);
    const token = randomUUID();
    const now = Date.now();
    for (const [key, value] of this.previews) if (value.expires <= now) this.previews.delete(key);
    while (this.previews.size >= capacityLimit('syncPreviewCount')) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(token, { ...prepared, state, revision: row.revision, expires: now + capacityLimit('syncPreviewMinutes') * 60000 });
    return {
      token,
      rows: prepared.rows,
      local: prepared.rows.flatMap((row) => row.local ? [row.local] : []),
    };
  }

  async commit(uid: string, input: unknown) {
    object(input);
    if (this.running) throw new ConflictException('同步正在运行，请稍后重试');
    const preview = typeof input.token === 'string' ? this.previews.get(input.token) : undefined;
    if (!preview || preview.expires <= Date.now() || !Array.isArray(input.choices))
      throw new BadRequestException('预览已失效，请重新预览');

    this.running = true;
    try {
      const document = await this.read(uid);
      if (!document || document.revision !== preview.revision)
        throw new ConflictException('工作区同步设置已变化，请重新预览');
      const kinds = new Set(preview.state.selected.flatMap((module) => modules[module] ?? []));
      const current = new Map((await this.snapshot(uid, kinds,preview.state.tableOptions)).map((entry) => [entry.id, model.sanitizeEntry(entry, false, true)]));
      const choices = new Map<string, model.SyncRow['choice']>();
      for (const value of input.choices) {
        if (!value || typeof value.id !== 'string' || !['local', 'remote', 'skip', 'both'].includes(value.choice))
          throw new BadRequestException('无效的同步选择');
        choices.set(value.id, value.choice);
      }
      for (const row of preview.rows) {
        if (await model.fingerprint(current.get(row.id)) !== await model.fingerprint(row.local))
          throw new ConflictException('本地配置已变化，请重新预览');
        if (row.status !== 'same') {
          row.choice = choices.get(row.id) ?? row.choice;
          if (!row.choice) throw new BadRequestException('请先处理全部冲突项');
        }
      }
      await this.apply(uid, preview.state, preview);
      preview.state.lastSync = new Date().toISOString();
      preview.state.error = undefined;
      await this.prisma.workbenchConfig.updateMany({
        where: { id: document.id, revision: document.revision },
        data: { value: encrypt(JSON.stringify(preview.state)), revision: { increment: 1 } },
      });
      this.previews.delete(input.token as string);
      return info(preview.state);
    } finally {
      this.running = false;
    }
  }

  private async run(uid: string, state: State) {
    const prepared = await this.prepare(uid, state);
    if (prepared.rows.some((row) => row.status === 'conflict'))
      throw new ConflictException('发现同步冲突，请到设置 → 数据管理中处理');
    await this.apply(uid, state, prepared);
  }

  private async apply(uid: string, state: State, prepared: Pick<Prepared, 'rows' | 'local' | 'remote' | 'pack'>) {
    const { pack, local: raw, remote, rows } = prepared;
    const cloud = createWorkbenchCloud((input) => this.data.http(input));
    const updated = new Map(pack.entries.map((entry) => [entry.id, entry]));
    const localRaw = new Map(raw.map((entry) => [entry.id, entry]));
    const downloads: model.Entry[] = [];
    const baseline = { ...state.baseline };
    for (const row of rows) {
      if (row.status === 'same') baseline[row.id] = await model.fingerprint(row.local);
      else if (row.choice === 'local' && row.local) {
        updated.set(row.id, tableScope(row.local,state.tableOptions,updated.get(row.id)));
        baseline[row.id] = await model.fingerprint(row.local);
      } else if (row.choice === 'both' && row.local && row.remote) {
        let duplicate = structuredClone(row.remote);
        const id = randomUUID();
        duplicate.id = duplicate.kind + ':' + id;
        duplicate.name += '（导入副本）';
        if(duplicate.kind==='table')duplicate=tableCopy(row.remote,id);
        else if (duplicate.kind === 'request') {
          const request = duplicate.data.request as Record<string, unknown>;
          request.name = duplicate.name;
          request._ref_id = id;
          delete request.id;
        } else {
          duplicate.data.name = duplicate.name;
          if ('id' in duplicate.data) duplicate.data.id = id;
        }
        downloads.push(model.restoreOmitted(duplicate, localRaw.get(row.id)));
        updated.set(row.id, tableScope(row.local,state.tableOptions,updated.get(row.id)));
        updated.set(duplicate.id, duplicate);
        baseline[row.id] = await model.fingerprint(row.local);
        baseline[duplicate.id] = await model.fingerprint(duplicate);
      } else if (row.choice === 'remote' && row.remote) {
        if (row.remote.deleted) throw new ConflictException('删除项需要在同步预览中处理');
        downloads.push(model.restoreOmitted(row.remote, localRaw.get(row.id)));
        baseline[row.id] = await model.fingerprint(row.remote);
      }
    }
    if (downloads.length) await this.data.importWorkspace(uid, { entries: downloads, dryRun: true });
    const entries = [...updated.values()].sort((a, b) => a.id.localeCompare(b.id));
    if (model.canonical(entries) !== model.canonical([...pack.entries].sort((a, b) => a.id.localeCompare(b.id)))) {
      await cloud.writeCloud(state.connection, await model.encodePackage(model.makePackage(entries)), remote);
    } else if (downloads.length) {
      const latest = await cloud.readCloud(state.connection);
      if (latest.text !== remote.text || latest.version !== remote.version)
        throw new ConflictException('云端配置已变化，请重新预览');
    }
    if (downloads.length) await this.data.importWorkspace(uid, { entries: downloads });
    state.baseline = baseline;
  }

  private async snapshot(uid: string, kinds: Set<model.Entry['kind']>,options?:unknown): Promise<model.Entry[]> {
    const extras = [...kinds].filter((kind) => ['automation', 'load_test', 'websocket', 'mock'].includes(kind));
    const [collections, requests, cases, environments, configurations] = await Promise.all([
      this.prisma.userCollection.findMany({ where: { userUid: uid } }),
      kinds.has('request') ? this.prisma.userRequest.findMany({ where: { userUid: uid } }) : [],
      kinds.has('request') ? this.prisma.workbenchRequestCases.findMany({ where: { ownerUid: uid } }) : [],
      this.prisma.userEnvironment.findMany({ where: { userUid: uid } }),
      extras.length ? this.data.extras(uid, extras.join(',')) : [],
    ]);
    const dataOf = (value: unknown) => value && typeof value === 'object'
      ? value as Record<string, unknown>
      : (typeof value === 'string' ? JSON.parse(value) : {});
    const stable = (value: unknown, id: string) => {
      const ref = dataOf(value)._ref_id;
      return typeof ref === 'string' && ref ? ref : id;
    };
    const aliases = new Map([
      ...collections.map((row) => [row.id, 'collection:' + stable(row.data, row.id)] as const),
      ...requests.map((row) => [row.id, 'request:' + stable(row.request, row.id)] as const),
      ...environments.map((row) => [row.id, 'environment:' + (row.isGlobal ? 'global' : row.id)] as const),
    ]);
    const make = (
      kind: model.Entry['kind'], id: string, name: string, data: Record<string, unknown>,
      dependencies: string[] = [], parent?: string,
    ): model.Entry => ({ kind, id, name, data, dependencies, parent, omitted: [] });
    const byRequest = new Map(cases.map((row) => [row.requestID, CaseSchema.array().parse(JSON.parse(decrypt(row.value)))] as const));
    const entries: model.Entry[] = [];
    if (kinds.has('collection')) for (const row of collections) {
      const parent = row.parentID ? aliases.get(row.parentID) : undefined;
      const id = aliases.get(row.id)!;
      entries.push(make('collection', id, row.title, {
        ...dataOf(row.data), name: row.title, _ref_id: id.slice('collection:'.length),
      }, parent ? [parent] : [], parent));
    }
    if (kinds.has('request')) for (const row of requests) {
      const parent = aliases.get(row.collectionID);
      const id = aliases.get(row.id)!;
      const testCases = byRequest.get(row.id) ?? [];
      const dependencies = parent ? [parent] : [];
      for (const testCase of testCases) {
        const env = aliases.get(testCase.environmentID);
        if (env && !dependencies.includes(env)) dependencies.push(env);
      }
      entries.push(make('request', id, row.title, {
        request: { ...requestPayload(dataOf(row.request)), name: row.title, _ref_id: id.slice('request:'.length) },
        cases: testCases,
      }, dependencies, parent));
    }
    if (kinds.has('environment')) for (const row of environments) {
      const variables = row.isGlobal
        ? GlobalEnvironment.parse(row.variables).variables
        : EnvironmentVariable.array().parse(row.variables);
      const name = row.isGlobal ? 'Global' : row.name ?? '';
      entries.push(make('environment', aliases.get(row.id)!, name, row.isGlobal
        ? { name, global: true, variables }
        : { name, id: row.id, variables }));
    }
    for (const raw of configurations) {
      const entry = model.EntrySchema.parse(raw);
      for (const field of ['collectionID', 'requestID', 'environmentID']) {
        const ref = entry.data[field];
        const alias = typeof ref === 'string' ? aliases.get(ref) : undefined;
        if (!alias) continue;
        entry.dependencies.push(alias);
        entry.data[field] = alias;
      }
      entries.push(entry);
    }
    if(kinds.has('table'))entries.push(...(await exportTables(this.prisma,uid,options)).map(x=>model.EntrySchema.parse(x)))
    return tableDependencies(entries);
  }
}
