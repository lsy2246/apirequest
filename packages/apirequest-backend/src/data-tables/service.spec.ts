import { exportTables, importTables } from './portable';
import { randomUUID } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { DataTables, TableSession } from './service';

const url = process.env.RETENTION_TEST_DATABASE_URL;
(url ? describe : describe.skip)('数据表存储', () => {
  let db: PrismaService, service: DataTables;
  const env = { ...process.env },
    uid = randomUUID();
  const call = (op: string, params: any = {}) =>
    service.handle(uid, { op, table: 'test', ...params }) as Promise<any>;
  const session = (source = 'owner') => new TableSession(db, uid, source);
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATA_ENCRYPTION_KEY = 'a'.repeat(32);
    db = new PrismaService();
    service = new DataTables(db);
    await db.user.create({ data: { uid } });
    await call('create', {
      meta: {
        code: 'test',
        name: '小数',
        fields: [
          { name: 'n', type: 'decimal', unique: true },
          { name: 'i', type: 'integer' },
          { name: 'asset', type: 'file' },
        ],
      },
    });
  });
  afterAll(async () => {
    await db.user.delete({ where: { uid } });
    await db.onModuleDestroy();
    process.env = env;
  });
  it('精确小数、幂等键及分页投影', async () => {
    const n = '9007199254740993.' + '0'.repeat(100) + '1';
    const row = await call('insert', { data: { n }, idempotencyKey: 'retry' });
    expect(
      await call('insert', { data: { n }, idempotencyKey: 'retry' }),
    ).toEqual(row);
    await expect(call('insert', { data: { n: n + '0' } })).rejects.toThrow(
      '唯一键',
    );
    await call('insertMany', {
      items: ['-1.21', '-1.20', '-0', '2', '10', '9007199254740993'].map(
        (n) => ({ n }),
      ),
    });
    const list = await call('find', {
      where: { n: { gte: '-1.210', lt: n } },
      sort: 'n',
      desc: false,
      select: ['n'],
    });
    expect(list.items.map((x) => x.n)).toEqual([
      '-1.21',
      '-1.20',
      '-0',
      '2',
      '10',
      '9007199254740993',
    ]);
    expect(
      await call('count', { where: { n: { in: ['0.0', n + '00'] } } }),
    ).toBe(2);
    expect(
      (await call('upsert', { key: 'n', ifVersion: 1, data: { n: n + '0' } }))
        .id,
    ).toBe(row.id);
  });
  it('独立修改可合并，同一行冲突，原子自增不丢失', async () => {
    const [a, b] = await call('insertMany', { items: [{ i: 0 }, { i: 0 }] });
    const edit = async (x: any, y: any, op = 'update') => {
      const s = session(),
        t = session();
      const cmd = (row: any) => ({
        table: 'test',
        op,
        id: row.id,
        ...(op === 'update'
          ? { ifVersion: row.version, data: { i: 10 } }
          : { field: 'i', by: 1 }),
      });
      await Promise.all([s.run(cmd(x)), t.run(cmd(y))]);
      await s.commit();
      await t.commit();
    };
    await edit(a, b);
    await expect(
      edit({ ...a, version: 2 }, { ...a, version: 2 }),
    ).rejects.toThrow('冲突');
    await edit(a, a, 'increment');
    expect((await call('get', { id: a.id })).i).toBe(12);
  });
  it('结构验证按页检查唯一键，导出默认不含记录，导入保留文件 ID 与历史', async () => {
    const meta = await call('create', {
      meta: {
        code: 'copyme',
        name: '导入',
        fields: [
          { name: 'file', type: 'file' },
          { name: 'parent', type: 'relation' },
          { name: 'd', type: 'decimal' },
        ],
      },
    });
    const f = await call('upload', {
      table: meta.code,
      name: 'test',
      mime: 'text/plain',
      base64: 'YQ==',
    });
    const r = await call('insert', {
      table: meta.code,
      data: { file: f.id, d: '1.00' },
    });
    await call('insertMany', {
      table: meta.code,
      items: Array.from({ length: 70 }, (_, i) => ({
        parent: r.id,
        d: String(i + 2),
      })),
    });
    meta.fields[2].unique = true;
    await call('schema', { table: meta.code, meta, ifVersion: 4 });
    const defaults = await exportTables(db, uid);
    expect(
      defaults.find((t) => t.id === 'table:copyme').data,
    ).not.toHaveProperty('rows');
    const full = await exportTables(db, uid, {
      files: true,
      rows: true,
      history: true,
      settings: true,
    });
    const entries = full.filter((t) =>
      ['table:@catalog', 'table:copyme'].includes(t.id),
    );
    const owner = randomUUID();
    await db.user.create({ data: { uid: owner } });
    try {
      const apply = () =>
        db.$transaction((tx) => importTables(tx, owner, entries));
      await apply();
      await apply();
      expect(
        await exportTables(db, owner, {
          files: true,
          rows: true,
          history: true,
          settings: true,
        }),
      ).toEqual(entries);
      const payload: any = entries[1].data;
      payload.rows[0].d = '-2';
      await expect(apply()).rejects.toThrow('ID 冲突');
    } finally {
      await db.user.delete({ where: { uid: owner } });
    }
  });
  it('十万条记录的末页与字段投影', async () => {
    const t = await call('create', {
      meta: {
        name: '大表',
        code: 'large',
        fields: [{ name: 'n', type: 'integer' }],
      },
    });
    await db.$executeRaw`INSERT INTO "DataRow"("tableId",id,value)
 SELECT ${t.id},i::text,jsonb_build_object('id',i::text,'n',i,'createdAt','2026-01-01T00:00:00.000Z') FROM generate_series(1,100000) i`;
    expect(
      await call('find', {
        table: 'large',
        sort: 'n',
        desc: false,
        select: ['n'],
        offset: 99999,
        limit: 1,
      }),
    ).toEqual({ total: 100000, items: [{ n: 100000 }] });
  }, 30000);
  it('跨表读取过期时撤销整个会话', async () => {
    await call('create', { meta: { code: 'other', name: '目标', fields: [] } });
    const s = session('mock:x');
    await s.run({ op: 'count', table: 'test' });
    await s.run({ op: 'insert', table: 'other', data: {} });
    await call('insert', { data: {} });
    await expect(s.commit()).rejects.toThrow('冲突');
    expect(await call('count', { table: 'other' })).toBe(0);
  });
  it('清空保留历史，清理前校验预览，历史裁剪后才回收附件', async () => {
    const f = await call('upload', {
      name: 'a',
      mime: 'text/plain',
      base64: 'YQ==',
    });
    await call('insert', { data: { asset: f.id } });
    await db.dataFile.updateMany({
      where: { id: f.id, table: { owner: uid } },
      data: { created: new Date(0) },
    });
    const meta = (await call('tables')).find((t) => t.code === 'test');
    await call('clear', { id: meta.id, ifVersion: meta.version });
    await call('expire');
    expect((await call('usage')).unused).toBe(0);
    const change = (await call('history')).find(
      (h) => h.before?.asset === f.id && h.action === 'clear',
    );
    expect(
      (await call('restore', { change: change.id, ifVersion: 0 })).asset,
    ).toBe(f.id);
    await call('delete', { id: change.rowId, ifVersion: 3 });
    await call('saveRetention', {
      revision: 0,
      values: { enabled: false, days: 0, miB: 0, count: 1, overrides: {} },
    });
    const old = await call('cleanupPreview');
    await call('insert', { data: {} });
    await expect(call('cleanup', { preview: old })).rejects.toThrow('预览');
    const preview = await call('cleanupPreview');
    expect(await call('cleanup', { preview })).toBe(preview.count);
    expect(await call('usage')).toMatchObject({
      history: 1,
      unused: 1,
      unusedBytes: 1,
    });
    await call('expire');
    expect(await call('usage')).toMatchObject({ history: 1, files: 0 });
  });
  it('后台清理执行单表重写并尊重排除项', async () => {
    const t = (await call('tables')).find((t) => t.code === 'test');
    const values = {
      enabled: true,
      days: 0,
      miB: 0,
      count: 1,
      overrides: { [t.id]: null },
    };
    await call('insertMany', { items: [{ i: 25 }, { i: 26 }] });
    await call('saveRetention', { revision: 1, values });
    await call('expire');
    expect((await call('history')).length).toBe(3);
    await call('saveRetention', {
      revision: 2,
      values: {
        ...values,
        overrides: { [t.id]: { enabled: true, days: 0, miB: 0, count: 2 } },
      },
    });
    await call('expire');
    expect((await call('history')).length).toBe(2);
  });
});
