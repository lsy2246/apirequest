import { MockRuleService } from './mock-rule.service';

const orderRule = () => ({
  id: 'rule-0001',
  name: 'Order',
  enabled: true,
  method: 'GET',
  path: '/order',
  conditions: [],
  exhausted: 'repeat_last',
  steps: [
    {
      action: 'http',
      statusCode: 200,
      body: '{}',
      headers: {},
      delayMs: null,
      times: 1,
      intervalMs: 0,
      disconnectAfter: false,
    },
  ],
});
function fixture() {
  const rule = orderRule();
  const current = {
    kind: 'collection',
    revision: 1,
    rules: [rule],
  };
  const progress = {
    hits: { [rule.id]: 3 },
    states: { checkout: 'ready' },
  };
  const update = jest.fn().mockResolvedValue(undefined);
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ ruleSet: current }]),
    mockServer: { update },
    $executeRaw: jest.fn(),
    mockRuntime: {
      findMany: async () => [
        ...Object.entries(progress.hits).map(([key, hits]) => ({
          key,
          kind: 'hit',
          hits,
        })),
        ...Object.entries(progress.states).map(([key, state]) => ({
          key,
          kind: 'state',
          state,
        })),
      ],
      deleteMany: async ({ where }: any) => {
        for (const key of Object.keys(progress.hits))
          if (key.split('|')[0] === where.OR[0].key) delete progress.hits[key];
      },
    },
  };
  const service = new MockRuleService({
    $transaction: async (action: any) => action(tx),
  } as any);
  return { service, rule, update, progress };
}
describe('Mock rule progress when editing', () => {
  it('keeps scoped counters when pausing and clears all keys for just the reset rule', async () => {
    const { service, rule, progress } = fixture();
    progress.hits['rule-0001|["a","1"]'] = 2;
    progress.hits['rule-0001|["b","1"]'] = 1;
    const result = await service.save('server', 'owner', {
      revision: 1,
      rules: [{ ...rule, enabled: false }],
    });
    expect(result.hits).toEqual(progress.hits);
    progress.hits['rule-0002|["a","1"]'] = 3;
    expect((await service.reset('server', 'owner', rule.id)).hits).toEqual({
      'rule-0002|["a","1"]': 3,
    });
  });
  it('preserves runtime counters and scenarios when pausing a rule', async () => {
    const { service, rule, update } = fixture();
    const result = await service.save('server', 'owner', {
      revision: 1,
      rules: [{ ...rule, enabled: false }],
    });
    expect(result.hits).toEqual({ 'rule-0001': 3 });
    expect(result.states).toEqual({ checkout: 'ready' });
    const config = update.mock.calls[0][0].data.ruleSet;
    expect(config).not.toHaveProperty('hits');
    expect(config).not.toHaveProperty('states');
  });
  it('resets hit progress after changing the response', async () => {
    const { rule } = fixture();
    rule.steps[0].body = 'updated';
    // Keep the persisted snapshot independent from the edit.
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          ruleSet: {
            kind: 'collection',
            revision: 1,
            rules: [orderRule()],
          },
        },
      ]),
      mockServer: { update: jest.fn().mockResolvedValue(undefined) },
      $executeRaw: jest.fn(),
      mockRuntime: {
        findMany: async () => [{ key: rule.id, kind: 'hit', hits: 3 }],
      },
    };
    const independent = new MockRuleService({
      $transaction: async (action: any) => action(tx),
    } as any);
    const result = await independent.save('server', 'owner', {
      revision: 1,
      rules: [rule],
    });
    expect(result.hits).toEqual({});
  });
});

describe('unsaved Mock previews', () => {
  it('previews drafts without database access', async () => {
    const service = new MockRuleService({} as any);
    const result = await service.preview({
      rules: [orderRule()],
      request: { method: 'GET', path: '/order' },
    });
    expect(result.selection?.rule.id).toBe('rule-0001');
    expect(result.selection?.step.body).toBe('{}');
  });
});
