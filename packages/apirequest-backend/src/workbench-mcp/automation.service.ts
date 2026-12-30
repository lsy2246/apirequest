import {scriptTables} from '../data-tables/service';
import {tablePort} from '../mock-server/table-bridge';
import { automationSelection } from './automation-selection';
import { lockSelections } from './automation-deletion';
import type { Prisma } from 'src/generated/prisma/client';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { CronTime } from 'cron';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { WorkerPool } from 'src/capacity/worker-pool';
import * as E from 'fp-ts/Either';
import {
  getAutomationConfig,
  emptyAutomationPlan,
  validScheduleInterval,
  Environment,
  EnvironmentVariable,
  GlobalEnvironment,
  scheduleDeadline,
  type AutomationConfig,
} from '@apirequest/data';
import { ReqType } from 'src/types/RequestTypes';
import { capacityLimit, capacitySnapshot } from 'src/capacity/capacity.service';
import { LOCAL_WORKSPACE_UID } from 'src/auth/local-workspace/policy';
import { PrismaService } from 'src/prisma/prisma.service';
import { CollectionFolder } from 'src/types/CollectionFolder';
import { UserCollectionService } from 'src/user-collection/user-collection.service';
import { decrypt, encrypt, transformCollectionData } from 'src/utils';
import { object, validateData } from './contract';
import { McpDomainService } from './domain.service';
import { workbenchEvents } from '../workbench-events';
import { AutomationWebhookService } from './automation-webhook.service';
import { WorkbenchRequestCasesService } from './request-cases.service';
import {
  automationReportKind as reportKind,
  encodeAutomationSummary,
} from './automation-report';

type Rule =
  | { type: 'interval'; minutes: number }
  | { type: 'daily'; time: string; timezone: string }
  | { type: 'weekly'; time: string; timezone: string; weekday: number };

type Variable = {
  key: string;
  initialValue: string;
  currentValue: string;
  secret: boolean;
};
type Schedule = {
  planID: string;
  environmentID: string | null;
  rule: Rule | null;
  draftRule?: Rule | null;
  overrides: { key: string; value: string }[];
  nextRunAt: number | null;
  leaseUntil?: number;
};

type AutomationProgress = {
  completed: number;
  total: number;
  report?: Record<string, any>;
  recovery?: unknown;
  checkpoint?:
    | { kind: 'start' }
    | { kind: 'before'; inFlight: unknown }
    | { kind: 'complete'; result: unknown; envs: unknown; scopedEnvs: unknown };
};

const scheduleKind = 'automation_schedule';
const queuedRunKind = 'automation_run_queued';
const acceptedRunKind = 'automation_run';
type ManualRun = {
  environmentId?: string | null;
  id: string;
  planID: string;
  name: string;
  createdAt: string;
  input?: {
    collection: CollectionFolder;
    envs: { global: Variable[]; selected: Variable[] };
    environmentID: string | null;
    iterationData?: Variable[][];
    config: Partial<AutomationConfig>;
  };
};
type RunStatus =
  'preparing' | 'running' | 'pausing' | 'paused' | 'completed' | 'failed';
const timeoutMs = 5 * 60_000;
const encode = (value: unknown) => encrypt(JSON.stringify(value));
const decode = <T>(value: string): T => JSON.parse(decrypt(value));

function nextRun(rule: Rule, after: number, anchor = after): number {
  if (rule.type === 'interval') {
    const period = rule.minutes * 60_000;
    return anchor + (Math.floor((after - anchor) / period) + 1) * period;
  }
  const [hour, minute] = rule.time.split(':').map(Number);
  return new CronTime(
    `${minute} ${hour} * * ${rule.type === 'weekly' ? rule.weekday : '*'}`,
    rule.timezone,
  )
    .getNextDateFrom(new Date(after), rule.timezone)
    .toMillis();
}

function parseRule(value: unknown): Rule | null {
  if (value === null) return null;
  object(value);
  if (
    value.type === 'interval' &&
    typeof value.minutes === 'number' && validScheduleInterval(value.minutes)
  ) {
    return { type: 'interval', minutes: Number(value.minutes) };
  }
  if (
    (value.type === 'daily' || value.type === 'weekly') &&
    typeof value.time === 'string' &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(value.time) &&
    typeof value.timezone === 'string' &&
    value.timezone.length <= 100
  ) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value.timezone });
    } catch {
      throw new BadRequestException('Invalid schedule time zone');
    }
    const clock = { time: value.time, timezone: value.timezone };
    if (value.type === 'daily') return { type: 'daily', ...clock };
    if (
      Number.isSafeInteger(value.weekday) &&
      Number(value.weekday) >= 0 &&
      Number(value.weekday) <= 6
    ) {
      return { type: 'weekly', ...clock, weekday: Number(value.weekday) };
    }
  }
  throw new BadRequestException('Invalid schedule rule');
}

function variables(
  raw: unknown,
  overrides: Schedule['overrides'] = [],
): Variable[] {
  return EnvironmentVariable.array().parse(raw ?? []).map((row) => {
    const override = overrides.find((item) => item.key === row.key);
    return { ...row, secret: false, currentValue: override?.value ?? row.currentValue };
  });
}

@Injectable()
export class WorkbenchAutomationService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(WorkbenchAutomationService.name);
  private readonly startedAt = Date.now();
  private readonly workers = new WorkerPool(join(__dirname, 'automation.worker.js'));
  private readonly notifying = new Set<string>();
  hasActiveRun(id: string) {
    return this.activeRuns.has(id) || this.notifying.has(id) || !!this.webhooks?.isNotifying(id);
  }
  private readonly activeRuns = new Map<
    string,
    {
      id: string;
      ownerUid: string;
      planID: string;
      name: string;
      status: RunStatus;
      startedAt: number;
      completed: number;
      total: number;
      discarded?: boolean;
      stopRequested?: boolean;
    }
  >();
  runs(ownerUid: string) {
    return [...this.activeRuns.values()]
      .filter((run) => run.ownerUid === ownerUid)
      .map(({ ownerUid: _owner, ...run }) => run)
      .reverse();
  }

  async onApplicationBootstrap() {
    this.workers.warm();
    for (;;) {
      const rows = await this.prisma.workbenchConfig.findMany({
        where: { kind: reportKind, runSummary: null },
        select: { id: true, value: true },
        take: 10,
      });
      if (!rows.length) return;
      await this.prisma.$transaction(
        rows.map(({ id, value }) =>
          this.prisma.workbenchConfig.updateMany({
            where: { id, runSummary: null },
            data: {
              runSummary: encodeAutomationSummary({
                ...decode<Record<string, any>>(value),
                id,
              }),
            },
          }),
        ),
      );
    }
  }

  async enqueue(ownerUid: string, input: unknown) {
    object(input);
    const { planID, requestID, execution } = input;
    if (
      typeof planID !== 'string' ||
      !planID ||
      planID.length > 256 ||
      typeof requestID !== 'string' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestID)
    )
      throw new BadRequestException('Invalid automation run request');
    const id = `manual-${createHash('sha256')
      .update(JSON.stringify([ownerUid, requestID.toLowerCase()]))
      .digest('hex')}`;
    const jobID = `${id}:job`;
    const existing = await this.prisma.workbenchConfig.findFirst({
      where: {
        id: jobID,
        ownerUid,
        kind: { in: [queuedRunKind, acceptedRunKind] },
      },
      select: { value: true },
    });
    if (existing) {
      if (decode<ManualRun>(existing.value).planID !== planID)
        throw new ConflictException('Run request ID is already used');
      return this.runReceipt(ownerUid, id);
    }
    const snapshot = execution === undefined ? undefined : this.executionSnapshot(execution);
    const plan = snapshot ? undefined : await this.domain.get('automation', planID, ownerUid);
    if (plan && emptyAutomationPlan(plan))
      throw new BadRequestException('No test cases selected');
    const environmentId=input.environmentId;
    if (environmentId !== undefined && environmentId !== null && (typeof environmentId!=="string" || !environmentId))
      throw new BadRequestException("Invalid environment");
    const job: ManualRun = {
      environmentId: environmentId as string|null|undefined,
      id,
      planID,
      name: snapshot?.collection.name ?? plan!.name,
      input: snapshot,
      createdAt: new Date().toISOString(),
    };
    const report = this.queuedReport(job);
    const created = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.workbenchConfig.createMany({
        data: { id: jobID, ownerUid, kind: queuedRunKind, value: encode(job) },
        skipDuplicates: true,
      });
      if (!count) {
        const current = await tx.workbenchConfig.findUniqueOrThrow({
          where: { id: jobID },
          select: { value: true },
        });
        if (decode<ManualRun>(current.value).planID !== planID)
          throw new ConflictException('Run request ID is already used');
        return false;
      }
      await tx.workbenchConfig.create({
        data: {
          id,
          ownerUid,
          kind: reportKind,
          value: encode(report),
          runSummary: encodeAutomationSummary(report),
        },
      });
      return true;
    });
    if (!created) return this.runReceipt(ownerUid, id);
    workbenchEvents.publish(ownerUid, 'automation', id);
    if (!this.closing) setImmediate(() => void this.tick()).unref();
    return { id, status: 'queued' };
  }

  private executionSnapshot(input: unknown): NonNullable<ManualRun['input']> {
    object(input);
    const { collection, envs, environmentID, config, iterationData } = input;
    object(collection);
    object(envs);
    object(config);
    if (typeof collection.id !== 'string' ||
      typeof collection.name !== 'string' ||
      !Array.isArray(collection.requests) ||
      !Array.isArray(collection.folders) ||
      (environmentID !== null && typeof environmentID !== 'string')
    ) throw new BadRequestException('Invalid execution snapshot');

    const parseVariables = (value: unknown) => {
      const parsed = Environment.safeParse({ id: 'execution', name: 'Execution', variables: value });
      if (!parsed.success) throw new BadRequestException('Invalid execution variables');
      return parsed.data.variables;
    };

    let runConfig: AutomationConfig;
    try {
      const { webhook: _webhook, ...options } = config;
      runConfig = getAutomationConfig(options);
      if (runConfig.iterations > capacityLimit('automationMaxIterations') ||
        runConfig.delay > capacityLimit('automationMaxDelaySeconds') * 1000 ||
        (iterationData !== undefined && (!Array.isArray(iterationData) || iterationData.length !== runConfig.iterations)))
        throw new Error('Execution settings exceed capacity');
    } catch {
      throw new BadRequestException('Invalid execution options');
    }
    return {
      collection: collection as CollectionFolder,
      envs: { global: parseVariables(envs.global), selected: parseVariables(envs.selected) },
      environmentID,
      iterationData: Array.isArray(iterationData) ? iterationData.map(parseVariables) : undefined,
      config: runConfig,
    };
  }

  private queuedReport(job: ManualRun, status = 'queued') {
    return {
      id: job.id,
      planID: job.planID,
      name: job.name,
      createdAt: job.createdAt,
      kind: 'automation',
      trigger: 'manual',
      updatedAt: new Date().toISOString(),
      summary: { completed: 0, failed: 0, elapsedMs: 0 },
      automation: { status, passedTests: 0, failedTests: 0, totalTests: 0 },
      steps: [],
    };
  }

  private async runReceipt(ownerUid: string, id: string) {
    const report = await this.prisma.workbenchConfig.findFirst({
      where: { id, ownerUid, kind: reportKind },
      select: { runSummary: true },
    });
    if (report?.runSummary) {
      const { automation } = decode<Record<string, any>>(report.runSummary);
      return { id, status: this.reportStatus(id, automation?.status) };
    }
    const accepted = await this.prisma.workbenchConfig.findFirst({
      where: { id: `${id}:job`, ownerUid, kind: acceptedRunKind },
      select: { id: true },
    });
    if (accepted && !report) throw new GoneException('Automation report was deleted');
    throw new NotFoundException('Run not found');
  }

  private planIsActive(ownerUid: string, planID: string) {
    return [...this.activeRuns.values()].some(
      (run) =>
        run.ownerUid === ownerUid &&
        run.planID === planID &&
        ['preparing', 'running', 'pausing', 'paused'].includes(run.status),
    );
  }

  private async startQueuedRuns(ownerUid: string) {
    const rows = await this.prisma.workbenchConfig.findMany({
      where: { ownerUid, kind: queuedRunKind },
      orderBy: [{ createdOn: 'asc' }, { id: 'asc' }],
    });
    for (const row of rows) {
      if (this.closing) break;
      const job = decode<ManualRun>(row.value);
      if (this.planIsActive(ownerUid, job.planID)) continue;
      const report = this.queuedReport(job, 'preparing');
      const claimed = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.workbenchConfig.updateMany({
          where: { id: row.id, kind: queuedRunKind, revision: row.revision },
          data: {
            kind: acceptedRunKind,
            value: encode({ planID: job.planID }),
            revision: { increment: 1 },
          },
        });
        if (!count) return false;
        await tx.workbenchConfig.update({
          where: { id: job.id },
          data: {
            value: encode(report),
            runSummary: encodeAutomationSummary(report),
          },
        });
        return true;
      });
      if (claimed)
        void this.execute(
          ownerUid,
          {
            planID: job.planID,
            environmentID: null,
            rule: null,
            overrides: [],
            nextRunAt: null,
          },
          Date.now(),
          undefined,
          job,
        ).catch(() =>
          this.logger.warn('Could not record a manual automation run'),
        );
    }
  }
  private readonly runActions = new Map<
    string,
    (action: 'pause' | 'resume' | 'discard' | 'stop') => void
  >();

  private readonly runDiscards = new Map<string, () => Promise<void>>();

  async control(
    ownerUid: string,
    id: string,
    action: unknown,
    choice?: unknown,
  ) {
    const run = this.activeRuns.get(id);
    if (action === 'stop') {
      if (run) {
        if (run.ownerUid !== ownerUid) throw new NotFoundException('Run not found');
        run.stopRequested = true;
        this.runActions.get(id)?.('stop');
        return { id, status: 'stopping' };
      }
      const stopped = await this.prisma.$transaction(async (tx) => {
        const job = await tx.workbenchConfig.findFirst({
          where: { id: `${id}:job`, ownerUid, kind: queuedRunKind },
          select: { id: true, value: true, revision: true },
        });
        if (!job) return false;
        const queued = decode<ManualRun>(job.value);
        const { count } = await tx.workbenchConfig.updateMany({
          where: { id: job.id, kind: queuedRunKind, revision: job.revision },
          data: {
            kind: acceptedRunKind,
            value: encode({ planID: queued.planID }),
            revision: { increment: 1 },
          },
        });
        if (!count) return false;
        const report = this.queuedReport(queued, 'stopped');
        await tx.workbenchConfig.update({
          where: { id },
          data: { value: encode(report), runSummary: encodeAutomationSummary(report) },
        });
        return true;
      });
      if (stopped) {
        workbenchEvents.publish(ownerUid, 'automation', id);
        return { id, status: 'stopped' };
      }
      const current = this.activeRuns.get(id);
      if (current?.ownerUid === ownerUid) return this.control(ownerUid, id, 'stop');
      return this.runReceipt(ownerUid, id);
    }
    if (!run && action === 'resume') {
      const row = await this.prisma.workbenchConfig.findFirst({
        where: { id, ownerUid, kind: reportKind },
      });
      if (!row) throw new NotFoundException('Run not found');
      const report = await this.readDetail(ownerUid, id, row.value);
      if (!report.recovery)
        throw new BadRequestException('This report has no recovery snapshot');
      if (
        !['interrupted', 'paused', 'error', 'runner_error', 'timeout'].includes(
          this.reportStatus(id, report.automation?.status),
        )
      )
        throw new BadRequestException('Run cannot be resumed');
      if (report.recovery.inFlight && choice !== 'retry' && choice !== 'skip')
        throw new BadRequestException(
          'Choose retry or skip for the unknown request',
        );
      if (report.recovery.inFlight && choice === 'skip') {
        const entry = report.recovery.inFlight;
        report.recovery.results.push({
          path: entry.name,
          requestName: entry.name,
          iteration: entry.iteration,
          result: false,
          tests: [],
          errors: [
            {
              code: 'REQUEST_ERROR',
              data: 'Skipped after interruption; original outcome is unknown',
            },
          ],
          duration: { request: 0, test: 0, preRequest: 0 },
        });
      }
      report.events = [
        ...(report.events ?? []),
        {
          at: new Date().toISOString(),
          action: choice ?? 'resume',
          details: report.errorDetails,
        },
      ];
      report.recovery.inFlight = undefined;
      void this.execute(
        ownerUid,
        {
          planID: report.planID ?? '',
          environmentID: report.environmentID ?? null,
          rule: null,
          overrides: [],
          nextRunAt: null,
        },
        Date.now(),
        report,
      ).catch(() => this.logger.warn('Could not resume automation run'));
      return { id, status: 'running' };
    }
    if (!run || run.ownerUid !== ownerUid)
      throw new NotFoundException('Run not found');
    if (action !== 'pause' && action !== 'resume')
      throw new BadRequestException('Invalid run action');
    const send = this.runActions.get(id);
    if (run.discarded) throw new BadRequestException('Run is no longer active');
    if (!send || !['running', 'pausing', 'paused'].includes(run.status))
      throw new BadRequestException('Run is no longer active');
    send(action);
    return { id, status: run.status };
  }
  private scanning = false;
  private closing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly domain: McpDomainService,
    private readonly collections: UserCollectionService,
    private readonly webhooks?: AutomationWebhookService,
    private readonly requestCases?: WorkbenchRequestCasesService,
  ) {}

  private async planConfig(
    tx: Prisma.TransactionClient,
    ownerUid: string,
    raw: unknown,
    expectedRevisions?: unknown,
    resolve?: Awaited<ReturnType<typeof automationSelection>>,
    unchangedScope?: AutomationConfig['followSelection'],
  ): Promise<AutomationConfig> {
    const config = getAutomationConfig(raw as Partial<AutomationConfig>);
    if (!config.selectedRequestIDs) return config;
    const requestIDs = [...new Set(config.selectedRequestIDs)];
    const selected = new Set(config.selectedCaseIDs ?? []);
    if (!requestIDs.length || (!selected.size && (config.casesOnly !== false || !config.selectedCaseIDs)))
      throw new BadRequestException('No test cases selected');
    const requests = await tx.userRequest.count({
      where: { userUid: ownerUid, type: 'REST', id: { in: requestIDs } },
    });
    if (requests !== requestIDs.length)
      throw new BadRequestException('Selected request is missing');
    const snapshotRows = await this.requestCases!.batchSnapshot(
      ownerUid,
      requestIDs,
      tx,
    );
    const current = snapshotRows.cases;
    const currentIDs = new Set(
      Object.values(current)
        .flat()
        .map((entry) => entry.id),
    );
    if ([...selected].some((id) => !currentIDs.has(id)))
      throw new BadRequestException('Selected case no longer exists');
    const expected =
      expectedRevisions &&
      typeof expectedRevisions === 'object' &&
      !Array.isArray(expectedRevisions)
        ? (expectedRevisions as Record<string, unknown>)
        : {};
    for (const requestID of requestIDs) {
      // 混合模式下只允许真实无用例接口直接执行，不能因过期选择绕过原有断言。
      const entries = current[requestID] ?? [];
      if (config.casesOnly === false && entries.length && !entries.some(entry => selected.has(entry.id)))
        throw new BadRequestException('Request cases changed; reopen and try again');
      if (
        expectedRevisions &&
        expected[requestID] !== (snapshotRows.revisions[requestID] ?? 0)
      )
        throw new BadRequestException(
          'Request cases changed; reopen and try again',
        );
    }
    const followSelection = unchangedScope ??
      (resolve ?? await automationSelection(tx, ownerUid))(config, true).followSelection;
    return {
      ...config,
      followSelection,
      requestCases: undefined,
      selectedRequestIDs: requestIDs,
    };
  }

  // 只增删一个用例的引用，保留计划内其他选择、运行配置和独立存储的调度。
  async changeCaseMembership(ownerUid: string, input: unknown) {
    object(input);
    const { requestID, caseID, changes } = input;
    if (typeof requestID !== 'string' || !requestID ||
        typeof caseID !== 'string' || !caseID ||
        !Array.isArray(changes) || !changes.length)
      throw new BadRequestException('Invalid case selection');
    const selected = new Map<string, boolean>();
    for (const change of changes) {
      object(change);
      if (typeof change.id !== 'string' || !change.id ||
          typeof change.include !== 'boolean' || selected.has(change.id))
        throw new BadRequestException('Invalid plan selection');
      selected.set(change.id, change.include);
    }

    await this.prisma.$transaction(async (tx) => {
      await lockSelections(tx, ownerUid);
      const rows = await tx.workbenchConfig.findMany({
        where: { ownerUid, kind: 'automation', id: { in: [...selected.keys()] } },
      });
      if (rows.length !== selected.size)
        throw new NotFoundException('Configuration not found');
      const snapshot = await this.requestCases!.batchSnapshot(ownerUid, [requestID], tx);
      const entries = snapshot.cases[requestID] ?? [];
      if (!entries.some(entry => entry.id === caseID))
        throw new BadRequestException('Selected case no longer exists');
      const resolve = await automationSelection(tx, ownerUid);
      for (const row of rows) {
        const plan = decode<{ config?: Partial<AutomationConfig> }>(row.value);
        if (!plan.config?.selectedCaseIDs || !plan.config.selectedRequestIDs)
          throw new BadRequestException('请在原计划中调整按目录执行的范围');
        plan.config = resolve(plan.config);
        const cases = new Set(plan.config.selectedCaseIDs);
        if (cases.has(caseID) === selected.get(row.id)) continue;
        const requests = new Set(plan.config.selectedRequestIDs);
        if (selected.get(row.id)) {
          cases.add(caseID);
          requests.add(requestID);
        } else {
          cases.delete(caseID);
          if (!entries.some(entry => cases.has(entry.id))) requests.delete(requestID);
        }
        if (!requests.size || (!cases.size && plan.config.casesOnly !== false))
          throw new BadRequestException('计划中至少保留一个接口或用例');
        const config = { ...plan.config, selectedCaseIDs: [...cases], selectedRequestIDs: [...requests] };
        const checked = await this.planConfig(tx, ownerUid, config, undefined, resolve);
        config.followSelection = checked.followSelection;
        const result = await tx.workbenchConfig.updateMany({
          where: { ownerUid, kind: 'automation', id: row.id, revision: row.revision },
          data: { value: encode({ ...plan, config }), revision: { increment: 1 } },
        });
        if (!result.count) throw new ConflictException('Plan changed while saving');
      }
    });
    workbenchEvents.publish(ownerUid, 'plans');
    return { ok: true };
  }

  async schedules(ownerUid: string) {
    const rows = await this.prisma.workbenchConfig.findMany({
      where: { ownerUid, kind: scheduleKind },
    });
    return rows.map(({ value }) => {
      const { planID, environmentID, rule, draftRule, nextRunAt } =
        decode<Schedule>(value);
      return { planID, environmentID, rule, draftRule, nextRunAt };
    });
  }

  async saveDraftRule(ownerUid: string, planID: string, input: unknown, expectedRevision: number) {
    const draftRule = parseRule(input);
    await this.prisma.$transaction(async (tx) => {
      const plan = await tx.workbenchConfig.updateMany({
        where: { id: planID, ownerUid, kind: 'automation' },
        data: { revision: { increment: 0 } },
      });
      if (!plan.count) throw new NotFoundException('Configuration not found');

      const id = `${planID}:schedule`;
      const where = { id, ownerUid, kind: scheduleKind };
      const current = await tx.workbenchConfig.findFirst({ where });
      if ((current?.revision ?? 0) !== expectedRevision)
        throw new ConflictException('Schedule changed after preview');
      const schedule = current ? decode<Schedule>(current.value) : {
        planID, environmentID: null, rule: null, nextRunAt: null, overrides: [],
      };
      const value = encode({ ...schedule, draftRule });
      if (current) {
        const result = await tx.workbenchConfig.updateMany({
          where: { ...where, revision: expectedRevision },
          data: { value, revision: { increment: 1 } },
        });
        if (!result.count) throw new ConflictException('Schedule changed after preview');
      } else {
        await tx.workbenchConfig.create({ data: { ...where, value, revision: 1 } });
      }
    });
    workbenchEvents.publish(ownerUid, 'plans', planID);
    return { id: planID };
  }

  // Hydrate only the requested suffix during polling. Recovery needs the
  // immutable input and every result, including the prefix from a resumed run.
  private async readDetail(
    ownerUid: string,
    id: string,
    value: string,
    after = 0,
    retry = true,
  ): Promise<Record<string, any>> {
    const report = decode<Record<string, any>>(value);
    const { checkpointBase, ...header } = report;
    if (checkpointBase === undefined) return report;
    const completed = header.summary.completed;
    const from = after > completed ? 0 : Math.max(0, after);
    const includeBase = from === 0 || from < checkpointBase;
    const rows = await this.prisma.workbenchAutomationCheckpoint.findMany({
      where: {
        reportId: id,
        report: { ownerUid, kind: reportKind },
        position: { gte: includeBase ? 0 : from + 1, lte: completed },
      },
      orderBy: { position: 'asc' },
      select: { position: true, value: true },
    });
    const prefix =
      includeBase && rows[0]?.position === 0
        ? decode<Record<string, any>>(rows.shift()!.value)
        : undefined;
    const offset = Math.max(checkpointBase, from);
    if (
      (includeBase && !prefix) ||
      rows.length !== completed - offset ||
      rows.some((row, i) => row.position !== offset + i + 1)
    ) {
      // Finalization may have compacted the run between the two reads.
      const current = await this.prisma.workbenchConfig.findFirst({
        where: { id, ownerUid, kind: reportKind },
        select: { value: true },
      });
      if (!current) throw new NotFoundException('Run not found');
      if (!retry || current.value === value)
        throw new Error('Incomplete automation checkpoints');
      return this.readDetail(ownerUid, id, current.value, after, false);
    }
    const updates = rows.map((row) => decode<Record<string, any>>(row.value));
    return {
      ...header,
      steps: [
        ...(prefix?.steps.slice(from) ?? []),
        ...updates.map((item) => item.step),
      ],
      ...(from > 0 && { stepOffset: from }),
      recovery: {
        ...header.recovery,
        input: prefix?.input,
        results: [
          ...(prefix?.results ?? []),
          ...updates.map((item) => item.result),
        ],
      },
    };
  }

  async mcpReports(
    ownerUid: string,
    offset: number,
    limit: number,
    id?: string,
  ) {
    const [rows, deliveries] = await Promise.all([
      this.prisma.workbenchConfig.findMany({
        where: { ownerUid, kind: reportKind, id },
        orderBy: [{ createdOn: 'desc' }, { id: 'desc' }],
        select: { id: true, value: true },
        skip: offset,
        take: limit + 1,
      }),
      this.webhooks?.deliveries(ownerUid),
    ]);
    return {
      items: await Promise.all(
        rows.slice(0, limit).map(async ({ id, value }) => {
          const report = await this.readDetail(ownerUid, id, value);
          return {
            ...this.visibleReport(id, report),
            notification: deliveries?.get(id) ?? report.notification,
          };
        }),
      ),
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }

  async reports(ownerUid: string) {
    const [rows, deliveries] = await Promise.all([
      this.prisma.workbenchConfig.findMany({
        where: { ownerUid, kind: reportKind },
        orderBy: { createdOn: 'desc' },
        select: { id: true, runSummary: true },
      }),
      this.webhooks?.deliveries(ownerUid),
    ]);
    return rows.map(({ id, runSummary }) => ({
      ...this.visibleReport(id, decode<Record<string, any>>(runSummary!)),
      notification: deliveries?.get(id),
    }));
  }

  async report(
    ownerUid: string,
    id: string,
    summaryOnly: boolean,
    after?: number,
  ) {
    const row = await this.prisma.workbenchConfig.findFirst({
      where: { id, ownerUid, kind: reportKind },
      select: { runSummary: summaryOnly, value: !summaryOnly },
    });
    if (!row) throw new NotFoundException('Run not found');
    const data = summaryOnly
      ? decode<Record<string, any>>(row.runSummary!)
      : await this.readDetail(ownerUid, id, row.value!, after);
    const report = this.visibleReport(id, data);
    const deliveries = await this.webhooks?.deliveries(ownerUid);
    if (!summaryOnly && after !== undefined && Array.isArray(data.steps)) {
      const stepOffset =
        data.stepOffset ?? (after <= data.steps.length ? after : 0);
      return {
        ...report,
        steps: data.stepOffset ? data.steps : data.steps.slice(stepOffset),
        stepOffset,
        notification: deliveries?.get(id),
      };
    }
    return { ...report, notification: deliveries?.get(id) };
  }

  private reportStatus(id: string, status: string) {
    return !this.activeRuns.has(id) &&
      ['preparing', 'running', 'pausing', 'paused'].includes(status)
      ? 'interrupted'
      : status;
  }

  private visibleReport(id: string, report: Record<string, any>) {
    const { recovery, ...visible } = report;
    const status = this.reportStatus(id, report.automation?.status);
    return {
      ...visible,
      id,
      backendStored: true,
      automation: { ...report.automation, status },
      canResume: !!recovery || visible.canResume === true,
      uncertainRequest: [
        'interrupted',
        'error',
        'runner_error',
        'timeout',
      ].includes(status)
        ? (recovery?.inFlight ?? visible.uncertainRequest)
        : undefined,
    };
  }

  async deleteReport(ownerUid: string, id: string) {
    if (id.startsWith('manual-')) {
      const job = await this.prisma.workbenchConfig.findFirst({
        where: { id: `${id}:job`, ownerUid, kind: queuedRunKind },
        select: { id: true },
      });
      if (job) throw new BadRequestException('Cannot delete a queued run');
    }
    const run = this.activeRuns.get(id);
    if (
      run?.ownerUid === ownerUid &&
      ['preparing', 'running', 'pausing'].includes(run.status)
    )
      throw new BadRequestException('Cannot delete an active report');
    if (run?.ownerUid === ownerUid && run.status === 'paused')
      await this.runDiscards.get(id)?.();
    await this.prisma.workbenchConfig.deleteMany({
      where: { id, ownerUid, kind: reportKind },
    });
    workbenchEvents.publish(ownerUid, 'automation');
    return { id, deleted: true };
  }

  async save(ownerUid: string, input: unknown, planID?: string) {
    object(input);
    if (
      input.refreshCases !== undefined &&
      typeof input.refreshCases !== 'boolean'
    )
      throw new BadRequestException('Invalid case refresh option');
    // 计划名称独立于执行目标，兼容未提交名称的旧客户端。
    if (input.name !== undefined)
      validateData('automation', { name: input.name }, true);
    const name = typeof input.name === 'string' ? input.name.trim() : undefined;
    if (input.config !== undefined)
      validateData('automation', { config: input.config }, true);
    const rule = parseRule(input.rule);
    const draftRule =
      input.draftRule === undefined ? undefined : parseRule(input.draftRule);
    const environmentID = input.environmentID;
    if (
      environmentID !== null &&
      (typeof environmentID !== 'string' || !environmentID)
    ) {
      throw new BadRequestException('Invalid environment');
    }

    const env = environmentID
      ? await this.prisma.userEnvironment.findFirst({
          where: { id: environmentID, userUid: ownerUid, isGlobal: false },
        })
      : null;
    if (environmentID && !env)
      throw new NotFoundException('Environment not found');

    const overrides: Schedule['overrides'] = [];
    if (rule && input.overrides !== undefined) {
      if (!Array.isArray(input.overrides))
        throw new BadRequestException('Invalid environment values');
      const allowed = new Set(
        variables(env?.variables).map(({ key }) => key),
      );
      for (const item of input.overrides) {
        object(item);
        if (
          typeof item.key !== 'string' ||
          typeof item.value !== 'string'
        )
          throw new BadRequestException('Invalid environment value');
        if (allowed.has(item.key)) {
          overrides.push({
            key: item.key,
            value: item.value,
          });
        }
      }
    }

    const requestID = input.requestID;
    const collectionID = input.collectionID;
    const hasTarget = requestID !== undefined || collectionID !== undefined;
    let target:
      { id: string; title: string; collectionID?: string } | undefined;
    if (!planID || hasTarget) {
      if ((requestID === undefined) === (collectionID === undefined))
        throw new BadRequestException('A group or request is required');
      if (
        requestID !== undefined &&
        (typeof requestID !== 'string' || !requestID)
      )
        throw new BadRequestException('Invalid request');
      if (
        collectionID !== undefined &&
        (typeof collectionID !== 'string' || !collectionID)
      )
        throw new BadRequestException('Invalid collection');
      target =
        requestID !== undefined
          ? await this.domain.get('request', requestID as string, ownerUid)
          : await this.domain.get(
              'collection',
              collectionID as string,
              ownerUid,
            );
    }
    const nextRunAt = rule ? nextRun(rule, Date.now()) : null;
    const targetFields = target
      ? {
          collectionID:
            requestID !== undefined ? target.collectionID : target.id,
          requestID,
        }
      : {};
    if (!planID) {
      const id = randomUUID();
      await this.prisma.$transaction(async (tx) => {
        await lockSelections(tx, ownerUid);
        await tx.workbenchConfig.create({
          data: {
            id,
            ownerUid,
            kind: 'automation',
            value: encode({
              name: name ?? target.title,
              ...targetFields,
              environmentID,
              config: await this.planConfig(
                tx,
                ownerUid,
                input.config,
                input.caseRevisions,
              ),
            }),
          },
        });
        await tx.workbenchConfig.create({
          data: {
            id: `${id}:schedule`,
            ownerUid,
            kind: scheduleKind,
            value: encode({
              planID: id,
              environmentID,
              rule,
              draftRule: rule ?? draftRule ?? null,
              overrides,
              nextRunAt,
            }),
          },
        });
      });
      workbenchEvents.publish(ownerUid, 'automation');
      workbenchEvents.publish(ownerUid, 'plans');
      return { planID: id, environmentID, rule, nextRunAt };
    }

    await this.prisma.$transaction(async (tx) => {
      await lockSelections(tx, ownerUid);
      // 先锁计划行再写定时配置，和删除操作保持相同顺序。
      const { count } = await tx.workbenchConfig.updateMany({
        where: { id: planID, ownerUid, kind: 'automation' },
        data: { revision: { increment: 0 } },
      });
      if (!count) throw new NotFoundException('Configuration not found');
      const plan = await tx.workbenchConfig.findFirst({
        where: { id: planID, ownerUid, kind: 'automation' },
      });
      const before = decode<{ config?: Partial<AutomationConfig> }>(plan.value);
      if (emptyAutomationPlan(before) && (!hasTarget || !input.config))
        throw new BadRequestException('No test cases selected');
      await tx.workbenchConfig.updateMany({
        where: { id: planID, ownerUid, kind: 'automation' },
        data: {
          value: encode({
            ...before,
            ...(name !== undefined ? { name } : {}),
            ...targetFields,
            environmentID,
            ...(input.config !== undefined
              ? {
                  config: await this.planConfig(
                    tx,
                    ownerUid,
                    {
                      ...Object(before.config),
                      ...Object(input.config),
                    },
                    input.caseRevisions,
                    undefined,
                    'selectedCaseIDs' in Object(input.config) || 'selectedRequestIDs' in Object(input.config)
                      ? undefined : before.config?.followSelection,
                  ),
                }
              : {}),
          }),
          revision: { increment: 1 },
        },
      });
      const id = `${planID}:schedule`;
      const where = { id, ownerUid, kind: scheduleKind };
      const current = await tx.workbenchConfig.findFirst({ where });
      const previous = current ? decode<Schedule>(current.value) : undefined;
      const value = encode({
        planID,
        environmentID,
        rule,
        draftRule:
          rule ?? draftRule ?? previous?.draftRule ?? previous?.rule ?? null,
        overrides,
        nextRunAt,
        leaseUntil: previous?.leaseUntil,
      });
      if (current) {
        const { count: updated } = await tx.workbenchConfig.updateMany({
          where: { ...where, revision: current.revision },
          data: { value, revision: { increment: 1 } },
        });
        if (!updated)
          throw new BadRequestException(
            'Schedule changed; reopen and try again',
          );
      } else {
        await tx.workbenchConfig.create({ data: { ...where, value } });
      }
    });
    workbenchEvents.publish(ownerUid, 'automation');
    workbenchEvents.publish(ownerUid, 'plans');
    return { planID, environmentID, rule, nextRunAt };
  }

  @Interval(5000)
  async tick() {
    if (this.scanning || this.closing) return;
    this.scanning = true;
    try {
      const ownerUid = LOCAL_WORKSPACE_UID;
      const rows = await this.prisma.workbenchConfig.findMany({
        where: { ownerUid, kind: scheduleKind },
      });
      for (const row of rows) {
        const schedule = decode<Schedule>(row.value);
        const now = Date.now();
        if (!schedule.rule || !schedule.nextRunAt || schedule.nextRunAt > now)
          continue;
        const due = schedule.nextRunAt;
        // 先原子领取这一轮，再发请求。服务停机期间错过的轮次和重叠轮次不补跑。
        const shouldRun =
          due >= this.startedAt &&
          now - due < 30_000 &&
          !(schedule.leaseUntil > now) &&
          !this.planIsActive(ownerUid, schedule.planID);
        schedule.nextRunAt = nextRun(schedule.rule, now, due);
        if (shouldRun) schedule.leaseUntil = now + timeoutMs + 30_000;
        const { count } = await this.prisma.workbenchConfig.updateMany({
          where: { id: row.id, revision: row.revision },
          data: { value: encode(schedule), revision: { increment: 1 } },
        });
        if (count) {
          workbenchEvents.publish(ownerUid, 'automation');
          workbenchEvents.publish(ownerUid, 'plans');
        }
        if (count && shouldRun) {
          void this.execute(ownerUid, schedule, due).catch(() =>
            this.logger.warn('Could not record an automation run'),
          );
        }
      }
      await this.startQueuedRuns(ownerUid);
    } catch {
      this.logger.warn('Could not scan scheduled automation');
    } finally {
      this.scanning = false;
    }
  }

  private async execute(
    ownerUid: string,
    schedule: Schedule,
    due: number,
    resumed?: Record<string, any>,
    manual?: ManualRun,
  ) {
    const started = Date.now();
    const previousElapsed = resumed?.summary?.elapsedMs ?? 0;
    const id = manual?.id ?? resumed?.id ?? randomUUID();
    const trigger =
      manual || resumed?.trigger === 'manual' ? 'manual' : 'schedule';
    if (this.activeRuns.has(id)) return;
    let name = manual?.name ?? resumed?.name ?? 'Automation';
    let environmentName = resumed?.environmentName;
    let webhook = resumed?.recovery?.input?.config
      ?.webhook as AutomationConfig['webhook'];
    const run = {
      id,
      ownerUid,
      planID: schedule.planID,
      name,
      status: (manual ? 'preparing' : 'running') as RunStatus,
      startedAt: started,
      completed: resumed?.summary?.completed ?? 0,
      total: resumed?.automation?.totalRequests ?? 0,
      discarded: false,
      stopRequested: false,
    };
    this.activeRuns.set(id, run);
    workbenchEvents.publish(ownerUid, 'automation', id);
    let result: Record<string, any> = resumed
      ? {
          ...resumed,
          errorDetails: [],
          automation: { ...resumed.automation, status: 'running' },
        }
      : {
          summary: { completed: 0, failed: 0, elapsedMs: 0 },
          automation: {
            status: run.status,
            passedTests: 0,
            failedTests: 0,
            totalTests: 0,
          },
          steps: [],
        };
    // Insert before execution, then update this same durable report at every checkpoint.
    let pendingSave = Promise.resolve();
    let checkpointBase: number | undefined;
    const record = (action?: 'start' | 'complete' | 'compact') => {
      const report = {
        id,
        kind: 'automation',
        name,
        trigger,
        planID: schedule.planID,
        createdAt:
          manual?.createdAt ??
          resumed?.createdAt ??
          new Date(started).toISOString(),
        ...(trigger === 'schedule'
          ? { scheduledAt: new Date(due).toISOString() }
          : {}),
        ...result,
        updatedAt: new Date().toISOString(),
        automation: {
          ...result.automation,
          totalRequests: run.total,
          status: ['pausing', 'paused'].includes(run.status)
            ? run.status
            : result.automation?.status,
        },
      };
      const runSummary = encodeAutomationSummary(report);
      const { recovery, steps } = result;
      const incremental = checkpointBase !== undefined && action !== 'compact';
      // Prisma nested writes commit the encrypted delta and summary together.
      const checkpoints =
        action === 'start'
          ? {
              deleteMany: {},
              create: {
                position: 0,
                value: encode({
                  input: recovery.input,
                  results: recovery.results,
                  steps,
                }),
              },
            }
          : action === 'complete'
            ? {
                create: {
                  position: run.completed,
                  value: encode({
                    result: recovery.results.at(-1),
                    step: steps.at(-1),
                  }),
                },
              }
            : action === 'compact' && checkpointBase !== undefined
              ? { deleteMany: {} }
              : undefined;
      const value = encode(
        incremental
          ? {
              ...report,
              checkpointBase,
              steps: undefined,
              recovery: { ...recovery, input: undefined, results: undefined },
            }
          : report,
      );
      pendingSave = pendingSave
        .catch(() => {})
        .then(async () => {
          if (run.discarded) return;
          if (checkpointBase !== undefined) {
            await this.prisma.workbenchConfig.update({
              where: { id, ownerUid, kind: reportKind },
              data: { value, runSummary, checkpoints },
            });
          } else {
            await this.prisma.workbenchConfig.upsert({
              where: { id },
              create: { id, ownerUid, kind: reportKind, value, runSummary },
              update: { value, runSummary },
            });
          }
          workbenchEvents.publish(ownerUid, 'automation', id);
        });
      return pendingSave;
    };
    this.runDiscards.set(id, async () => {
      run.discarded = true;
      this.runActions.get(id)?.('discard');
      await pendingSave.catch(() => {});
    });
    const progressCallback = (progress: AutomationProgress) => {
      const change = progress.checkpoint;
      if (change?.kind === 'start') checkpointBase = progress.completed;
      if (change?.kind === 'before') {
        result.recovery.inFlight = change.inFlight;
        return record();
      }
      if (change?.kind === 'complete') {
        const { recovery, steps } = result;
        if (
          progress.completed !== recovery.results.length + 1 ||
          progress.report?.steps.length !== 1
        )
          throw new Error('Invalid automation checkpoint sequence');
        recovery.results.push(change.result);
        recovery.envs = change.envs;
        recovery.scopedEnvs = change.scopedEnvs;
        recovery.inFlight = undefined;
        steps.push(progress.report.steps[0]);
        progress = { ...progress, report: { ...progress.report, steps } };
      }
      run.completed = progress.completed;
      run.total = progress.total;
      if (progress.report)
        result = {
          ...result,
          ...progress.report,
          summary: {
            ...progress.report.summary,
            elapsedMs: previousElapsed + progress.report.summary.elapsedMs,
          },
        };
      if (progress.recovery) result.recovery = progress.recovery;
      return record(change?.kind);
    };
    const statusCallback = async (status: 'running' | 'pausing' | 'paused') => {
      run.status = status;
      await record();
    };
    try {
      await record();
      if (resumed) {
        result = {
          ...result,
          ...(await this.run(
            { ...resumed.recovery.input, recovery: resumed.recovery },
            progressCallback,
            id,
            statusCallback,
          )),
        };
        result.summary.elapsedMs += previousElapsed;
        result.recovery = undefined;
      } else if (manual?.input) {
        schedule.environmentID = manual.input.environmentID;
        const caseEnvironments: Record<string, Variable[]> = {};
        const requestedEnvironments = new Set(
          Object.values(manual.input.config.requestCases ?? {}).flat()
            .map((entry) => entry.environmentID).filter((id): id is string => !!id),
        );
        if (schedule.environmentID) requestedEnvironments.add(schedule.environmentID);
        const environments = await this.prisma.userEnvironment.findMany({
          where: { id: { in: [...requestedEnvironments] }, userUid: ownerUid, isGlobal: false },
        });
        if (environments.length !== requestedEnvironments.size) throw new Error('case_environment_missing');
        for (const environment of environments) {
          caseEnvironments[environment.id] = environment.id === schedule.environmentID
            ? manual.input.envs.selected
            : variables(environment.variables);
          if (environment.id === schedule.environmentID) environmentName = environment.name;
        }
        run.status = 'running';
        result = await this.run({ ...manual.input, caseEnvironments, resolveSecretsFromProcess: false }, progressCallback, id, statusCallback);
        result.recovery = undefined;
      } else {
        const plan = await this.domain.get(
          'automation',
          schedule.planID,
          ownerUid,
        );
        if (manual) {
          const saved = await this.prisma.workbenchConfig.findFirst({
            where: {
              id: `${schedule.planID}:schedule`,
              ownerUid,
              kind: scheduleKind,
            },
            select: { value: true },
          });
          const settings = saved ? decode<Schedule>(saved.value) : undefined;
          schedule = {
            ...schedule,
            environmentID: manual.environmentId !== undefined ? manual.environmentId : settings
              ? settings.environmentID
              : (plan.environmentID ?? null),
            overrides: settings?.overrides ?? [],
          };
        }
        name = plan.name;
        webhook = plan.config?.webhook;
        run.name = name;
        let tree: CollectionFolder;
        if (plan.config?.selectedRequestIDs) {
          const selectedIDs = new Set<string>(plan.config.selectedRequestIDs);
          if (!selectedIDs.size) throw new Error('No test cases selected');
          const exported = await this.collections.exportUserCollectionsToJSON(
            ownerUid,
            null,
            ReqType.REST,
          );
          if (E.isLeft(exported)) throw new Error('collection_missing');
          const found = new Set<string>();
          const prune = (node: CollectionFolder): CollectionFolder => ({
            ...node,
            folders: node.folders
              .map(prune)
              .filter(
                (folder) => folder.folders.length || folder.requests.length,
              ),
            requests: node.requests.filter((request) => {
              if (!selectedIDs.has(request.id)) return false;
              found.add(request.id);
              return true;
            }),
          });
          const folders = (
            JSON.parse(exported.right.exportedCollection) as CollectionFolder[]
          )
            .map(prune)
            .filter(
              (folder) => folder.folders.length || folder.requests.length,
            );
          if (found.size !== selectedIDs.size)
            throw new Error('request_missing');
          tree = {
            id: 'automation-selection',
            name: plan.name,
            data: null,
            folders,
            requests: [],
          };
        } else if (plan.requestID) {
          const request = await this.prisma.userRequest.findFirst({
            where: { id: plan.requestID, userUid: ownerUid },
            include: { userCollection: true },
          });
          if (!request || request.userCollection.userUid !== ownerUid)
            throw new Error('request_missing');
          // 请求移动时沿用其实际所属目录的配置，其他请求不进入后台运行器。
          const folder = request.userCollection;
          tree = {
            id: folder.id,
            name: folder.title,
            data: transformCollectionData(folder.data),
            folders: [],
            requests: [
              {
                ...(request.request as Record<string, unknown>),
                id: request.id,
                name: request.title,
              },
            ],
          };
        } else {
          const collection =
            await this.collections.exportUserCollectionToJSONObject(
              ownerUid,
              plan.collectionID,
            );
          if (E.isLeft(collection)) throw new Error('collection_missing');
          tree = collection.right;
        }
        let childID = tree.id;
        const visited = new Set<string>();
        // 选择子目录时，祖先只提供继承配置；祖先的接口不会进入执行范围。
        while (!visited.has(childID)) {
          visited.add(childID);
          const child = await this.prisma.userCollection.findFirst({
            where: { id: childID, userUid: ownerUid },
            include: { parent: true },
          });
          const parent = child?.parent;
          if (!parent || parent.userUid !== ownerUid || visited.has(parent.id))
            break;
          tree = {
            id: parent.id,
            name: parent.title,
            data: transformCollectionData(parent.data),
            folders: [tree],
            requests: [],
          };
          childID = parent.id;
        }
        const [selected, global] = await Promise.all([
          schedule.environmentID
            ? this.prisma.userEnvironment.findFirst({
                where: {
                  id: schedule.environmentID,
                  userUid: ownerUid,
                  isGlobal: false,
                },
              })
            : null,
          this.prisma.userEnvironment.findFirst({
            where: { userUid: ownerUid, isGlobal: true },
          }),
        ]);
        if (schedule.environmentID && !selected)
          throw new Error('environment_missing');
        let runConfig = plan.config ?? {};
        if (
          runConfig.selectedRequestIDs?.length &&
          runConfig.selectedCaseIDs
        ) {
          const current = (
            await this.requestCases!.batchSnapshot(
              ownerUid,
              runConfig.selectedRequestIDs,
            )
          ).cases;
          const selected = new Set<string>(runConfig.selectedCaseIDs);
          const found = new Set<string>();
          const requestCases: NonNullable<AutomationConfig['requestCases']> =
            {};
          for (const requestID of runConfig.selectedRequestIDs) {
            requestCases[requestID] = (current[requestID] ?? []).filter(
              (entry) => {
                if (!selected.has(entry.id)) return false;
                found.add(entry.id);
                return true;
              },
            );
            if (runConfig.casesOnly === false && current[requestID]?.length && !requestCases[requestID].length)
              throw new Error('selected_case_missing');
          }
          if (found.size !== selected.size)
            throw new Error('selected_case_missing');
          runConfig = { ...runConfig, requestCases };
        }
        const caseEnvironments: Record<
          string,
          ReturnType<typeof variables>
        > = {};
        const caseEnvironmentIDs = new Set<string>();
        for (const entries of Object.values(runConfig.requestCases ?? {}) as {
          id: string;
          environmentID?: string | null;
        }[][])
          for (const entry of entries)
            if (
              entry.environmentID &&
              (!runConfig.selectedCaseIDs ||
                runConfig.selectedCaseIDs.includes(entry.id))
            )
              caseEnvironmentIDs.add(entry.environmentID);
        for (const environmentID of caseEnvironmentIDs) {
          const environment = await this.prisma.userEnvironment.findFirst({
            where: { id: environmentID, userUid: ownerUid, isGlobal: false },
          });
          if (!environment) throw new Error('case_environment_missing');
          caseEnvironments[environmentID] = variables(
            environment.variables,
            environmentID === schedule.environmentID
              ? schedule.overrides
              : undefined,
          );
        }
        if (manual) {
          run.status = 'running';
          result.automation.status = 'running';
          await record();
        }
        result = await this.run(
          {
            caseEnvironments,
            collection: tree,
            envs: {
              selected: variables(selected?.variables, schedule.overrides),
              global: variables(global && GlobalEnvironment.parse(global.variables).variables),
            },
            config: runConfig,
          },
          progressCallback,
          id,
          statusCallback,
        );
        environmentName = selected?.name;
        result.recovery = undefined;
      }
    } catch (error) {
      if (trigger === 'schedule' && error instanceof NotFoundException) {
        // MCP 删除计划后，清理其独立定时配置，避免留下反复触发的任务。
        await this.prisma.workbenchConfig.deleteMany({
          where: {
            id: `${schedule.planID}:schedule`,
            ownerUid,
            kind: scheduleKind,
          },
        });
        workbenchEvents.publish(ownerUid, 'automation');
      }
      const code = run.stopRequested ? 'stopped' :
        error instanceof Error &&
        [
          'collection_missing',
          'request_missing',
          'environment_missing',
          'timeout',
          'invalid_request',
        ].includes(error.message)
          ? error.message
          : 'runner_error';
      result = {
        ...result,
        summary: {
          ...result.summary,
          failed: run.stopRequested ? result.summary.failed : Math.max(1, result.summary.failed),
          elapsedMs: previousElapsed + Date.now() - started,
        },
        automation: { ...result.automation, status: code },
        errorDetails: run.stopRequested ? [] : [
          {
            code,
            data:
              error instanceof Error
                ? {
                    name: error.name,
                    message: error.message,
                    stack: error.stack,
                    cause: error.cause,
                  }
                : String(error),
          },
        ],
      };
    }

    try {
      if (run.discarded) return;
      if (run.stopRequested) {
        result.automation.status = 'stopped';
        result.uncertainRequest = result.recovery?.inFlight;
        delete result.recovery;
      }
      // Final write follows all acknowledged progress writes.
      run.status = 'running';
      result.environmentID = schedule.environmentID;
      result.environmentName = environmentName;
      await record('compact');
      run.status = (result.summary as { failed?: number })?.failed
        ? 'failed'
        : 'completed';
      workbenchEvents.publish(ownerUid, 'automation', id);
      if (this.webhooks) this.notifying.add(id);
      void this.webhooks
        ?.notify(
          ownerUid,
          {
            ...result,
            id,
            name,
            createdAt:
              manual?.createdAt ??
              resumed?.createdAt ??
              new Date(started).toISOString(),
            automation: { ...result.automation, totalRequests: run.total },
          },
          webhook,
        )
        .catch(() =>
          this.logger.warn('Webhook delivery could not be recorded'),
        ).finally(() => this.notifying.delete(id));
    } finally {
      this.runActions.delete(id);
      this.runDiscards.delete(id);
      this.activeRuns.delete(id);
      if (['running', 'pausing', 'paused'].includes(run.status))
        run.status = 'failed';
      workbenchEvents.publish(ownerUid, 'automation', id);
      if (trigger === 'manual') {
        if (!this.closing) setImmediate(() => void this.tick()).unref();
      } else {
        const where = {
          id: `${schedule.planID}:schedule`,
          ownerUid,
          kind: scheduleKind,
        };
        const row = await this.prisma.workbenchConfig.findFirst({ where });
        if (row) {
          const current = decode<Schedule>(row.value);
          if (current.leaseUntil === schedule.leaseUntil) {
            delete current.leaseUntil;
            await this.prisma.workbenchConfig.updateMany({
              where: { ...where, revision: row.revision },
              data: { value: encode(current), revision: { increment: 1 } },
            });
          }
        }
      }
    }
  }

  private async run(
    workerData: unknown,
    onProgress?: (progress: AutomationProgress) => Promise<void>,
    runID?: string,
    onStatus?: (status: 'running' | 'pausing' | 'paused') => Promise<void>,
  ): Promise<Record<string, unknown>> {
    if (runID && this.activeRuns.get(runID)?.stopRequested) throw new Error('stopped');
    if (this.closing) throw new Error('runner_error');
    const caseConfig = (workerData as { config?: AutomationConfig }).config;
    const caseCount = Object.values(caseConfig?.requestCases ?? {})
      .flat()
      .filter(
        (entry) =>
          !caseConfig?.selectedCaseIDs ||
          caseConfig.selectedCaseIDs.includes(entry.id),
      );
    const caseBudget =
      caseCount.reduce(
        (sum, entry) =>
          sum +
          (entry.timeoutMs ?? capacityLimit('caseDefaultTimeoutMs')) +
          (caseConfig?.delay ?? 0),
        0,
      ) * (caseConfig?.iterations ?? 1);
    const runBudget = Math.max(timeoutMs, caseBudget + 30_000);
    let cancelTimer: (() => void) | undefined;
    try {
      const input = { ...(workerData as object), capacity: capacitySnapshot() };
      return await this.workers.run<Record<string, unknown>>(input, undefined, (port, reject) => {
        tablePort(scriptTables(this.prisma,LOCAL_WORKSPACE_UID,'automation'))(port,reject);
        let lastCompleted = 0;
        let remaining = runBudget;
        let resumedAt = Date.now();
        let paused = false;
        let timerPaused = false;
        const armTimer = () => {
          resumedAt = Date.now();
          cancelTimer = scheduleDeadline(remaining, () => reject(new Error('timeout')));
        };
        armTimer();
        if (runID)
          this.runActions.set(runID, (action) => {
            if (action === 'discard' || action === 'stop') {
              reject(new Error(action === 'stop' ? 'stopped' : 'discarded'));
              return;
            }
            if (action === 'pause' && !paused) {
              paused = true;
              void onStatus?.('pausing').catch(reject);
            } else if (action === 'resume' && paused) {
              paused = false;
              if (timerPaused) {
                timerPaused = false;
                armTimer();
              }
              void onStatus?.('running').catch(reject);
            }
            port.postMessage({ action });
          });
        port.on('message', async (data) => {
          // 同一端口也接收数据表操作，由 tablePort 单独应答，不能将其判为无效的运行结果。
          if (data.tableCall) return;
          if (data.paused) {
            if (data.auto) paused = true;
            if (paused)
              try {
                if (!timerPaused) {
                  timerPaused = true;
                  remaining = Math.max(1, remaining - (Date.now() - resumedAt));
                  cancelTimer?.();
                }
                await onStatus?.('paused');
              } catch (error) {
                reject(error);
              }
            return;
          }
          if (
            data.progress &&
            Number.isSafeInteger(data.progress.completed) &&
            Number.isSafeInteger(data.progress.total) &&
            data.progress.completed >= 0 &&
            data.progress.total >= data.progress.completed
          ) {
            try {
              // A long run that keeps finishing requests is still healthy.
              if (data.progress.completed > lastCompleted) {
                lastCompleted = data.progress.completed;
                remaining = runBudget;
                cancelTimer?.();
                if (!timerPaused) armTimer();
              }
              await onProgress?.(data.progress);
              port.postMessage({ action: 'ack' });
            } catch (error) {
              reject(error);
            }
            return;
          }
          if (!data.result && !data.error) reject(new Error('runner_error'));
        });
      });
    } finally {
      cancelTimer?.();
      if (runID) this.runActions.delete(runID);
    }
  }

  async onModuleDestroy() {
    this.closing = true;
    await this.workers.close();
  }
}
