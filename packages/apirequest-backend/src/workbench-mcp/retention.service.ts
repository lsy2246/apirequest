import {
  historyRule,
  resolveExclusions,
  clearResponseParts,
  type PartialFiles,
} from '../user-history/history-retention';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Inject,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  retentionCriteria,
  historyDefaults,
  type HistoryContent,
  type HistoryExclusions,
  retentionRequest as request,
  retentionPolicy,
  retentionKinds,
  planRetention,
  retentionDue,
  eligibleReport,
  captureItem,
  retentionStats,
  sameRetentionItem,
  retentionBatches,
  type RetentionItem,
  type RetentionKind,
  type RetentionPolicy,
} from '@apirequest/data';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { LOCAL_WORKSPACE_UID as ownerUid } from 'src/auth/local-workspace/policy';
import { WorkbenchHistoryResultsService } from 'src/user-history/workbench-history-results.service';
import { decrypt, encrypt } from 'src/utils';
import { workbenchEvents } from '../workbench-events';
import { revision } from './contract';
import { workbenchSessions } from './workbench-sessions';
import { mcpCapture } from './mcp-capture';
import { WorkbenchAutomationService } from './automation.service';
import { WorkbenchLoadTests } from './workbench-load-tests';
import type { WorkbenchExecutor } from './workbench-executor';
import { capacityLimit } from 'src/capacity/capacity.service';

const policyID = 'retention:' + ownerUid;
type Item = RetentionItem & { members?: string[]; deliveries?: string[] };
type HistoryScope = {
  content: HistoryContent;
  requestIds?: string[];
  exclusions: HistoryExclusions;
};
type Snapshot = {
  scope?: HistoryScope;
  kind: RetentionKind;
  pending: Item[];
  expires: number;
  revision: number;
  busy?: boolean;
};
type DB = Prisma.TransactionClient;
const decode = (s: string) => JSON.parse(decrypt(s));

@Injectable()
export class RetentionService {
  private readonly previews = new Map<string, Snapshot>();
  private readonly active = new Set<RetentionKind>();
  private readonly logger = new Logger(RetentionService.name);
  private readonly schema: Prisma.Sql;
  private polling = false;
  constructor(
    private db: PrismaService,
    private config: ConfigService,
    private history: WorkbenchHistoryResultsService,
    private automation: WorkbenchAutomationService,
    private loads: WorkbenchLoadTests,
    @Inject('WORKBENCH_EXECUTOR') private executor: WorkbenchExecutor,
  ) {
    const schema =
      new URL(config.getOrThrow<string>('DATABASE_URL')).searchParams.get(
        'schema',
      ) || 'public';
    this.schema = Prisma.raw('"' + schema.replaceAll('"', '""') + '".');
  }
  private async settings(db: DB = this.db) {
    const row = await db.workbenchConfig.findFirst({
      where: { id: policyID, ownerUid, kind: 'retention' },
    });
    const rules: RetentionPolicy = row
      ? retentionPolicy.parse(JSON.parse(row.value))
      : {};
    return {
      rules,
      revision: row?.revision ?? 0,
      capture: !!this.config.get('APIREQUEST_CAPTURE_CONTROL_URL'),
    };
  }
  private async displayedSettings() {
    const state = await this.settings();
    const { rule, conflict } = historyRule(
      state.rules,
      await this.history.policy(ownerUid),
    );
    delete state.rules.responses;
    state.rules.history = rule;
    return { ...state, historyConflict: conflict };
  }
  private async historyScope(
    kind: RetentionKind,
    rules: RetentionPolicy,
    criteria?: ReturnType<typeof retentionCriteria.parse>,
    trial = false,
  ): Promise<HistoryScope | undefined> {
    if (kind !== 'history') return;
    const { rule } = historyRule(rules, await this.history.policy(ownerUid));
    // 只有试算可读取未保存的排除项。手动执行不能用客户端传入的空列表覆盖保护规则。
    return {
      content: criteria
        ? (criteria.rule.content ?? historyDefaults())
        : rule.content!,
      requestIds: criteria?.requestIds,
      exclusions:
        (trial ? criteria?.rule.exclusions : undefined) ?? rule.exclusions!,
    };
  }
  async handle(input: unknown) {
    const parsed = request.safeParse(input);
    if (!parsed.success) throw new BadRequestException('无效的清理条件');
    const op = parsed.data;
    if (op.action === 'settings') return this.displayedSettings();
    if (op.action === 'mirrors') {
      const rows = await this.db.workbenchConfig.findMany({
        where: { ownerUid, kind: 'automation_receipt', id: { in: op.ids } },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    }
    // 旧客户端的响应清理只在入口映射到统一历史规则，不能扩大到请求本身。
    if (op.action === 'preview' && op.criteria.kind==='responses'){
      op.criteria.kind='history'
      op.criteria.rule.content=historyDefaults(false)
    }
    if (op.action === 'stats') {
      if(op.kind==='responses'){
        const scope=await this.historyScope('history',(await this.settings()).rules)
        return retentionStats(await this.items('history',this.db,undefined,{...scope!,content:historyDefaults(false)}))
      }
      return this.stats(op.kind)
    }
    if (op.action === 'cancel') {
      this.previews.delete(op.token);
      return {};
    }
    if (op.action === 'step') {
      const job = this.previews.get(op.token);
      if (!job || job.expires < Date.now() || job.busy)
        throw new ConflictException('请重新预览');
      const started = Date.now();
      job.busy = true;
      try {
        const result = await this.step(job);
        // 只在当前批次成功推进后续期。过期、取消、规则不同的预览不能恢复，也不扩大清理范围。
        for (const token of op.waiting ?? []) {
          const next = this.previews.get(token);
          if (
            next &&
            !next.busy &&
            next.revision === job.revision &&
            next.expires >= started
          )
            next.expires = job.expires;
        }
        if (!job.pending.length) this.previews.delete(op.token);
        return result;
      } finally {
        job.busy = false;
      }
    }
    const state = await this.settings();
    if (op.action === 'save') {
      const { kind, rule } = op;
      if (
        !retentionCriteria.safeParse({ kind, rule }).success ||
        ((kind === 'history' || kind === 'responses') &&
          rule.days > capacityLimit('historyRetentionDays'))
      )
        throw new BadRequestException('保留规则无效');
      if (state.revision !== op.revision)
        throw new ConflictException('设置已变化，请重新读取');
      await this.db.$transaction(async (tx) => {
        if (kind === 'responses')
          throw new BadRequestException('请使用统一的请求历史规则');
        if (kind === 'history') {
          if (!rule.content || !rule.exclusions)
            throw new BadRequestException('请选择清理内容并确认排除项');
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workbench-history:' + ownerUid}))`;
          // 一次提交规则和排除项，旧任务不再单独执行。保留静态排除项供历史策略读取。
          const update = {
            autoCleanup: false,
            excludedRequestIds: rule.exclusions.ids,
          };
          await tx.workbenchHistoryPolicy.upsert({
            where: { uid: ownerUid },
            create: { uid: ownerUid, ...update },
            update,
          });
          delete state.rules.responses;
        }
        const value = JSON.stringify({ ...state.rules, [kind]: rule });
        if (!state.revision)
          await tx.workbenchConfig.create({
            data: { id: policyID, ownerUid, kind: 'retention', value },
          });
        else
          await tx.workbenchConfig.update({
            where: { id: policyID, ownerUid, revision: op.revision },
            data: { value, revision: { increment: 1 } },
          });
      });
      return this.displayedSettings();
    }
    const { kind } = op.criteria;
    const scope = await this.historyScope(
      kind,
      state.rules,
      op.criteria,
      op.trial,
    );
    const { picked, ...stats } = planRetention(
      await this.items(kind, this.db, undefined, scope),
      op.criteria,
      Date.now(),
      op.trial,
    );
    if (op.trial) return { ...stats, token: '' };
    const token = randomUUID();
    this.expire();
    if (this.previews.size >= 32)
      throw new ConflictException('请关闭其他清理预览后重试');
    if (picked.length)
      this.previews.set(token, {
        kind,
        scope,
        pending: picked,
        revision: state.revision,
        expires: Date.now() + 600000,
      });
    return { ...stats, token };
  }
  private expire() {
    for (const [id, p] of this.previews)
      if (!p.busy && p.expires < Date.now()) this.previews.delete(id);
  }
  private async stats(kind: RetentionKind) {
    if (kind === 'ai') {
      // 按审批组计数，容量仍累加所有成员。数据库只返回汇总数字。
      const [result] = await this.db.$queryRaw<
        { count: number; bytes: number }[]
      >(Prisma.sql`
        SELECT count(DISTINCT "proposalGroupId")::float8 AS count,
          coalesce(sum(pg_column_size(value) + coalesce(pg_column_size("runSummary"), 0)), 0)::float8 AS bytes
        FROM ${this.schema}"WorkbenchConfig"
        WHERE "ownerUid"=${ownerUid} AND kind='mcp-proposal'`);
      return result;
    }
    if (kind === 'capture')
      return retentionStats(await this.items(kind));
    const sql =
      kind === 'history'
        ? Prisma.sql`
     SELECT pg_column_size(h.request)+pg_column_size(h."responseMetadata")+
       CASE WHEN r."cleanedAt" IS NULL THEN coalesce(r.size,0)+coalesce((SELECT sum(a.size) FROM ${this.schema}"WorkbenchHistoryAttachment" a WHERE a."resultId"=r.id),0) ELSE 0 END AS bytes
     FROM ${this.schema}"UserHistory" h LEFT JOIN ${this.schema}"WorkbenchHistoryResult" r ON r."historyId"=h.id
     WHERE h."userUid"=${ownerUid}`
        : kind === 'mock'
          ? Prisma.sql`
     SELECT pg_column_size(l."requestHeaders")+pg_column_size(l."responseHeaders")+coalesce(pg_column_size(l."requestBody"),0)+coalesce(pg_column_size(l."responseBody"),0)+coalesce(pg_column_size(l."mockMatch"),0)+octet_length(l."requestPath") AS bytes
     FROM ${this.schema}"MockServerLog" l JOIN ${this.schema}"MockServer" m ON m.id=l."mockServerID"
     WHERE m."workspaceID"=${ownerUid} AND m."workspaceType"='USER'`
          : Prisma.sql`SELECT pg_column_size(c.value)+coalesce(pg_column_size(c."runSummary"),0)
     ${kind === 'automation' ? Prisma.sql`+coalesce((SELECT sum(pg_column_size(p.value)) FROM ${this.schema}"WorkbenchAutomationCheckpoint" p WHERE p."reportId"=c.id),0)` : Prisma.empty} AS bytes
     FROM ${this.schema}"WorkbenchConfig" c WHERE c."ownerUid"=${ownerUid} AND c.kind=${kind === 'automation' ? 'automation_report' : 'load_test_report'}`;
    const [result] = await this.db.$queryRaw<
      { count: number; bytes: number }[]
    >(Prisma.sql`
    SELECT count(*)::float8 AS count, coalesce(sum(bytes),0)::float8 AS bytes FROM (${sql}) stored`);
    return result;
  }
  private async items(
    kind: RetentionKind,
    db: DB = this.db,
    ids?: string[],
    scope?: HistoryScope,
  ): Promise<Item[]> {
    if (kind === 'capture') {
      const sessions = await mcpCapture<Parameters<typeof captureItem>[0][]>(
        this.config,
        'archive_list',
      );
      return sessions.map(captureItem);
    }
    if (kind === 'mock') {
      const rows = await db.$queryRaw<Item[]>(Prisma.sql`
    SELECT l.id,l."mockServerID" AS "group",l."requestPath" AS name, l."responseStatus"::text AS status,
    (extract(epoch FROM l."executedAt")*1000)::float8 AS time, l.xmin::text AS version, (pg_column_size(l."requestHeaders")+pg_column_size(l."responseHeaders")+coalesce(pg_column_size(l."requestBody"),0)+coalesce(pg_column_size(l."responseBody"),0)+coalesce(pg_column_size(l."mockMatch"),0)+octet_length(l."requestPath"))::float8 AS bytes
    FROM ${this.schema}"MockServerLog" l JOIN ${this.schema}"MockServer" m ON m.id=l."mockServerID"
    WHERE m."workspaceID"=${ownerUid} AND m."workspaceType"='USER'
    ${ids ? Prisma.sql`AND l.id IN (${Prisma.join(ids)}) FOR UPDATE OF l` : Prisma.empty}`);
      return rows;
    }
    if (kind === 'history') {
      const resolved =
        scope ??
        (await this.historyScope(kind, (await this.settings(db)).rules))!;
      const { content, requestIds } = resolved;
      const exclude = await resolveExclusions(
        db,
        ownerUid,
        this.schema,
        resolved.exclusions,
      );
      const body = Prisma.sql`(r.id IS NOT NULL AND r."cleanedAt" IS NULL AND coalesce(r.metadata->>'bodyCleared','false')<>'true')`;
      const aliases = Prisma.sql`ARRAY[r."requestId",h.request->>'id',h.request->>'_ref_id']::text[]`;
      const rows = await db.$queryRaw<Item[]>(Prisma.sql`
    SELECT h.id, (extract(epoch FROM ${content.record ? Prisma.sql`h."executedOn"` : Prisma.sql`r."savedAt"`})*1000)::float8 AS time,
     h."reqType"::text AS status, r.kind AS type, coalesce(h.request->>'endpoint',h.request->>'url','') AS name,
     (h."isStarred" OR ${aliases} && ${exclude}::text[]) AS protected,
     concat_ws('/',h.xmin::text,r.id,r.xmin::text,r."savedAt",r."cleanedAt",a.version) AS version,
     (${content.record ? Prisma.sql`pg_column_size(h.request) + pg_column_size(h."responseMetadata") +` : Prisma.empty}
        CASE WHEN ${content.body} AND ${body} THEN r.size ELSE 0 END +
        CASE WHEN ${content.attachments} AND r."cleanedAt" IS NULL THEN coalesce(a.bytes,0) ELSE 0 END)::float8 AS bytes
    FROM ${this.schema}"UserHistory" h LEFT JOIN ${this.schema}"WorkbenchHistoryResult" r ON r."historyId"=h.id
    LEFT JOIN LATERAL (SELECT sum(f.size) AS bytes, string_agg(f.id,',' ORDER BY f.id) AS version
      FROM ${this.schema}"WorkbenchHistoryAttachment" f WHERE f."resultId"=r.id) a ON true
    WHERE h."userUid"=${ownerUid}
    ${content.record ? Prisma.empty : Prisma.sql`AND r."cleanedAt" IS NULL AND ((${content.body} AND ${body}) OR (${content.attachments} AND a.version IS NOT NULL))`}
    ${requestIds ? Prisma.sql`AND ${aliases} && ${requestIds}::text[]` : Prisma.empty}
    ${ids ? Prisma.sql`AND h.id IN (${Prisma.join(ids)}) FOR UPDATE OF h` : Prisma.empty}`);
      for (const row of rows) row.protected ||= this.history.isWriting(row.id);
      return rows;
    }
    const category = {
      ai: 'mcp-proposal',
      load: 'load_test_report',
      automation: 'automation_report',
    }[kind];
    const rows = await db.$queryRaw<
      {
        id: string;
        stamp: Date;
        approvalId: string | null;
        value: string;
        bytes: number;
        version: string;
      }[]
    >(Prisma.sql`
    SELECT c.id,c."updatedOn" AS stamp,c.xmin::text AS version,
      ${kind === 'automation' ? Prisma.sql`c."runSummary"` : kind === 'ai' ? Prisma.sql`c."proposalRetention"` : Prisma.sql`c.value`} AS value,
      c."proposalGroupId" AS "approvalId",
      (pg_column_size(c.value)+coalesce(pg_column_size(c."runSummary"),0) ${kind === 'automation' ? Prisma.sql`+coalesce((SELECT sum(pg_column_size(p.value)) FROM ${this.schema}"WorkbenchAutomationCheckpoint" p WHERE p."reportId"=c.id),0)` : Prisma.empty})::float8 AS bytes
    FROM ${this.schema}"WorkbenchConfig" c WHERE c."ownerUid"=${ownerUid} AND c.kind=${category}
    ${ids ? Prisma.sql`AND ${kind === 'ai' ? Prisma.sql`c."proposalGroupId"` : Prisma.sql`c.id`} IN (${Prisma.join(ids)}) FOR UPDATE OF c` : Prisma.empty}`);
    if (kind === 'ai') {
      const groups = new Map<string, Item>();
      const tokens = await db.workbenchConfig.findFirst({
        where: { ownerUid, kind: 'mcp-token-set' },
      });
      const queued = new Set(
        (
          await db.workbenchConfig.findMany({
            where: { ownerUid, kind: 'automation_run_queued' },
            select: { id: true },
          })
        ).map((j) => j.id),
      );
      const active = new Set<string>(
        tokens ? decode(tokens.value).map((t: { id: string }) => t.id) : [],
      );
      for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) {
        const p = decode(r.value),
          id = r.approvalId!;
        const status =
          p.status !== 'pending'
            ? p.status
            : !active.has(p.epoch)
              ? 'revoked'
              : p.expiresAt < Date.now()
                ? 'expired'
                : 'pending';
        const item = groups.get(id) ?? {
          id,
          members: [] as string[],
          time: 0,
          bytes: 0,
          version: '',
          protected: false,
          name: p.change?.entity,
          type: p.change?.operation,
          status,
        };
        const waiting =
          p.status === 'pending' &&
          active.has(p.epoch) &&
          !(p.expiresAt < Date.now());
        const task = p.result?.taskId;
        item.protected ||=
          waiting ||
          ![
            'pending',
            'applied',
            'failed',
            'expired',
            'revoked',
            'rejected',
            'conflict',
          ].includes(p.status) ||
          !!(
            task &&
            (this.automation.hasActiveRun(task) ||
              this.loads.hasActiveRun(task) ||
              this.executor.hasActiveRequest(task) ||
              queued.has(task + ':job') ||
              this.hasSessionTask(p.result))
          );
        item.members!.push(r.id);
        item.bytes += r.bytes;
        item.time = Math.max(
          item.time,
          r.stamp.getTime(),
          p.status === 'pending' && active.has(p.epoch) ? p.expiresAt : 0,
        );
        item.version += r.id + '=' + r.version + ';';
        groups.set(id, item);
      }
      return [...groups.values()];
    }
    const reports = new Map<string, Item>();
    for (const row of rows) {
      const data = row.value ? decode(row.value) : {};
      reports.set(row.id, {
        id: row.id,
        time: row.stamp.getTime(),
        version: row.version,
        bytes: row.bytes,
        name: data.name,
        status: data.automation?.status ?? data.status,
        type: data.trigger ?? 'manual',
        group:
          kind === 'automation'
            ? (data.planID ?? data.source?.planID ?? '')
            : undefined,
        protected:
          !eligibleReport(data) ||
          this.automation.hasActiveRun(row.id) ||
          this.loads.hasActiveRun(row.id),
        deliveries: [],
      });
    }
    if (kind === 'automation') {
      const related = await db.workbenchConfig.findMany({
        where: {
          ownerUid,
          kind: {
            in: ['automation_webhook_delivery', 'automation_run_queued'],
          },
        },
        select: { id: true, kind: true, value: true, revision: true },
        orderBy: { id: 'asc' },
      });
      for (const r of related) {
        if (r.kind === 'automation_run_queued') {
          const item = reports.get(r.id.slice(0, -4));
          if (item) item.protected = true;
        } else {
          const d = decode(r.value),
            item = reports.get(d.reportID);
          if (!item) continue;
          item.protected ||= !['sent', 'skipped', 'failed'].includes(d.status);
          item.deliveries!.push(r.id);
          item.version += ':' + r.id + ':' + r.revision;
          item.bytes += Buffer.byteLength(r.value);
        }
      }
    }
    return [...reports.values()];
  }
  private hasSessionTask(result: { sessionId?: string; taskId: string }) {
    if (!result.sessionId) return false;
    // A live client owns request jobs. Retain the receipt until disconnect.
    try {
      return !!workbenchSessions.resolve(ownerUid, result.sessionId);
    } catch {
      return false;
    }
  }
  private async step(job: Snapshot) {
    const { kind, pending } = job;
    if (this.active.has(kind)) throw new ConflictException('该类别正在清理');
    this.active.add(kind);
    try {
      if ((await this.settings()).revision !== job.revision)
        throw new ConflictException('清理规则已更新，请重新预览');
      const batch = pending.slice(-retentionBatches(kind));
      let files: PartialFiles = [];
      const check = async (db: DB) => {
        if (job.scope) {
          await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workbench-history:' + ownerUid}))`;
          const currentState = await this.settings(db);
          if (currentState.revision !== job.revision)
            throw new ConflictException('清理规则已更新，请重新预览');
          // 旧策略的排除项可能在预览之后发生变化。
          if (!currentState.rules.history?.content)
            job.scope.exclusions.ids = (
              await this.history.policy(ownerUid, db)
            ).excludedRequestIds;
        }
        const current = await this.items(
          kind,
          db,
          // 按组重新锁定并校验，预览后增减成员的组整体跳过。
          batch.map((r) => r.id),
          job.scope,
        );
        const map = new Map(current.map((r) => [r.id, r]));
        const matched = batch.filter((r) => {
          const v = map.get(r.id);
          return v && sameRetentionItem(r, v);
        });
        const ids = matched.map((r) => r.id);
        if (!ids.length) return [];
        if (kind === 'mock')
          await db.mockServerLog.deleteMany({
            where: {
              id: { in: ids },
              mockServer: { workspaceID: ownerUid, workspaceType: 'USER' },
            },
          });
        if (job.scope?.content.record)
          await db.userHistory.deleteMany({
            where: { userUid: ownerUid, isStarred: false, id: { in: ids } },
          });
        else if (job.scope)
          files = await clearResponseParts(
            db,
            ownerUid,
            ids,
            job.scope.content,
            this.schema,
          );
        if (kind === 'capture')
          await mcpCapture(this.config, 'archive_delete', {
            session: ids[0],
            expected: matched[0].version,
          });
        if (kind === 'automation') {
          await db.workbenchConfig.deleteMany({
            where: {
              ownerUid,
              kind: 'automation_webhook_delivery',
              id: { in: matched.flatMap((r) => r.deliveries ?? []) },
            },
          });
          await db.workbenchConfig.deleteMany({
            where: { ownerUid, kind: 'automation_report', id: { in: ids } },
          });
          // A manual report can have a linked IndexedDB copy in a disconnected browser.
          const mirrors = matched.filter(
            (r) => r.type !== 'schedule' && !r.id.startsWith('manual-'),
          );
          if (mirrors.length)
            await db.workbenchConfig.createMany({
              data: mirrors.map((r) => ({
                id: r.id,
                ownerUid,
                kind: 'automation_receipt',
                value: '{}',
              })),
            });
        }
        if (kind === 'load')
          await db.workbenchConfig.updateMany({
            where: { ownerUid, kind: 'load_test_report', id: { in: ids } },
            data: { kind: 'load_receipt', value: '{}' },
          });
        if (kind === 'ai') {
          const proposals = await db.workbenchConfig.findMany({
            where: {
              ownerUid,
              kind: 'mcp-proposal',
              id: { in: matched.flatMap((r) => r.members!) },
            },
          });
          for (const p of proposals) {
            const value = decode(p.value);
            const receipt = encrypt(
              JSON.stringify({
                id: p.id,
                status: value.status === 'pending' ? 'expired' : value.status,
                fingerprint: revision(value.change),
                cleaned: true,
              }),
            );
            await db.workbenchConfig.update({
              where: { id: p.id, ownerUid, revision: p.revision },
              data: {
                kind: 'mcp-receipt',
                value: receipt,
                proposalGroupId: null,
                proposalRetention: null,
                proposalSummary: null,
                proposalEpoch: null,
                proposalExpiresAt: null,
                proposalStatus: null,
              },
            });
          }
        }
        return ids;
      };
      const removed =
        kind === 'capture'
          ? await check(this.db)
          : await this.db.$transaction(check, { timeout: 30000 });
      pending.splice(-batch.length);
      if (files.length) await this.history.removePartialFiles(files);
      if (removed.length) {
        if (kind === 'history')
          void this.history.reapDeletedHistory();
        workbenchEvents.publish(
          ownerUid,
          kind === 'load'
            ? 'automation'
            : kind,
        );
      }
      job.expires = Date.now() + 600000;
      return {
        processed: batch.length,
        removed: removed.length,
        remaining: pending.length,
        reportIds: ['automation', 'load'].includes(kind) ? removed : [],
      };
    } finally {
      this.active.delete(kind);
    }
  }
  @Cron('30 * * * * *')
  async maintain() {
    if (this.polling) return;
    this.polling = true;
    try {
      this.expire();
      const state = await this.displayedSettings();
      for (const kind of retentionKinds) {
        const rule = state.rules[kind];
        if (
          !rule?.enabled ||
          this.active.has(kind) ||
          (kind === 'capture' && !state.capture)
        )
          continue;
        const id = policyID + ':' + kind;
        const last = await this.db.workbenchConfig.findFirst({
          where: { ownerUid, id, kind: 'retention-clock' },
        });
        if (!retentionDue(kind, rule, Number(last?.value ?? 0))) continue;
        try {
          const now = Date.now();
          const scope = await this.historyScope(kind, state.rules);
          const { picked } = planRetention(
            await this.items(kind, this.db, undefined, scope),
            { kind, rule },
            now,
            true,
          );
          const job = {
            kind,
            scope,
            pending: picked,
            revision: state.revision,
            expires: 0,
          };
          while (job.pending.length) {
            await this.step(job);
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          await this.db.workbenchConfig.upsert({
            where: { id },
            create: {
              ownerUid,
              id,
              kind: 'retention-clock',
              value: String(now),
            },
            update: { value: String(now) },
          });
        } catch {
          this.logger.warn('Automatic cleanup deferred: ' + kind);
        }
      }
    } finally {
      this.polling = false;
    }
  }
}
