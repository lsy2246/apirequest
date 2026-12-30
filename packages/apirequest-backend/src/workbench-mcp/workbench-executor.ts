import { TableSession } from '../data-tables/service';
import { runScriptedRequest, type ScriptedRequest } from 'src/auth/local-workspace/scripted-request';
import { McpDomainService } from './domain.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { prepareInWorker, runWorkbenchScript } from './script-execution';
import { CapacityService } from 'src/capacity/capacity.service';
import { WorkbenchHistoryResultsService } from 'src/user-history/workbench-history-results.service';
import { MockServerService } from 'src/mock-server/mock-server.service';
import { MockTransportService } from 'src/mock-server/mock-transport';
import { MockRuleService } from 'src/mock-server/mock-rule.service';
import { UserHistoryService } from 'src/user-history/user-history.service';
import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  assertMockRequests,
  exportAutomationReport,
  HoppRESTRequest,
  EnvironmentVariable,
  GlobalEnvironment,
  publicationVariableInput,
  capacityDefaults,
  captureCommand,
  captureControls,
  publicationInput,
  publicationOptions,
  type ActionCall,
  scheduleDeadline,
} from '@apirequest/data';
import { PublishedDocsService } from 'src/published-docs/published-docs.service';
import { capacityLimit, MIB } from 'src/capacity/capacity.service';
import { WorkbenchAutomationService } from './automation.service';
import { WorkbenchLoadTests } from './workbench-load-tests';
import { WorkbenchCloudSync } from './workbench-cloud-sync';
import { WorkbenchDataSyncService } from './data-sync.service';
import { AutomationWebhookService } from './automation-webhook.service';
import { mcpCapture } from './mcp-capture';
import { workbenchSessions } from './workbench-sessions';

@Injectable()
export class WorkbenchExecutor {
  constructor(
    private readonly automation: WorkbenchAutomationService,
    private readonly load: WorkbenchLoadTests,
    private readonly channels: AutomationWebhookService,
    private readonly documents: PublishedDocsService,
    private readonly cloud: WorkbenchCloudSync,
    private readonly sync: WorkbenchDataSyncService,
    private readonly config: ConfigService,
    private readonly mock: MockRuleService,
    private readonly transport: MockTransportService,
    private readonly history: UserHistoryService,
    private readonly capacity: CapacityService,
    private readonly historyResults: WorkbenchHistoryResultsService,
    private readonly servers: MockServerService,
    private readonly domain: McpDomainService,
    private readonly prisma: PrismaService,
  ) {}

  private async savedLoad(uid: string, planId: string) {
    const plan = await this.domain.get('load_test', planId, uid);
    const [saved, selected, global] = await Promise.all([
      this.domain.get('request', plan.requestID, uid),
      plan.environmentID ? this.domain.get('environment', plan.environmentID, uid) : undefined,
      this.prisma.userEnvironment.findFirst({ where: { userUid: uid, isGlobal: true } }),
    ]);
    if (saved.type !== 'REST' || selected?.isGlobal)
      throw new BadRequestException('Invalid load plan target');
    const draft = HoppRESTRequest.parse(saved.request);
    // Prepare one frozen request, just like the load panel. Never execute request scripts during load.
    draft.preRequestScript = '';
    draft.testScript = '';
    const variables = [];
    const visited = new Set<string>();
    let folder = saved.collectionID;
    while (folder) {
      if (visited.has(folder)) throw new BadRequestException('Invalid collection tree');
      visited.add(folder);
      const parent = await this.domain.get('collection', folder, uid);
      const data = typeof parent.data === 'string' ? JSON.parse(parent.data) : parent.data;
      variables.push(...(data?.variables ?? []));
      draft.headers.unshift(...(data?.headers ?? []));
      folder = parent.parentID;
    }
    const prepared = await prepareInWorker({
      draft, variables, ancestorPre: [], ancestorPost: [],
      envs: {
        selected: EnvironmentVariable.array().parse(selected?.variables ?? []),
        global: global ? GlobalEnvironment.parse(global.variables).variables : [],
      },
    }, AbortSignal.timeout(this.capacity.current.executionTimeoutMs), this.capacity.current.relayConcurrency);
    if (prepared._tag === 'Left') throw new BadRequestException('Cannot prepare load request');
    return { name: plan.name, config: plan.config, request: prepared.right.relay };
  }

  hasActiveRequest(id: string) {
    return this.requests.get(id)?.status === 'running';
  }
  private requests = new Map<
    string,
    { uid: string; controller: AbortController; status: string; result?: unknown; error?: string }
  >();

  private runRequest(uid: string, input: ScriptedRequest) {
    const taskId = 'http:' + randomUUID();
    const controller = new AbortController();
    const job = {
      uid,
      controller,
      status: 'running',
      result: undefined as unknown,
      error: undefined as string | undefined,
    };
    this.requests.set(taskId, job);
    void runScriptedRequest(input, this.capacity, this.config, controller.signal)
      .then(
        (result) => {
          job.result = result;
          job.status = 'scriptError' in result || result.tests?._tag === 'Left' ? 'failed' : 'completed';
        },
        (error) => {
          job.status = controller.signal.aborted ? 'cancelled' : 'failed';
          job.error = error instanceof Error ? error.message : String(error);
        },
      )
      .finally(() => {
        scheduleDeadline(
          this.capacity.current.taskResultMinutes * 60000,
          () => this.requests.delete(taskId),
          true,
        );
      });
    return { taskId, status: job.status };
  }

  async execute(uid: string, call: ActionCall, session: boolean): Promise<unknown> {
    if (session) return workbenchSessions.execute(uid, call);
    const { action, params: p } = call;
    const { id, data } = p;
    switch (action) {
      case 'tables.query':
      case 'tables.mutate': {
        const session = new TableSession(this.prisma, uid, 'mcp');
        const value = await session.run({ ...data, op:p.op, table:p.table });
        await session.commit();
        return value;
      }
      case 'script.execute':
        return runWorkbenchScript({ ...p, cookies: null }, this.capacity, new AbortController().signal);
      case 'request.run':
        return this.runRequest(uid, p as ScriptedRequest);
      case 'request.run_status':
      case 'request.run_cancel': {
        const job = this.requests.get(p.taskId);
        if (!job || job.uid !== uid) throw new BadRequestException('Unknown request task');
        if (action === 'request.run_cancel' && job.status === 'running') {
          job.controller.abort();
          job.status = 'cancelled';
        }
        return { taskId: p.taskId, status: job.status, result: job.result, error: job.error };
      }
      case 'history.cleanup':
      case 'history.cleanup_preview':
        return this.historyResults.cleanup(uid, data, action === 'history.cleanup_preview');
      case 'history.remove':
      case 'history.clear': {
        const result =
          action === 'history.remove'
            ? await this.history.removeRequestFromHistory(uid, id)
            : await this.history.deleteAllUserHistory(uid, p.protocol === 'rest' ? 'REST' : 'GQL');
        if (result._tag === 'Left') throw new BadRequestException(result.left);
        return result.right;
      }
      case 'mock.assert':
        return assertMockRequests(p, (offset, limit) => this.mock.fullLogs(id, uid, offset, limit));
      case 'mock.start':
      case 'mock.stop': {
        await this.mock.state(id, uid);
        const result = await this.servers.updateMockServer(id, uid, { isActive: action === 'mock.start' });
        if (result._tag === 'Left') throw new BadRequestException(result.left);
        return { id, isActive: result.right.isActive };
      }
      case 'mock.preview':
        return this.mock.preview(data,uid);
      case 'mock.configure':
        return this.mock.save(id, uid, data);
      case 'mock.reset':
        return this.mock.reset(id, uid, p.ruleId);
      case 'mock.move':
        return this.mock.move(id, uid, data);
      case 'mock.inspect':
        return this.mock.inspect(id, uid, data);
      case 'mock.test':
        return this.transport.test(id, uid, data);
      case 'mock.replay':
        return this.transport.replay(id, uid, p.logId);
      case 'mock.capture':
        return this.mock.capture(id, uid, p.logId);
      case 'mock.clear_logs':
        return this.mock.clearLogs(id, uid);
      case 'automation.run': {
        const receipt = await this.automation.enqueue(uid, {
          planID: p.planId,
          environmentId: p.environmentId,
          requestID: randomUUID(),
          execution: p.execution,
        });
        return { ...receipt, taskId: receipt.id };
      }
      case 'automation.runs':
        return this.automation.runs(uid);
      case 'automation.status':
        return this.automation.report(uid, id, false);
      case 'automation.pause':
      case 'automation.resume':
      case 'automation.stop':
        return this.automation.control(uid, id, action.split('.')[1], p.choice);
      case 'automation_report.export': {
        const [report] = (await this.automation.mcpReports(uid, 0, 1, id)).items;
        if (!report) throw new BadRequestException('Report not found');
        return exportAutomationReport(report);
      }
      case 'automation_report.remove':
        return this.automation.deleteReport(uid, id);
      case 'automation_schedule.save':
        return this.automation.save(uid, data, p.planId);
      case 'load_test.run':
      case 'load_test.start': {
        const input = action === 'load_test.run' ? await this.savedLoad(uid, p.planId) : p;
        const receipt = await this.load.start(uid, { ...input, id: randomUUID() });
        return { ...receipt, taskId: receipt.id };
      }
      case 'load_test.status':
        return this.load.detail(uid, id);
      case 'load_test.stop':
        return this.load.stop(uid, id);
      case 'load_report.remove':
        return this.load.remove(uid, id);
      case 'notification_channel.save':
        return this.channels.saveChannel(uid, data, id);
      case 'notification_channel.remove':
        return this.channels.deleteChannel(uid, id);
      case 'notification_channel.test':
        return this.channels.test(uid, id);
      case 'documentation.publish':
        return this.documents.savePublication(uid, publicationInput.parse(data), id);
      case 'documentation.options':
        return this.documents.updateOptions(uid, id, publicationOptions.parse(data));
      case 'documentation.retry':
        return this.documents.retryDelivery(uid, id, p.eventId, p.revision);
      case 'documentation.refresh':
        return this.documents.refreshPublicationSnapshot(uid, id);
      case 'documentation.history':
        return this.documents.history({ owner: uid, id }, p.revision);
      case 'documentation.scope':
        return this.documents.publicationScope(uid);
      case 'documentation.variables': {
        const { requestIDs, environmentID } = publicationVariableInput.parse(data);
        return this.documents.publicationVariableCatalog(uid, requestIDs, environmentID);
      }
      case 'notification_channel.notify':
        return this.channels.manual(uid, data);
      case 'service_capacity.reset':
        return this.capacity.save(uid, capacityDefaults, p.revision);
      case 'data_sync.extras':
        return this.sync.extras(uid, p.kinds);
      case 'data_sync.oauth_start':
        return this.sync.oauthStart(uid);
      case 'data_sync.oauth_poll':
        return this.sync.oauthPoll(uid, id, p.cancel === true);
      case 'data_sync.http':
        return this.sync.http(data);
      case 'data_sync.status':
        return this.cloud.configuration(uid);
      case 'data_sync.settings':
        return this.cloud.configure(uid, data);
      case 'data_sync.preview':
        return this.cloud.preview(uid, data);
      case 'data_sync.commit':
        return this.cloud.commit(uid, data);
      case 'data_sync.import':
        if (Buffer.byteLength(JSON.stringify(data)) > capacityLimit('configImportMiB') * MIB)
          throw new BadRequestException('Workspace import exceeds configured capacity');
        return this.sync.importWorkspace(uid, data);
      default: {
        const control = action.slice('capture.'.length);
        if (action.startsWith('capture.') && Object.hasOwn(captureControls, control)) {
          const cmd = captureCommand(control as keyof typeof captureControls, p);
          return mcpCapture(this.config, cmd.action, cmd.input);
        }
        throw new BadRequestException('Unsupported service action');
      }
    }
  }
}
