import { McpResourcesService } from './mcp-resources.service';
import { MockRuleService } from '../mock-server/mock-rule.service';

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

  it('keeps complete rules, conditions and response steps in list and get', async () => {
    const ruleSet = {
      options: { cors: true },
      hits: { rule: 1 },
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
    const row = { id: 'mock', name: 'Test', ruleSet };
    findMany.mockResolvedValueOnce([row]);
    findFirst.mockResolvedValueOnce(row);
    const expected = { id: 'mock', name: 'Test', ...ruleSet };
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
    findFirst.mockResolvedValue({ id: 'mock' });
    logs.mockImplementation(({ skip, take }) =>
      records.slice(skip, skip + take),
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
