import { WorkbenchLoadTests } from './workbench-load-tests';

jest.mock('src/utils', () => ({ decrypt: (value: string) => value }));
jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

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
    {} as any,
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
