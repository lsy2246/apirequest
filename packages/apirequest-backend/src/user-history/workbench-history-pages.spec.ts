import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { WorkbenchHistoryResultsService } from './workbench-history-results.service';

describe('history summary pages', () => {
  const prisma = { $queryRaw: jest.fn(), userHistory: { findFirst: jest.fn() } };
  const config = new ConfigService({ DATABASE_URL: 'postgresql://localhost/workbench?schema=custom_schema' });
  const service = new WorkbenchHistoryResultsService(prisma as unknown as PrismaService, config);
  beforeEach(() => jest.resetAllMocks());

  it('bounds summaries and uses both timestamp and ID for the next cursor', async () => {
    const executedOn = new Date('2026-12-07T00:00:00Z');
    prisma.$queryRaw.mockResolvedValue(Array.from({ length: 31 }, (_, index) => ({ id: String(100 - index), executedOn })));
    const page = await service.historyPage('owner', { starred: false });
    expect(page.entries).toHaveLength(30);
    expect(page.next).toEqual({ id: '71', executedAt: executedOn.getTime() });
    const query = prisma.$queryRaw.mock.calls[0][0];
    expect(query.sql).toContain('"custom_schema"."UserHistory"');
    expect(query.sql).toContain('ORDER BY "executedOn" DESC, "id" DESC');
    expect(query.sql).not.toContain('SELECT *');
    expect(query.values).toEqual(['owner', 31]);
  });

  it('binds search and cursor values and filters by owner before pagination', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    const page = await service.historyPage('owner', { beforeID: 'gone-row', beforeTime: '2026-12-07T00:00:00Z', starred: true, search: "  Payload '%_  " });
    const query = prisma.$queryRaw.mock.calls[0][0];
    expect(query.sql).toContain('("executedOn", "id") <');
    expect(query.sql).toContain('AND "isStarred"');
    expect(query.sql).toContain('position(');
    expect(query.values).toEqual(['owner', new Date('2026-12-07T00:00:00Z'), 'gone-row', "payload '%_", 31]);
    expect(page).toEqual({ entries: [], next: null });
  });

  it.each([
    { beforeID: 'a' }, { beforeTime: '2026-12-07' },
    { beforeID: '', beforeTime: '2026-12-07' }, { beforeID: 'a', beforeTime: 'invalid' },
    { beforeID: 'a', beforeTime: ['2026-12-07'] },
  ])('rejects malformed cursors without querying data', async (cursor) => {
    await expect(service.historyPage('owner', { ...cursor, starred: false } as never)).rejects.toThrow(BadRequestException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('only reads a full entry belonging to the authenticated owner', async () => {
    const request = { endpoint: '/test', headers: [{ key: 'x-test', value: 'original' }] };
    const row = { id: 'a', request: { ...request, auth: { authType: 'bearer', token: 'old' } }, responseMetadata: { statusCode: 200 } };
    prisma.userHistory.findFirst.mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    await expect(service.historyEntry('owner', 'a')).resolves.toEqual({ ...row, request });
    expect(prisma.userHistory.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'a', userUid: 'owner' } }));
    await expect(service.historyEntry('other', 'a')).rejects.toThrow(NotFoundException);
  });
});
