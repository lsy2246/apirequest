import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retentionDefault } from '@apirequest/data';
import { PrismaService } from 'src/prisma/prisma.service';
import { LOCAL_WORKSPACE_UID as uid } from 'src/auth/local-workspace/policy';
import { WorkbenchHistoryResultsService } from 'src/user-history/workbench-history-results.service';
import { encrypt } from 'src/utils';
import { Prisma } from 'src/generated/prisma/client';
import { RetentionService } from './retention.service';
import { proposalRetention, WorkbenchMcpService } from './mcp.service';

describe('清理预览生命周期', () => {
  it('只有正在推进的批次能够为等待中的预览续期，空闲预览仍会过期', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1800000000000);
    const rows = new Map<string, object>();
    const query = jest.fn(async (sql: Prisma.Sql) => {
      if (sql.text.includes('count(DISTINCT')) return [{ count: 1, bytes: 64 }];
      return [...rows.values()];
    });
    const db = {
      $queryRaw: query,
      workbenchConfig: {
        findFirst: async () => null,
        findMany: async () => [],
      },
      $transaction: async (fn: (client: unknown) => Promise<unknown>) => fn(db),
    };
    const config = new ConfigService({
      DATABASE_URL: 'postgresql://localhost/mock',
    });
    const idle = {
      hasActiveRun: () => false,
      hasActiveRequest: () => false,
    } as never;
    const service = new RetentionService(
      db as never,
      config,
      idle,
      idle,
      idle,
      idle,
    );
    const before = process.env.DATA_ENCRYPTION_KEY;
    try {
      process.env.DATA_ENCRYPTION_KEY = 'b'.repeat(32);
      rows.set('p', {
        id: 'p',
        approvalId: 'p',
        version: '1',
        bytes: 64,
        stamp: new Date(1700000000000),
        value: proposalRetention('p', {
          status: 'applied',
          change: { entity: 'request' },
        }).proposalRetention,
      });
      expect(await service.handle({ action: 'stats', kind: 'ai' })).toEqual({
        count: 1,
        bytes: 64,
      });
      expect(query.mock.calls[0][0].text).toContain(
        'count(DISTINCT "proposalGroupId")',
      );
      const preview = () =>
        service.handle({
          action: 'preview',
          criteria: { kind: 'ai', all: true, rule: retentionDefault('ai') },
        }) as Promise<{ token: string }>;
      const first = await preview(),
        next = await preview(),
        idlePlan = await preview();
      expect(query.mock.calls[1][0].text).toContain(
        'c."proposalRetention" AS value',
      );
      expect(query.mock.calls[1][0].text).not.toContain('c.value AS value');
      // 模拟记录在执行前已被其他操作移走，避免任何实际写入。
      rows.clear();
      clock.mockReturnValue(1800000500000);
      await service.handle({
        action: 'step',
        token: first.token,
        waiting: [next.token],
      });
      clock.mockReturnValue(1800000700000);
      await expect(
        service.handle({ action: 'step', token: idlePlan.token }),
      ).rejects.toThrow('请重新预览');
      expect(
        await service.handle({ action: 'step', token: next.token }),
      ).toMatchObject({ processed: 1, removed: 0 });
    } finally {
      clock.mockRestore();
      if (before === undefined) delete process.env.DATA_ENCRYPTION_KEY;
      else process.env.DATA_ENCRYPTION_KEY = before;
    }
  });
});

// 仅在独立的空测试库运行以下集成测试。
const testURL = process.env.RETENTION_TEST_DATABASE_URL;
(testURL ? describe : describe.skip)('workspace retention', () => {
  let db: PrismaService,
    service: RetentionService,
    root: string,
    history: WorkbenchHistoryResultsService;
  const previous = { ...process.env };
  let seeded = false;
  beforeAll(async () => {
    process.env.DATABASE_URL = testURL;
    process.env.DATA_ENCRYPTION_KEY = 'a'.repeat(32);
    root = await mkdtemp(join(tmpdir(), 'retention-'));
    db = new PrismaService();
    const config = new ConfigService({
      DATABASE_URL: testURL,
      WORKBENCH_HISTORY_RESULTS_DIR: root,
    });
    history = new WorkbenchHistoryResultsService(db, config);
    const idle = {
      hasActiveRun: () => false,
      hasActiveRequest: () => false,
    } as never;
    service = new RetentionService(db, config, history, idle, idle, idle);
    await db.user.create({ data: { uid } });
    seeded = true;
  });
  afterAll(async () => {
    if (seeded) {
      await db.workbenchHistoryPolicy.deleteMany({ where: { uid } });
      await db.user.delete({ where: { uid } });
      await history.reapDeletedHistory();
    }
    await db.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
    process.env = previous;
  });
  const preview = async (kind: string) =>
    service.handle({
      action: 'preview',
      criteria: { kind, all: true, rule: retentionDefault('history') },
    }) as Promise<{ token: string; count: number }>;
  const step = (token: string) => service.handle({ action: 'step', token });
  it('rechecks stars and exclusions and never expands a preview', async () => {
    const add = async (id: string) =>
      db.userHistory.create({
        data: {
          id,
          userUid: uid,
          request: { id },
          reqType: 'REST',
          responseMetadata: {},
          isStarred: false,
          executedOn: new Date('2026-01-01'),
          workbenchResult: {
            create: {
              kind: 'text',
              size: 12n,
              savedAt: new Date('2026-01-01'),
            },
          },
        },
      });
    await add('one');
    await add('two');
    await add('three');
    expect(
      await service.handle({ action: 'stats', kind: 'history' }),
    ).toMatchObject({ count: 3 });
    const { token, count } = await preview('history');
    expect(count).toBe(3);
    await add('four');
    await db.userHistory.update({
      where: { id: 'two' },
      data: { isStarred: true },
    });
    await db.workbenchHistoryPolicy.create({
      data: { uid, excludedRequestIds: ['three'] },
    });
    expect(await step(token)).toMatchObject({ removed: 1, remaining: 0 });
    expect((await preview('history')).count).toBe(1);
    expect(await step((await preview('responses')).token)).toMatchObject({
      removed: 1,
    });
    await history.reapDeletedHistory();
    expect(await db.userHistory.count({ where: { userUid: uid } })).toBe(3);
    expect((await preview('responses')).count).toBe(0);
  });
  it('protects recoverable reports, running jobs and live approvals', async () => {
    const add = (kind: string, id: string, data: object) =>
      db.workbenchConfig.create({
        data: {
          id,
          ownerUid: uid,
          kind,
          updatedOn: new Date('2026-01-01'),
          value: encrypt(JSON.stringify(data)),
          ...(kind === 'mcp-proposal' ? proposalRetention(id, data) : {}),
          runSummary:
            kind === 'automation_report' ? encrypt(JSON.stringify(data)) : null,
        },
      });
    await add('automation_report', 'running', {
      automation: { status: 'running' },
    });
    await add('automation_report', 'resume', {
      automation: { status: 'failed' },
      canResume: true,
    });
    await add('automation_report', 'finished', {
      automation: { status: 'failed' },
    });
    await add('load_test_report', 'load:1', { status: 'completed' });
    await add('mcp-token-set', 'tokens', [{ id: 'token' }]);
    await add('mcp-proposal', 'open', {
      status: 'pending',
      change: { entity: 'request', operation: 'execute' },
      epoch: 'token',
      expiresAt: Date.now() + 60000,
    });
    await add('mcp-proposal', 'closed', {
      status: 'rejected',
      change: { operation: 'execute' },
    });
    for (const kind of ['automation', 'ai', 'load']) {
      expect(await service.handle({ action: 'stats', kind })).toMatchObject({
        count: expect.any(Number),
      });
      const p = await preview(kind);
      expect(p.count).toBe(1);
      expect(await step(p.token)).toMatchObject({ removed: 1 });
      expect((await preview(kind)).count).toBe(0);
    }
    expect(
      await service.handle({
        action: 'mirrors',
        ids: ['finished', 'resume', 'running'],
      }),
    ).toEqual(['finished']);
    expect(
      await db.workbenchConfig.count({ where: { kind: 'mcp-receipt' } }),
    ).toBe(1);
  });
  it('补齐历史分组时保留原时间，审批组变化后整组跳过', async () => {
    const updatedOn = new Date('2026-01-01');
    const add = (id: string) => {
      const value = {
        id,
        approvalId: 'batch-id',
        status: 'applied',
        epoch: 'old',
        expiresAt: updatedOn.getTime(),
        change: { entity: 'request', operation: 'execute' },
      };
      return db.workbenchConfig.create({
        data: {
          id,
          ownerUid: uid,
          kind: 'mcp-proposal',
          updatedOn,
          proposalStatus: 'applied',
          value: encrypt(JSON.stringify(value)),
        },
      });
    };
    const mcp = new WorkbenchMcpService(
      db,
      {} as never,
      {} as never,
      {} as never,
    );
    const before = (await service.handle({ action: 'stats', kind: 'ai' })) as {
      count: number;
    };
    await add('batch-a');
    await add('batch-b');
    await mcp.onApplicationBootstrap();
    const row = await db.workbenchConfig.findUniqueOrThrow({
      where: { id: 'batch-b' },
    });
    expect(row.updatedOn).toEqual(updatedOn);
    expect(row.proposalGroupId).toEqual('batch-id');
    expect(await service.handle({ action: 'stats', kind: 'ai' })).toMatchObject(
      { count: before.count + 1 },
    );
    const p = await preview('ai');
    await add('batch-c');
    await mcp.onApplicationBootstrap();
    expect(await step(p.token)).toMatchObject({ removed: 0 });
    expect(await step((await preview('ai')).token)).toMatchObject({
      removed: 1,
    });
    expect(
      await db.workbenchConfig.count({
        where: { proposalGroupId: 'batch-id' },
      }),
    ).toBe(0);
  });
  it('only cleans old mock traffic when enabled', async () => {
    const server = await db.mockServer.create({
      data: {
        name: 'sample',
        collectionID: 'c',
        subdomain: 'sample',
        workspaceType: 'USER',
        workspaceID: uid,
      },
    });
    try {
      await db.mockServerLog.create({
        data: {
          mockServerID: server.id,
          requestMethod: 'GET',
          requestPath: '/',
          requestHeaders: {},
          responseStatus: 200,
          responseHeaders: {},
          responseTime: 2,
          executedAt: new Date(1600000000000),
        },
      });
      expect(
        await service.handle({ action: 'stats', kind: 'mock' }),
      ).toMatchObject({ count: 1 });
      const trial = await service.handle({
        action: 'preview',
        criteria: { kind: 'mock', rule: retentionDefault('mock') },
        trial: true,
      });
      expect(trial).toMatchObject({ count: 1, token: '' });
      await service.maintain();
      expect((await preview('mock')).count).toBe(1);
      await service.handle({
        action: 'save',
        revision: 0,
        kind: 'mock',
        rule: { ...retentionDefault('mock'), enabled: true },
      });
      await service.maintain();
      expect((await preview('mock')).count).toBe(0);
    } finally {
      await db.mockServer.delete({ where: { id: server.id } });
    }
  });

  it('目录跟随覆盖新增接口，单独清理正文和附件时仅删除选中内容', async () => {
    const base = (await service.handle({ action: 'settings' })) as {
      revision: number;
    };
    await service.handle({
      action: 'save',
      kind: 'history',
      revision: base.revision,
      rule: {
        ...retentionDefault('history'),
        content: { record: false, body: true, attachments: true },
        exclusions: {
          ids: [],
          folders: ['parent'],
          except: ['ref-2', 'ref-3'],
        },
      },
    });
    await db.userCollection.create({
      data: {
        id: 'parent',
        userUid: uid,
        title: '父目录',
        type: 'REST',
        orderIndex: 0,
      },
    });
    await db.userCollection.create({
      data: {
        id: 'nested',
        userUid: uid,
        title: '新增子目录',
        type: 'REST',
        parentID: 'parent',
        orderIndex: 1,
      },
    });
    const paths: string[] = [];
    const files: string[] = [];
    for (const n of [1, 2, 3]) {
      const request = { _ref_id: 'ref-' + n };
      await db.userRequest.create({
        data: {
          id: 'req-' + n,
          userUid: uid,
          collectionID: 'nested',
          title: '测试',
          request,
          type: 'REST',
          orderIndex: n,
        },
      });
      const entry = await db.userHistory.create({
        data: {
          id: 'item-' + n,
          userUid: uid,
          request,
          reqType: 'REST',
          isStarred: false,
          responseMetadata: {},
          workbenchResult: {
            create: {
              kind: 'text',
              size: 4n,
              metadata: { contentType: 'text/plain', headers: [] },
              attachments: {
                create: { name: 'file', contentType: 'text/plain', size: 3n },
              },
            },
          },
        },
        include: { workbenchResult: { include: { attachments: true } } },
      });
      const r = entry.workbenchResult;
      paths[n] = join(root, r.id);
      files[n] = join(paths[n], r.attachments[0].id);
      await mkdir(paths[n]);
      await writeFile(join(paths[n], 'body'), 'body');
      await writeFile(files[n], 'abc');
    }
    const partial = async (n: number, body: boolean) => {
      const plan = (await service.handle({
        action: 'preview',
        criteria: {
          kind: 'history',
          all: true,
          requestIds: ['ref-1', 'ref-' + n],
          rule: {
            ...retentionDefault('history'),
            content: { record: false, body, attachments: !body },
          },
        },
      })) as { token: string };
      expect(plan).toMatchObject({ count: 1, skipped: 1, bytes: body ? 4 : 3 });
      expect(await step(plan.token)).toMatchObject({ removed: 1 });
    };
    await partial(2, true);
    await partial(3, false);
    await expect(history.body(uid, 'item-2')).rejects.toThrow();
    expect(await readFile(files[2], 'utf8')).toBe('abc');
    await expect(readFile(files[3])).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(paths[3], 'body'), 'utf8')).toBe('body');
    expect(await readFile(join(paths[1], 'body'), 'utf8')).toBe('body');
  });
});
