import express from 'express';
import { createServer } from 'node:http';
import { EMPTY } from 'rxjs';
import { MockServerController } from './mock-server.controller';
import { MockRequestGuard } from './mock-request.guard';
import { MockServerLoggingInterceptor } from './mock-server-logging.interceptor';
import { randomUUID } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { normalizeIncoming, parseMockRules } from './mock-engine';
import { MockRuleService } from './mock-rule.service';
import { MockServerService } from './mock-server.service';

// Run against a migrated, isolated PostgreSQL database. Never fall back to DATABASE_URL.
const postgres = process.env.MOCK_TEST_DATABASE_URL ? describe : describe.skip;
postgres('PostgreSQL Mock concurrency', () => {
  const owner = randomUUID();
  let db: PrismaService;
  let service: MockRuleService;
  let servers: MockServerService;
  const step = (statusCode: number) => ({
    action: 'http',
    statusCode,
    body: '{}',
    headers: {},
    times: 1,
    delayMs: 0,
    intervalMs: 0,
  });
  const rule = (id: string, path: string, extra = {}) => ({
    id,
    name: id,
    path,
    method: 'GET',
    enabled: true,
    conditions: [],
    steps: [step(200)],
    exhausted: 'repeat_last',
    ...extra,
  });
  const create = (rules: unknown[]) =>
    db.mockServer.create({
      data: {
        workspaceID: owner,
        workspaceType: 'USER',
        collectionID: '',
        name: 'test',
        subdomain: randomUUID(),
        ruleSet: { revision: 0, rules: parseMockRules(rules) } as any,
      },
    });
  const run = async (
    server: Awaited<ReturnType<typeof create>>,
    path: string,
    batch = '',
  ) => {
    const result = await service.match(
      server.id,
      normalizeIncoming({ path, headers: { 'x-batch-id': batch } }),
      server,
    );
    if (!('rule' in result)) throw Error('Unexpected miss or stop');
    return result;
  };
  beforeAll(async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = process.env.MOCK_TEST_DATABASE_URL;
    try {
      db = new PrismaService();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
    await db.$connect();
    service = new MockRuleService(db);
    servers = new MockServerService(null, db, null, null);
  });
  afterAll(async () => {
    await db.mockServer.deleteMany({
      where: { workspaceID: owner, workspaceType: 'USER' },
    });
    await db.onModuleDestroy();
  });
  it('allocates exact ordinals for 529 rules, preserves every trace and leaves config untouched', async () => {
    const server = await create(
      Array.from({ length: 529 }, (_, i) =>
        rule('rule-' + String(i).padStart(4, '0'), '/' + i),
      ),
    );
    const meta = await servers.getMockServerBySubdomain(server.subdomain, true);
    expect(meta._tag).toBe('Right');
    if (meta._tag === 'Right') expect(meta.right).not.toHaveProperty('ruleSet');
    let total = 0;
    for (const count of [1, 8, 50, 100]) {
      const results = await Promise.all(
        Array.from({ length: count }, () => run(server, '/0')),
      );
      expect(results.map((r) => r.hit).sort((a, b) => a - b)).toEqual(
        Array.from({ length: count }, (_, i) => total + i + 1),
      );
      total += count;
      expect(
        results.every(
          (r) =>
            r.trace.length === 529 &&
            r.metrics.candidates === 1 &&
            !r.metrics.stateful,
        ),
      ).toBe(true);
      await Promise.all(
        results.map(() => servers.incrementHitCount(server.id)),
      );
    }
    const row = await db.mockServer.findUniqueOrThrow({
      where: { id: server.id },
      include: { stats: true },
    });
    expect(row.configVersion).toBe(server.configVersion);
    expect(row.ruleSet).toEqual(server.ruleSet);
    expect(Number(row.stats.hitCount)).toBe(total);
    const miss = await service.match(
      server.id,
      normalizeIncoming({ path: '/none' }),
      server,
    );
    expect(miss).toMatchObject({ unmatched: true });
    expect((await service.state(server.id, owner)).hits).toEqual({
      'rule-0000': total,
    });
  }, 30000);
  it('serializes fallback and returns exactly one failure per task and batch', async () => {
    const server = await create([
      rule('rule-fail', '/tasks/:taskId', {
        steps: [step(500)],
        exhausted: 'fallthrough',
      }),
      rule('rule-pass', '/tasks/:taskId'),
    ]);
    await Promise.all(
      ['a', 'b'].flatMap((batch) =>
        ['1', '2'].map(async (task) => {
          const results = await Promise.all(
            Array.from({ length: 25 }, () =>
              run(server, '/tasks/' + task, batch),
            ),
          );
          expect(results.filter((r) => r.step.statusCode === 500)).toHaveLength(
            1,
          );
          expect(
            results.filter((r) =>
              r.trace[0].reasons.some((x) => x.code === 'exhausted'),
            ),
          ).toHaveLength(24);
          expect(
            results
              .filter((r) => r.step.statusCode === 200)
              .map((r) => r.hit)
              .sort((a, b) => a - b),
          ).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
        }),
      ),
    );
  }, 30000);
  it('locks shared scenarios across different routes and preserves pause/reset/move semantics', async () => {
    const scenario = {
      name: 'task',
      requiredState: 'STARTED',
      nextState: 'done',
    };
    const rules = [
      rule('rule-one', '/one', { scenario }),
      rule('rule-two', '/two', { scenario }),
      rule('fallback', '/**', { pathMode: 'glob' }),
    ];
    const server = await create(rules);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        run(server, i % 2 ? '/one' : '/two'),
      ),
    );
    expect(results.filter((r) => r.rule.id !== 'fallback')).toHaveLength(1);
    const paused = await service.save(server.id, owner, {
      revision: 0,
      rules: rules.map((r) => ({ ...r, enabled: r.id === 'fallback' })),
    });
    expect(paused.hits.fallback).toBe(19);
    expect((await run(server, '/two')).hit).toBe(20);
    const reset = await service.reset(server.id, owner, 'rule-one');
    expect(reset.states).toEqual({ task: 'done' });
    const dest = await create([]);
    await service.move(server.id, owner, {
      revision: 1,
      targetRevision: 0,
      targetID: dest.id,
      ruleID: 'fallback',
    });
    expect((await service.state(dest.id, owner)).hits.fallback).toBe(20);
    expect((await run(dest, '/two')).hit).toBe(21);
    expect((await service.reset(dest.id, owner)).hits).toEqual({});
    expect((await run(dest, '/two')).hit).toBe(1);
    await db.mockServer.update({
      where: { id: dest.id },
      data: { isActive: false },
    });
    await expect(
      service.match(dest.id, normalizeIncoming({ path: '/two' })),
    ).resolves.toEqual({ stopped: true });
  }, 30000);
  it('runs HTTP requests through authentication, controller and logging with complete diagnostics', async () => {
    const server = await create(
      Array.from({ length: 529 }, (_, i) =>
        rule('rule-' + String(i).padStart(4, '0'), '/' + i),
      ),
    );
    const app = express();
    const guard = new MockRequestGuard(servers, null);
    const interceptor = new MockServerLoggingInterceptor(servers);
    const controller = new MockServerController(servers, service);
    const logged = jest.spyOn(servers, 'logRequest');
    const counted = jest.spyOn(servers, 'incrementHitCount');
    app.use(async (req, res) => {
      const context = {
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
      } as any;
      await guard.canActivate(context);
      interceptor.intercept(context, { handle: () => EMPTY });
      await controller.handleMockRequest(req, res);
    });
    const http = createServer(app);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    try {
      const port = (http.address() as { port: number }).port;

      await Promise.all(
        Array.from({ length: 100 }, async (_, i) => {
          const res = await fetch(
            'http://127.0.0.1:' + port + '/mock/' + server.subdomain + '/' + i,
          );
          expect(res.status).toBe(200);
          await res.text();
        }),
      );
      await Promise.all(
        [...logged.mock.results, ...counted.mock.results].map((r) => r.value),
      );
      const logs = await service.fullLogs(server.id, owner, 0, 100);
      const stored = await db.mockServerLog.findFirstOrThrow({
        where: { mockServerID: server.id },
      });
      expect((stored.mockMatch as any).traceGzip).toEqual(expect.any(String));
      const detail = await service.log(server.id, owner, stored.id);
      expect(detail.mockMatch).toEqual(
        logs.find((r) => r.id === stored.id)!.mockMatch,
      );
      expect(logs).toHaveLength(100);
      expect(logs.every((r) => (r.mockMatch as any).trace.length === 529)).toBe(
        true,
      );
      expect(
        (
          await db.mockServerStats.findUniqueOrThrow({
            where: { mockServerID: server.id },
          })
        ).hitCount,
      ).toBe(100n);
    } finally {
      logged.mockRestore();
      counted.mockRestore();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  }, 30000);
  it('lets an unrelated stateful route finish while another key is locked', async () => {
    const server = await create(
      ['one', 'two'].map((name) =>
        rule('rule-' + name, '/' + name, { steps: [step(202), step(200)] }),
      ),
    );
    const name = JSON.stringify([server.id, 'hit:rule-one']);
    let first: ReturnType<typeof run>;
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${name},0))`;
      first = run(server, '/one');
      const second = await run(server, '/two');
      expect(second.step.statusCode).toBe(202);
      expect((await service.state(server.id, owner)).hits).toEqual({
        'rule-two': 1,
      });
    });
    expect((await first).step.statusCode).toBe(202);
    expect((await run(server, '/one')).step.statusCode).toBe(200);
  }, 15000);
  it('revalidates an edited or newly private service before allocating a stale hit', async () => {
    const server = await create([rule('rule-edit', '/one')]);
    expect((await run(server, '/one')).hit).toBe(1);
    await service.save(server.id, owner, {
      revision: 0,
      rules: [rule('rule-edit', '/one', { steps: [step(202)] })],
    });
    const next = await run(server, '/one');
    expect(next.step.statusCode).toBe(202);
    expect(next.hit).toBe(1);
    await db.mockServer.update({
      where: { id: server.id },
      data: { isPublic: false },
    });
    await expect(
      service.match(server.id, normalizeIncoming({ path: '/one' }), server),
    ).resolves.toEqual({ stopped: true });
    expect((await service.state(server.id, owner)).hits).toEqual({
      'rule-edit': 1,
    });
  });
});
