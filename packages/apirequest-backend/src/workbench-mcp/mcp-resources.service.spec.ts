import * as capture from './mcp-capture';
import { McpResourcesService } from './mcp-resources.service';
import { MockRuleService } from '../mock-server/mock-rule.service';
import { packMatch } from '../mock-server/mock-log-trace';

describe('MCP full resource pages', () => {
  const findFirst = jest.fn();
  const findMany = jest.fn();
  const logs = jest.fn();
  const prisma = {
    mockServer: { findFirst, findMany },
    mockServerLog: { findMany: logs },
  };
  const service = new McpResourcesService(
    prisma as any,
    null,
    null,
    new MockRuleService(prisma as any),
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  );

  it('advances by the actual capture page length when the engine clamps the requested size', async () => {
    const page = jest.spyOn(capture, 'mcpCapture').mockResolvedValue({
      entries: Array.from({ length: 500 }, (_, id) => ({ id })), total: 1500,
    });
    const get = jest.spyOn(service, 'get').mockResolvedValue({} as any);
    try {
      const result = await service.list('capture_record', 'owner', 600, 20, 'session');
      expect(result.items).toHaveLength(500);
      expect(result.nextOffset).toBe(520);
    } finally {
      page.mockRestore();
      get.mockRestore();
    }
  });

  it('keeps complete rules, conditions and response steps in list and get', async () => {
    const ruleSet = {
      options: { cors: true },

      rules: [
        {
          path: '/orders',
          conditions: [{ key: 'q', value: 'test' }],
          steps: [
            { statusCode: 201, headers: { 'x-test': 'ok' }, body: 'result' },
          ],
        },
      ],
    };
    const row = { id: 'mock', name: 'Test', ruleSet,
      runtime:[{kind:'hit',key:'rule',hits:1n}],stats:{hitCount:2n,lastHitAt:null}};
    findMany.mockResolvedValueOnce([row]);
    findFirst.mockResolvedValueOnce(row);
    const expected = { id: 'mock', name: 'Test', ...ruleSet, hits:{rule:1},states:{},hitCount:2,lastHitAt:null };
    await expect(service.get('mock', 'mock', 'owner')).resolves.toEqual(
      expected,
    );
    await expect(service.list('mock', 'owner', 50, 0)).resolves.toEqual({
      items: [expected],
      nextOffset: null,
    });
  });

  it('reads all 60 full log entries across two pages, scoped to the owner', async () => {
    const records = Array.from({ length: 60 }, (_, index) => ({
      id: String(index),
      requestPath: '/orders',
      requestBody: { q: index },
      responseBody: { totalTokens: 3 },
      mockMatch: { trace: ['rule'] },
    }));
    const stored = await Promise.all(
      records.map(async (row) => ({
        ...row,
        mockMatch: await packMatch(row.mockMatch),
      })),
    );
    findFirst.mockResolvedValue({ id: 'mock' });
    logs.mockImplementation(({ skip, take }) =>
      stored.slice(skip, skip + take),
    );
    const first = await service.list('mock_log', 'owner', 50, 0, 'mock');
    expect(first.nextOffset).toBe(50);
    const last = await service.list(
      'mock_log',
      'owner',
      50,
      first.nextOffset,
      'mock',
    );
    expect(last.nextOffset).toBeNull();
    expect([...first.items, ...last.items]).toEqual(records);
    expect(findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'mock',
      workspaceID: 'owner',
    });
    expect(logs.mock.calls[0][0]).toMatchObject({
      where: { mockServerID: 'mock' },
      take: 51,
    });
    findFirst.mockResolvedValueOnce(null);
    await expect(
      service.list('mock_log', 'other', 50, 0, 'mock'),
    ).rejects.toThrow();
    expect(logs).toHaveBeenCalledTimes(2);
  });
});
