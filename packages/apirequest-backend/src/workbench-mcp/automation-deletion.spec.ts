import { automationDeletion } from './automation-deletion';
import { WorkbenchAutomationService } from './automation.service';

jest.mock('src/utils', () => ({
  decrypt: (value: string) => value,
  encrypt: (value: string) => value,
}));

function fixture() {
  const row = (id: string, value: unknown) => ({
    id,
    value: JSON.stringify(value),
    revision: 3,
  });
  const schedule = {
    rule: { type: 'interval', minutes: 10 },
    nextRunAt: 100,
    overrides: [],
  };
  const plans = [
    row('mixed', {
      collectionID: 'child',
      config: {
        selectedRequestIDs: ['a', 'b', 'c'],
        selectedCaseIDs: ['a1', 'b1', 'c1'],
        iterations: 3,
      },
    }),
    row('single', {
      collectionID: 'child',
      requestID: 'a',
      config: {
        selectedRequestIDs: ['a'],
        selectedCaseIDs: ['a1'],
        webhook: { enabled: true },
      },
    }),
    row('root-plan', { collectionID: 'root' }),
    row('other', { collectionID: 'outside', requestID: 'c' }),
  ];
  const requests = [
    { id: 'a', workbenchCases: { summary: [{ id: 'a1' }, { id: 'a2' }] } },
    { id: 'b', workbenchCases: { summary: [{ id: 'b1' }] } },
  ];
  const db = {
    $queryRaw: jest.fn(async (sql: TemplateStringsArray) =>
      sql.join('').includes('RECURSIVE')
        ? [{ id: 'root' }, { id: 'child' }]
        : [],
    ),
    userRequest: {
      findMany: jest.fn(async ({ where, select }) => {
        if (select.collectionID)
          return [
            { id: 'c', collectionID: 'outside' },
            { id: 'b', collectionID: 'root' },
          ];
        if (where.collectionID) {
          expect(where.collectionID.in).toEqual(['root', 'child']);
          return requests;
        }
        return requests.filter((r) => r.id === where.id);
      }),
    },
    workbenchConfig: {
      findMany: jest.fn(async ({ where }) => {
        expect(where.ownerUid).toBe('owner');
        if (where.kind === 'automation') return plans;
        expect(where.kind).toBe('automation_schedule');
        return where.id.in.includes('single:schedule')
          ? [row('single:schedule', schedule)]
          : [];
      }),
      updateMany: jest.fn(
        async ({
          where,
        }: {
          where: Record<string, unknown>;
          data: { value: string };
        }) => {
          expect(where).toMatchObject({ ownerUid: 'owner', revision: 3 });
          return { count: 1 };
        },
      ),
    },
  };
  const written = () =>
    Object.fromEntries(
      db.workbenchConfig.updateMany.mock.calls.map(([{ where, data }]) => [
        where.id,
        JSON.parse(data.value),
      ]),
    );
  return { db: db as any, written, schedule };
}

it('previews the subtree without writing, then updates each affected plan once and keeps the rule as a draft', async () => {
  const { db, written, schedule } = fixture();
  const target = { kind: 'collection' as const, id: 'root' };
  const expected = { cases: 3, plans: 3, schedules: 1 };
  expect(await automationDeletion(db, 'owner', target, false)).toEqual(
    expected,
  );
  expect(written()).toEqual({});
  expect(await automationDeletion(db, 'owner', target, true)).toEqual(expected);
  expect(db.workbenchConfig.updateMany).toHaveBeenCalledTimes(4);
  expect(written()).toEqual({
    mixed: {
      collectionID: 'outside',
      requestID: 'c',
      config: {
        iterations: 3,
        selectedRequestIDs: ['c'],
        selectedCaseIDs: ['c1'],
      },
    },
    single: {
      config: {
        selectedRequestIDs: [],
        selectedCaseIDs: [],
        webhook: { enabled: true },
      },
    },
    'root-plan': { config: { selectedRequestIDs: [], selectedCaseIDs: [] } },
    'single:schedule': {
      rule: null,
      nextRunAt: null,
      draftRule: schedule.rule,
      overrides: [],
    },
  });
});

it('removes a request when the last selected case is removed, even if other cases exist', async () => {
  const { db, written } = fixture();
  await automationDeletion(
    db,
    'owner',
    { kind: 'cases', requestID: 'a', keep: new Set(['a2']) },
    true,
  );
  expect(written().mixed.config.selectedRequestIDs).toEqual(['b', 'c']);
  expect(written().single.config.selectedRequestIDs).toEqual([]);
  expect(written()['root-plan']).toBeUndefined();
});

it('leaves every plan untouched when deleting an unselected case', async () => {
  const { db, written } = fixture();
  expect(
    await automationDeletion(
      db,
      'owner',
      { kind: 'case', requestID: 'a', id: 'a2' },
      true,
    ),
  ).toEqual({ cases: 1, plans: 0, schedules: 0 });
  expect(written()).toEqual({});
});

it('aborts the delete transaction on a plan revision conflict', async () => {
  const { db } = fixture();
  db.workbenchConfig.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(
    automationDeletion(db, 'owner', { kind: 'request', id: 'a' }, true),
  ).rejects.toThrow('Automation changed');
});

it('rejects manual runs and enabling schedules for empty plans', async () => {
  const plan = { config: { selectedCaseIDs: [], selectedRequestIDs: [] } };
  const tx = {
    $queryRaw: jest.fn(),
    workbenchConfig: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      findFirst: jest.fn(async () => ({ value: JSON.stringify(plan) })),
    },
  };
  const db = {
    workbenchConfig: { findFirst: jest.fn() },
    $transaction: jest.fn((fn) => fn(tx)),
  };
  const service = new WorkbenchAutomationService(
    db as any,
    { get: async () => plan } as any,
    {} as any,
  );
  await expect(
    service.enqueue('owner', {
      planID: 'plan',
      requestID: '00000000-0000-4000-8000-000000000000',
    }),
  ).rejects.toThrow('No test cases selected');
  await expect(
    service.save(
      'owner',
      { environmentID: null, rule: { type: 'interval', minutes: 30 } },
      'plan',
    ),
  ).rejects.toThrow('No test cases selected');
});
