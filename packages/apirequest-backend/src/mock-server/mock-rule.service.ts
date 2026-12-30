import { TableSession } from '../workbench-mcp/data-tables';
import { unpackLog } from './mock-log-trace';
import { performance } from 'node:perf_hooks';
import {
  advanceShared,
  clearProgress,
  HitAllocator,
  runtimeSelect,
  snapshot,
  withProgress,
} from './mock-runtime';
import { resolveMockAction } from './mock-actions';
import { workbenchEvents } from '../workbench-events';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { randomBytes } from 'node:crypto';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  RuleSet,
  Step,
  IncomingMock,
  parseMockRules,
  explainMock,
  renderStep,
  parseOptions,
  normalizeIncoming,
  ruleFromLog,
  compileMock,
  prepareMock,
  MockPlan,
} from './mock-engine';
export { parseMockRules, sseEvents, summarizeMockRules } from './mock-engine';
function invalid(field: string): never {
  throw new BadRequestException(`Invalid Mock rule field: ${field}`);
}
function object(input: unknown, field: string): Record<string, any> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    invalid(field);
  return input as Record<string, any>;
}
function string(input: unknown, field: string, max: number) {
  if (typeof input !== 'string' || input.length > max) invalid(field);
  return input as string;
}
function integer(input: unknown, field: string, min: number, max: number) {
  if (
    typeof input !== 'number' ||
    !Number.isInteger(input) ||
    input < min ||
    input > max
  )
    invalid(field);
  return input;
}

// 新版本不再解释旧标记。误在离线转换前启动时，阻止改写规则或清空尚未迁出的运行行。
function requireMigrated(rules: RuleSet['rules']) {
  if (rules.some(rule => rule.steps.some(step =>
    step.action === 'script' && /^\/\/[ \t]*@mock-state\b/.test(step.script?.code ?? '')
  ))) throw new ConflictException('请先执行 Mock 数据表迁移');
}

@Injectable()
export class MockRuleService {
  constructor(private readonly prisma: PrismaService) {
    this.allocator = new HitAllocator(prisma);
  }

  async state(id: string, uid: string) {
    const row = await this.prisma.mockServer.findFirst({
      where: {
        id,
        workspaceID: uid,
        workspaceType: 'USER',
        deletedAt: null,
        collectionID: '',
      },
      select: { ruleSet: true, runtime: { select: runtimeSelect } },
    });
    if (!row?.ruleSet) throw new NotFoundException('Mock service not found');
    return withProgress(row.ruleSet, row.runtime);
  }

  async save(id: string, uid: string, input: unknown) {
    const body = object(input, 'rule set');
    const revision = integer(
      body.revision,
      'revision',
      0,
      Number.MAX_SAFE_INTEGER,
    );
    const rules = parseMockRules(body.rules);
    requireMigrated(rules);
    const result = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ ruleSet: RuleSet | null }[]>`
        SELECT "ruleSet" FROM "MockServer"
        WHERE id = ${id} AND "workspaceID" = ${uid} AND "workspaceType" = 'USER' AND "deletedAt" IS NULL
        FOR UPDATE
      `;
      if (!row?.ruleSet) throw new NotFoundException('Mock service not found');
      requireMigrated(row.ruleSet.rules);
      const current = withProgress(
        row.ruleSet,
        await tx.mockRuntime.findMany({
          where: { mockServerID: id },
          select: runtimeSelect,
        }),
      );
      if (current.revision !== revision)
        throw new ConflictException(
          'Mock rules changed. Refresh before saving.',
        );
      if (current.kind === 'single' && rules.length !== 1)
        throw new BadRequestException(
          'A single Mock must contain exactly one rule',
        );
      const oldRules = new Map(
        parseMockRules(current.rules).map((rule) => [rule.id, rule]),
      );
      const retained = new Set(
        rules
          .filter((rule) =>
            // 整理显示名称或暂停规则不改变匹配和响应，保留命中计数。
            isDeepStrictEqual(
              { ...rule, enabled: true, name: '' },
              { ...oldRules.get(rule.id), enabled: true, name: '' },
            ),
          )
          .map((rule) => rule.id),
      );
      const hits = Object.fromEntries(
        Object.entries(current.hits).filter(([key]) =>
          retained.has(key.split('|', 1)[0]),
        ),
      );
      const config = {
        kind: current.kind ?? 'collection',
        revision: revision + 1,
        rules,
        options:
          body.options === undefined
            ? (current.options ?? {})
            : parseOptions(body.options),
      };
      await tx.$executeRaw`DELETE FROM "MockRuntime" WHERE "mockServerID"=${id} AND kind='hit'
        AND NOT (split_part(key,'|',1) = ANY(${[...retained]}::text[]))`;
      await tx.mockServer.update({
        where: { id },
        data: { ruleSet: config as unknown as Prisma.InputJsonValue },
        select: { id: true },
      });
      return { ...config, hits, states: current.states ?? {} };
    });
    workbenchEvents.publish(uid, 'mock', id);
    return result;
  }

  async move(id: string, uid: string, input: unknown) {
    const body = object(input, 'move');
    const revision = integer(
      body.revision,
      'revision',
      0,
      Number.MAX_SAFE_INTEGER,
    );
    const ruleID = string(body.ruleID, 'rule ID', 64);
    const targetID =
      body.targetID === null ? null : string(body.targetID, 'target ID', 64);
    if (targetID === id) invalid('target ID');
    const targetRevision =
      targetID === null
        ? null
        : integer(
            body.targetRevision,
            'target revision',
            0,
            Number.MAX_SAFE_INTEGER,
          );
    const result = await this.prisma.$transaction(async (tx) => {
      // 两个服务按相同顺序加锁，移动与实际请求计数在同一事务中串行化。
      const rows = await tx.$queryRaw<
        {
          id: string;
          name: string;
          ruleSet: RuleSet | null;
          isActive: boolean;
          isPublic: boolean;
          delayInMs: number;
        }[]
      >`
        SELECT id, name, "ruleSet", "isActive", "isPublic", "delayInMs" FROM "MockServer"
        WHERE id IN (${id}, ${targetID ?? id}) AND "workspaceID" = ${uid}
          AND "workspaceType" = 'USER' AND "collectionID" = '' AND "deletedAt" IS NULL
        ORDER BY id FOR UPDATE
      `;
      const source = rows.find((row) => row.id === id);
      const target = rows.find((row) => row.id === targetID);
      if (!source?.ruleSet || (targetID && !target?.ruleSet))
        throw new NotFoundException('Mock service not found');
      if (
        source.ruleSet.revision !== revision ||
        (target && target.ruleSet?.revision !== targetRevision)
      )
        throw new ConflictException(
          'Mock rules changed. Refresh before moving.',
        );
      if (target?.ruleSet?.kind === 'single')
        throw new BadRequestException(
          'Choose a Mock collection as the destination',
        );
      requireMigrated(source.ruleSet.rules);
      if (target?.ruleSet) requireMigrated(target.ruleSet.rules);
      const rule = source.ruleSet.rules.find((rule) => rule.id === ruleID);
      if (!rule) throw new NotFoundException('Mock rule not found');
      if (target?.ruleSet?.rules.some((entry) => entry.id === ruleID))
        throw new ConflictException(
          'Mock rule already exists in the destination',
        );
      // 将来源服务的默认延迟固化到规则，跨集合移动后保持实际响应时序。
      const movedRule = {
        ...rule,
        steps: rule.steps.map((step) => ({
          ...step,
          delayMs: step.delayMs ?? source.delayInMs,
        })),
      };
      // 移动同样遵守目标规则集的正文与文件容量限制。
      parseMockRules([...(target?.ruleSet?.rules ?? []), movedRule]);
      let destinationID: string;
      if (target?.ruleSet) {
        target.ruleSet.rules.push(movedRule);
        target.ruleSet.revision++;
        await tx.mockServer.update({
          where: { id: target.id },
          data: {
            ruleSet: target.ruleSet as unknown as Prisma.InputJsonValue,
          },
        });
        destinationID = target.id;
      } else {
        // 移出集合时连同新地址一起提交；失败回滚，避免出现空服务或重复规则。
        const destination = await tx.mockServer.create({
          data: {
            name: rule.name || source.name,
            subdomain: randomBytes(8).toString('hex'),
            creatorUid: uid,
            collectionID: '',
            workspaceType: 'USER',
            workspaceID: uid,
            isActive: source.isActive,
            isPublic: source.isPublic,
            delayInMs: source.delayInMs,
            ruleSet: {
              kind: 'single',
              revision: 0,
              rules: [movedRule],
            } as unknown as Prisma.InputJsonValue,
          },
        });
        destinationID = destination.id;
      }
      source.ruleSet.rules = source.ruleSet.rules.filter(
        (entry) => entry.id !== ruleID,
      );
      await tx.$executeRaw`UPDATE "MockRuntime" SET "mockServerID"=${destinationID}
        WHERE "mockServerID"=${id} AND kind='hit' AND split_part(key,'|',1)=${ruleID}`;
      source.ruleSet.revision++;
      await tx.mockServer.update({
        where: { id },
        data: {
          ruleSet: source.ruleSet as unknown as Prisma.InputJsonValue,
          ...(source.ruleSet.kind === 'single'
            ? { deletedAt: new Date(), isActive: false }
            : {}),
        },
      });
      return { destinationID };
    });
    workbenchEvents.publish(uid, 'mock', id);
    return result;
  }

  async reset(id: string, uid: string, ruleID?: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ ruleSet: RuleSet | null }[]>`
        SELECT "ruleSet" FROM "MockServer"
        WHERE id = ${id} AND "workspaceID" = ${uid} AND "workspaceType" = 'USER' AND "deletedAt" IS NULL
        FOR UPDATE
      `;
      if (!row?.ruleSet) throw new NotFoundException('Mock service not found');
      // 重置只清理匹配进度，独立表的生命周期不再与命中次数关联。
      requireMigrated(row.ruleSet.rules);
      if (ruleID) {
        const members = row.ruleSet.rules.filter((r) => r.id === ruleID);
        if (!members.length) throw new NotFoundException('Mock rule not found');
      }
      await clearProgress(tx, id, ruleID);
      return withProgress(
        row.ruleSet,
        ruleID
          ? await tx.mockRuntime.findMany({
              where: { mockServerID: id },
              select: runtimeSelect,
            })
          : [],
      );
    });
    workbenchEvents.publish(uid, 'mock', id);
    return result;
  }

  private readonly allocator: HitAllocator;
  private readonly plans = new Map<
    string,
    {
      version: string;
      ready: Promise<{ plan: MockPlan; options: RuleSet['options'] } | null>;
    }
  >();

  private configuration(id: string, version: string) {
    const cached = this.plans.get(id);
    if (cached?.version === version) return cached.ready;
    const pending = this.prisma.mockServer
      .findFirst({
        where: {
          id,
          configVersion: version,
          isActive: true,
          deletedAt: null,
          collectionID: '',
        },
        select: { ruleSet: true },
      })
      .then((row) => {
        if (!row?.ruleSet) return null;
        const config = row.ruleSet as unknown as RuleSet;
        return {
          plan: compileMock(config.rules),
          options: config.options ?? {},
        };
      });
    // Keep at most one compiled version of each service. Eviction only
    // affects memory usage and never removes persisted counters or rules.
    if (!cached && this.plans.size >= 64)
      this.plans.delete(this.plans.keys().next().value);
    this.plans.set(id, { version, ready: pending });
    pending.catch(() => {
      if (this.plans.get(id)?.ready === pending) this.plans.delete(id);
    });
    return pending;
  }

  async match(
    id: string,
    request: IncomingMock,
    guard?: { configVersion: string; workspaceID: string; isPublic: boolean },
  ) {
    const started = performance.now();
    const timing: Record<string, number> = {};
    let version = guard?.configVersion;
    for (;;) {
      if (!version) {
        const meta = await this.prisma.mockServer.findFirst({
          where: {
            id,
            deletedAt: null,
            collectionID: '',
            ruleSet: { not: Prisma.AnyNull },
          },
          select: {
            configVersion: true,
            isActive: true,
            isPublic: true,
            workspaceID: true,
          },
        });
        if (
          !meta?.isActive ||
          (guard &&
            (guard.workspaceID !== meta.workspaceID ||
              (guard.isPublic && !meta.isPublic)))
        )
          return { stopped: true } as const;
        version = meta.configVersion;
      }
      const cached = this.plans.get(id)?.version === version;
      const config = await this.configuration(id, version);
      if (!config) {
        version = undefined;
        continue;
      }
      timing.configMs = performance.now() - started;
      const { plan, options } = config;
      const prepared = prepareMock(plan, request);
      timing.prepareMs = performance.now() - started - timing.configMs;
      let selected: ReturnType<typeof prepared.select>;
      let before: Awaited<ReturnType<typeof snapshot>>;
      const stateful = prepared.candidates.some(
        (c) => c.sequential || !!c.rule.scenario,
      );
      const render = (s: NonNullable<typeof selected>) => {
        s.step = renderStep(s.step, request, s.params);
      };
      const allocation = performance.now();
      if (stateful) {
        const result = await advanceShared(
          this.prisma,
          id,
          version,
          prepared,
          timing,
          render,
        );
        if (!result) {
          version = undefined;
          continue;
        }
        ({ selected, before } = result);
      } else {
        before = await snapshot(this.prisma, id, prepared.diagnosticKeys);
        selected = prepared.select(before);
        if (selected) {
          render(selected);
          const hit = await this.allocator.allocate(
            id,
            version,
            selected.hitKey,
          );
          if (hit === null) {
            version = undefined;
            continue;
          }
          selected.hit = hit;
        }
      }
      timing.allocateMs = performance.now() - allocation;
      const traceStart = performance.now();
      const trace = prepared.trace(before);
      timing.traceMs = performance.now() - traceStart;
      const metrics = {
        ...timing,
        cached,
        stateful,
        candidates: prepared.candidates.length,
        rules: plan.ordered.length,
      };
      return selected
        ? { ...selected, trace, options, metrics, version }
        : { unmatched: true as const, trace, options, metrics };
    }
  }

  async runTableScript(
    id:string,owner:string,
    selected:{version:string;rule:{id:string};hitKey:string;step:Step;params:Record<string,string>},
    request:IncomingMock,
  ){
    const {step,params,hitKey,version,rule}=selected;
    if (/^\/\/[ \t]*@mock-state\b/.test(step.script?.code ?? ''))
      throw new ConflictException('请先执行 Mock 数据表迁移');
    const session=new TableSession(this.prisma,owner,'mock:'+id+':'+rule.id);
    const split=hitKey.indexOf('|');
    const result=await resolveMockAction(step,request,params,c=>session.run(c),split<0?'':hitKey.slice(split+1));
    // 生成的状态码、响应头、延迟均通过统一校验后，才允许持久化。
    await session.commit({id,version});
    return result;
  }

  preview(input: unknown) {
    const raw = object(input, 'preview');
    return this.inspectState(
      { revision: 0, rules: parseMockRules(raw.rules), hits: {}, states: {} },
      raw,
    );
  }

  async inspect(id: string, uid: string, input: unknown) {
    return this.inspectState(await this.state(id, uid), input);
  }

  private async inspectState(current: RuleSet, input: unknown) {
    const raw = object(input, 'preview');
    const state =
      raw.rules === undefined
        ? current
        : { ...current, rules: parseMockRules(raw.rules) };
    const request = normalizeIncoming(raw.request ?? raw);
    const result = explainMock(state, request);
    let step = result.selection
      ? renderStep(result.selection.step, request, result.selection.params)
      : undefined;
    if (step?.action === 'script') {
      try {
        step = await resolveMockAction(step, request, result.selection!.params);
      } catch (error) {
        throw new BadRequestException(
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return {
      trace: result.trace,
      selection: result.selection
        ? {
            ...result.selection,
            step: step!,
          }
        : null,
      fallback: !result.selection ? (state.options?.fallback ?? null) : null,
      states: state.states ?? {},
    };
  }

  private async requireRuleServer(id: string, uid: string) {
    const row = await this.prisma.mockServer.findFirst({
      where: {
        id,
        workspaceID: uid,
        workspaceType: 'USER',
        deletedAt: null,
        collectionID: '',
        ruleSet: { not: Prisma.AnyNull },
      },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('Mock service not found');
  }

  async fullLogs(id: string, uid: string, skip: number, take: number) {
    await this.requireRuleServer(id, uid);
    const rows = await this.prisma.mockServerLog.findMany({
      where: { mockServerID: id },
      orderBy: [{ executedAt: 'desc' }, { id: 'desc' }],
      skip,
      take,
    });
    return Promise.all(rows.map(unpackLog));
  }

  async logs(id: string, uid: string, skip = 0) {
    await this.requireRuleServer(id, uid);
    return this.prisma.$queryRaw<any[]>`
      SELECT id, "requestMethod", "requestPath", "responseStatus", "responseTime", "executedAt",
        jsonb_strip_nulls(to_jsonb(summary)) AS "mockMatch"
      FROM (
        SELECT id, "requestMethod", "requestPath", "responseStatus", "responseTime", "executedAt", "mockMatch"
        FROM "MockServerLog" WHERE "mockServerID" = ${id}
        ORDER BY "executedAt" DESC, id DESC OFFSET ${skip} LIMIT 26
      ) page
      LEFT JOIN LATERAL jsonb_to_record(page."mockMatch")
        AS summary(name text, upstream text, recorded boolean) ON true
      ORDER BY "executedAt" DESC, id DESC
    `;
  }

  async log(id: string, uid: string, logID: string) {
    await this.requireRuleServer(id, uid);
    const log = await this.prisma.mockServerLog.findFirst({
      where: { id: logID, mockServerID: id },
    });
    if (!log) throw new NotFoundException('Mock request not found');
    return unpackLog(log);
  }
  async clearLogs(id: string, uid: string) {
    await this.state(id, uid);
    await this.prisma.mockServerLog.deleteMany({ where: { mockServerID: id } });
    workbenchEvents.publish(uid, 'mock', id);
    return { cleared: true };
  }
  async capture(id: string, uid: string, logID: string) {
    return ruleFromLog(await this.log(id, uid, logID));
  }
}
