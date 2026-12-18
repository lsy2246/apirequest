import { capacityDefaults, LoadTestRunner } from '@apirequest/data';
import { WorkbenchLoadTests } from './workbench-load-tests';

jest.mock('src/utils', () => ({ decrypt: (value: string) => value, encrypt: (value: string) => value }));
jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

jest.mock('src/auth/local-workspace/policy', () => ({
  getLocalWorkspaceConfig: () => ({ origins: ['http://127.0.0.1'] }),
}));

it('allows distinct jobs for one owner without launching the same ID twice', async () => {
  const run = jest.spyOn(LoadTestRunner.prototype, 'run').mockImplementation(() => new Promise(() => {}));
  const service = new WorkbenchLoadTests(
    { workbenchConfig: { findFirst: async () => null, createMany: async () => ({ count: 1 }) } } as any,
    { current: capacityDefaults } as any,
    { get: () => undefined } as any,
  );
  const input = {
    id: '00000000-0000-4000-8000-000000000001', name: 'test',
    request: { method: 'GET', url: 'http://127.0.0.1' },
    config: { mode: 'requests', concurrency: 1, requests: 1, durationSeconds: 1, timeoutMs: 100 },
  };
  try {
    const first = await service.start('owner', input);
    const second = await service.start('owner', { ...input, id: '00000000-0000-4000-8000-000000000002' });
    expect(first.id).not.toEqual(second.id);
    expect(await service.start('owner', input)).toEqual(first);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    service.onModuleDestroy();
    run.mockRestore();
  }
});

it('paginates past 100 load reports even when their creation times are the same', async () => {
  const createdOn = new Date('2026-11-13T00:00:00.000Z');
  const rows = Array.from({ length: 101 }, (_, index) => {
    const id = `load:${String(101 - index).padStart(3, '0')}`;
    return { id, createdOn, value: JSON.stringify({ id, status: 'completed' }) };
  });
  const findMany = jest.fn()
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce([rows[100]]);
  const service = new WorkbenchLoadTests(
    { workbenchConfig: { findMany } } as any,
    { current: { loadReportPageSize: 100 } } as any,
    {} as any,
  );

  const first = await service.list('owner');
  expect(first.items).toHaveLength(100);
  expect(first.nextCursor).toBe(`${createdOn.toISOString()}~load:002`);
  const second = await service.list('owner', first.nextCursor);
  expect(second.items.map(({ id }) => id)).toEqual(['load:001']);
  expect(second.nextCursor).toBeNull();
  expect(findMany).toHaveBeenLastCalledWith({
    where: {
      ownerUid: 'owner',
      kind: 'load_test_report',
      OR: [
        { createdOn: { lt: createdOn } },
        { createdOn, id: { lt: 'load:002' } },
      ],
    },
    orderBy: [{ createdOn: 'desc' }, { id: 'desc' }],
    take: 101,
  });
});

it('reads an MCP report page directly at its requested offset', async () => {
  const rows = ['102', '101', '100'].map((suffix) => {
    const id = `load:${suffix}`;
    return { id, value: JSON.stringify({ id, status: 'completed', load: {} }) };
  });
  const findMany = jest.fn().mockResolvedValue(rows);
  const service = new WorkbenchLoadTests(
    { workbenchConfig: { findMany } } as any,
    { current: { loadReportPageSize: 100 } } as any,
    {} as any,
  );

  const page = await service.listByOffset('owner', 2, 100);
  expect(page.items).toEqual(rows.slice(0, 2).map(({ id }) => ({
    id, status: 'completed', load: {}, backendStored: true,
  })));
  expect(page.nextOffset).toBe(102);
  expect(findMany).toHaveBeenCalledWith({
    where: { ownerUid: 'owner', kind: 'load_test_report' },
    orderBy: [{ createdOn: 'desc' }, { id: 'desc' }],
    skip: 100,
    take: 3,
  });
});
