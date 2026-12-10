import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as E from 'fp-ts/Either';
import {
  mcpCaptureRecord,
  mcpFields,
  mcpMetadata,
  mcpHistorySummary,
  mcpRecord,
  mcpReportSummary,
  parseMcpResourceChange,
  prepareMcpCases,
  type McpResource,
  type McpResourceChange,
} from '@apirequest/data';
import { CapacityService } from 'src/capacity/capacity.service';
import { MockRuleService } from 'src/mock-server/mock-rule.service';
import { MockServerService } from 'src/mock-server/mock-server.service';
import { parseMockRules } from 'src/mock-server/mock-engine';
import { PrismaService } from 'src/prisma/prisma.service';
import { SiteSettingsService } from 'src/site-settings/site-settings.service';
import { AuthUser } from 'src/types/AuthUser';
import { WorkspaceType } from 'src/types/WorkspaceTypes';
import { WorkbenchHistoryResultsService } from 'src/user-history/workbench-history-results.service';
import { decrypt } from 'src/utils';
import { workbenchEvents } from '../workbench-events';
import { WorkbenchAutomationService } from './automation.service';
import { AutomationWebhookService } from './automation-webhook.service';
import { McpDomainService } from './domain.service';
import { WorkbenchDataSyncService } from './data-sync.service';
import { mcpCapture } from './mcp-capture';
import { WorkbenchRequestCasesService } from './request-cases.service';
import { WorkbenchLoadTests } from './workbench-load-tests';

type Row = Record<string, unknown>;
const mockFields = ['id', 'name', 'isActive', 'kind', 'revision', 'rules'];
const captureSettings = [
  'revision',
  'mode',
  'systemProxy',
  'service',
  'recording',
  'state',
];
const captureRules = ['revision', 'rules'];
const sessionFields = [
  'id',
  'name',
  'date',
  'count',
  'bytes',
  'dropped',
  'active',
];
const logFields = [
  'id',
  'requestMethod',
  'responseStatus',
  'responseTime',
  'executedAt',
];
const historySettings = [
  'enabled',
  'autoCleanup',
  'retentionDays',
  'excludedRequestIds',
];

function page(items: unknown[], limit: number, offset: number) {
  return {
    items: items.slice(offset, offset + limit),
    nextOffset: items.length > offset + limit ? offset + limit : null,
  };
}

function requireScope(scope?: string) {
  if (!scope) throw new BadRequestException('A parent resource ID is required');
  return scope;
}

@Injectable()
export class McpResourcesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly domain: McpDomainService,
    private readonly mockRules: MockRuleService,
    private readonly mockServers: MockServerService,
    private readonly cases: WorkbenchRequestCasesService,
    private readonly automation: WorkbenchAutomationService,
    private readonly channels: AutomationWebhookService,
    private readonly loadTests: WorkbenchLoadTests,
    private readonly history: WorkbenchHistoryResultsService,
    private readonly site: SiteSettingsService,
    private readonly capacity: CapacityService,
    private readonly dataSync: WorkbenchDataSyncService,
  ) {}

  private mockOwner(uid: string) {
    return {
      workspaceID: uid,
      workspaceType: 'USER' as const,
      deletedAt: null,
      collectionID: '',
    };
  }

  private async captureSession(scope?: string) {
    return (
      scope ??
      ((await mcpCapture<Row>(this.config, 'status')).archiveID as
        string | undefined)
    );
  }

  async list(
    kind: McpResource,
    uid: string,
    limit: number,
    offset: number,
    scope?: string,
  ) {
    switch (kind) {
      case 'mock': {
        const rows = await this.prisma.mockServer.findMany({
          where: this.mockOwner(uid),
          select: { id: true, name: true, isActive: true },
          orderBy: { id: 'asc' },
          skip: offset,
          take: limit + 1,
        });
        return {
          items: rows.slice(0, limit),
          nextOffset: rows.length > limit ? offset + limit : null,
        };
      }
      case 'mock_log': {
        const rows = await this.mockRules.logs(
          requireScope(scope),
          uid,
          offset,
        );
        // This service reads a fixed page of 100 rows.
        return {
          items: rows.slice(0, limit).map((row) => mcpMetadata(row, logFields)),
          nextOffset: rows.length >= limit ? offset + limit : null,
        };
      }
      case 'request_cases': {
        if (scope)
          return page([await this.get(kind, scope, uid)], limit, offset);
        const rows = await this.prisma.userRequest.findMany({
          where: { userUid: uid, type: 'REST' },
          select: { id: true, title: true },
          orderBy: { id: 'asc' },
          skip: offset,
          take: limit + 1,
        });
        return {
          items: rows.slice(0, limit),
          nextOffset: rows.length > limit ? offset + limit : null,
        };
      }
      case 'capture_session':
        return page(
          (await this.sessions()).map((row) => mcpMetadata(row, sessionFields)),
          limit,
          offset,
        );
      case 'capture_record': {
        const session = await this.captureSession(scope);
        if (!session) return page([], limit, offset);
        const value = await mcpCapture<{ entries: Row[]; total: number }>(
          this.config,
          'archive_page',
          {
            session,
            offset,
            limit,
            sort: { field: 'sequence', descending: true },
          },
        );
        return {
          items: value.entries.map((row) => mcpCaptureRecord(row, session)),
          nextOffset: offset + limit < value.total ? offset + limit : null,
        };
      }
      case 'history': {
        const rows = await this.prisma.userHistory.findMany({
          where: { userUid: uid },
          select: {
            id: true,
            reqType: true,
            executedOn: true,
            isStarred: true,
            responseMetadata: true,
          },
          orderBy: [{ executedOn: 'desc' }, { id: 'desc' }],
          skip: offset,
          take: limit + 1,
        });
        return {
          items: rows.slice(0, limit).map((row) => this.historySummary(row)),
          nextOffset: rows.length > limit ? offset + limit : null,
        };
      }
      case 'automation_schedule': {
        const rows = await this.domain.list('automation', uid, limit, offset);
        return {
          ...rows,
          items: await Promise.all(
            rows.items.map(({ id }) => this.get(kind, id, uid)),
          ),
        };
      }
      case 'automation_report':
        return page(
          (await this.automation.reports(uid)).map((row) =>
            mcpReportSummary(row),
          ),
          limit,
          offset,
        );
      case 'load_report': {
        const rows = await this.loadTests.listByOffset(uid, limit, offset);
        return {
          ...rows,
          items: rows.items.map((row) => mcpReportSummary(row)),
        };
      }
      case 'notification_channel':
        return page(
          (await this.channels.channels(uid)).map((row) =>
            mcpFields(row, [
              'id',
              'name',
              'enabled',
              'format',
              'hasSecret',
              'legacy',
            ]),
          ),
          limit,
          offset,
        );
      default:
        return page([await this.get(kind, 'workspace', uid)], limit, offset);
    }
  }

  async get(
    kind: McpResource,
    id: string,
    uid: string,
    scope?: string,
  ): Promise<Row> {
    switch (kind) {
      case 'mock': {
        const row = await this.prisma.mockServer.findFirst({
          where: { ...this.mockOwner(uid), id },
          select: { id: true, name: true, isActive: true, ruleSet: true },
        });
        if (!row?.ruleSet) break;
        return mcpFields({ ...row, ...mcpRecord(row.ruleSet) }, mockFields);
      }
      case 'mock_log':
        return mcpMetadata(
          await this.mockRules.log(requireScope(scope), uid, id),
          logFields,
        );
      case 'request_cases':
        return { id, ...(await this.cases.one(uid, id)) };
      case 'capture_session': {
        const session = (await this.sessions()).find((row) => row.id === id);
        if (session) return mcpMetadata(session, sessionFields);
        break;
      }
      case 'capture_record': {
        const session = await this.captureSession(scope);
        if (session)
          return mcpCaptureRecord(
            await mcpCapture(this.config, 'archive_entry', { session, id }),
            session,
          );
        break;
      }
      case 'history': {
        const row = await this.history.historyEntry(uid, id);
        return this.historySummary({
          ...row,
          method: mcpRecord(row.request).method,
        });
      }
      case 'automation_schedule': {
        const plan = await this.domain.get('automation', id, uid);
        const stored = await this.prisma.workbenchConfig.findFirst({
          where: {
            id: `${id}:schedule`,
            kind: 'automation_schedule',
            ownerUid: uid,
          },
        });
        const schedule = stored
          ? mcpRecord(JSON.parse(decrypt(stored.value)))
          : {};
        return {
          id,
          name: plan.name,
          revision: stored?.revision ?? 0,
          rule: null,
          nextRunAt: null,
          ...mcpFields(schedule, [
            'environmentID',
            'rule',
            'draftRule',
            'nextRunAt',
          ]),
        };
      }
      case 'automation_report':
        return mcpReportSummary(
          await this.automation.report(uid, id, false),
          true,
        );
      case 'load_report':
        return mcpReportSummary(await this.loadTests.detail(uid, id), true);
      case 'notification_channel': {
        const row = (await this.channels.channels(uid)).find(
          (channel) => channel.id === id,
        );
        if (row)
          return {
            ...mcpFields(row, [
              'id',
              'name',
              'enabled',
              'format',
              'hasSecret',
              'legacy',
            ]),
          };
        break;
      }
      default: {
        if (id !== 'workspace') break;
        switch (kind) {
          case 'capture_settings':
            return {
              id,
              ...mcpFields(
                await mcpCapture(this.config, 'status'),
                captureSettings,
              ),
            };
          case 'capture_rules':
            return {
              id,
              ...mcpFields(
                await mcpCapture(this.config, 'session_status'),
                captureRules,
              ),
            };
          case 'history_settings':
            return {
              id,
              ...mcpFields(await this.history.policy(uid), historySettings),
            };
          case 'site_settings':
            return { id, ...this.site.get() };
          case 'service_capacity':
            return { id, ...this.capacity.view() };
          case 'data_catalog':
            return { id, ...(await this.dataSync.catalogCounts(uid)) };
        }
      }
    }
    throw new NotFoundException(
      'MCP resource or platform capability not found',
    );
  }

  private historySummary(row: Row) {
    return mcpHistorySummary({
      ...row,
      ...mcpMetadata(row.responseMetadata, ['statusCode', 'duration']),
    });
  }

  private sessions() {
    return mcpCapture<Row[]>(this.config, 'archive_list');
  }

  prepare(change: McpResourceChange, before: Row | null) {
    let data: Row;
    try {
      data = parseMcpResourceChange(change);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Invalid configuration',
      );
    }
    if (!data) return null;
    if (change.entity === 'mock') {
      if (data.rules !== undefined) {
        if (change.operation === 'update' && Object.keys(data).length > 1)
          throw new BadRequestException(
            'Submit Mock rule and service setting changes separately',
          );
        data.rules = parseMockRules(data.rules);
        if (
          (before?.kind ?? data.kind) === 'single' &&
          (data.rules as unknown[]).length !== 1
        )
          throw new BadRequestException(
            'A single Mock must contain exactly one rule',
          );
      }
    }
    if (
      change.entity === 'capture_rules' &&
      Array.isArray(before?.rules) &&
      before.rules.some(
        (rule) =>
          !['pause_request', 'pause_response'].includes(
            String(mcpRecord(rule).action),
          ),
      )
    )
      throw new BadRequestException(
        'This rule set contains traffic-changing rules managed in the capture UI',
      );
    if (change.entity === 'notification_channel' && before?.legacy)
      throw new BadRequestException(
        'The legacy notification channel is managed in the settings UI',
      );
    if (change.entity === 'service_capacity') {
      const patch = mcpRecord(data.values);
      const values = mcpRecord(before?.values);
      if (
        !Object.keys(patch).length ||
        Object.keys(patch).some((key) => !Object.hasOwn(values, key))
      )
        throw new BadRequestException('Invalid capacity settings');
      return { ...before, values: { ...values, ...patch } };
    }
    if (change.entity === 'request_cases') {
      try {
        return { ...before, cases: prepareMcpCases(before?.cases, data) };
      } catch (error) {
        throw new BadRequestException(
          error instanceof Error ? error.message : 'Invalid case change',
        );
      }
    }
    return { ...before, ...data };
  }

  async apply(change: McpResourceChange, prepared: Row | null, user: AuthUser) {
    const { entity, operation, id } = change;
    const uid = user.uid;
    const data = prepared ?? {};
    switch (entity) {
      case 'mock': {
        if (operation === 'create') {
          const result = await this.mockServers.createMockServer(
            user,
            {
              name: String(data.name),
              workspaceType: WorkspaceType.USER,
              isPublic: true,
            },
            (data.kind ?? 'collection') as 'single' | 'collection',
            data.rules as ReturnType<typeof parseMockRules> | undefined,
          );
          if (E.isLeft(result)) throw new BadRequestException(result.left);
          return { id: result.right.id };
        }
        if (operation === 'delete') {
          const result = await this.mockServers.deleteMockServer(id, uid);
          if (E.isLeft(result)) throw new BadRequestException(result.left);
        } else if (change.data.rules !== undefined) {
          await this.mockRules.save(id, uid, {
            rules: data.rules,
            revision: data.revision,
          });
        } else {
          const result = await this.mockServers.updateMockServer(
            id,
            uid,
            mcpFields(change.data, ['name', 'isActive']),
          );
          if (E.isLeft(result)) throw new BadRequestException(result.left);
        }
        return { id };
      }
      case 'request_cases':
        await this.cases.replace(uid, id, {
          revision: data.revision,
          cases: data.cases,
        });
        break;
      case 'capture_session':
        await mcpCapture(this.config, 'archive_rename', {
          session: id,
          name: data.name,
        });
        break;
      case 'history': {
        const updated = await this.prisma.userHistory.updateMany({
          where: { id, userUid: uid, isStarred: Boolean(data.isStarred) },
          data: { isStarred: Boolean(data.starred) },
        });
        if (!updated.count)
          throw new NotFoundException('History entry changed after preview');
        workbenchEvents.publish(uid, 'history', id);
        break;
      }
      case 'capture_settings':
        await mcpCapture(
          this.config,
          'capture_settings',
          mcpFields(data, ['revision', 'mode', 'systemProxy', 'service']),
        );
        break;
      case 'capture_rules':
        await mcpCapture(
          this.config,
          'configure',
          mcpFields(data, ['revision', 'rules']),
        );
        break;
      case 'automation_schedule':
        await this.automation.saveDraftRule(
          uid,
          id,
          data.draftRule,
          Number(data.revision),
        );
        break;
      case 'history_settings':
        await this.history.setPolicy(uid, change.data);
        break;
      case 'notification_channel':
        await this.channels.saveChannel(uid, change.data, id);
        break;
      case 'site_settings':
        await this.site.save(uid, change.data);
        break;
      case 'service_capacity':
        await this.capacity.save(uid, data.values, data.revision);
        break;
      default:
        throw new BadRequestException('This resource is read-only');
    }
    return { id };
  }
}
