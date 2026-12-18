import { runtimeSelect, progress } from 'src/mock-server/mock-runtime';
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
  mcpRecord,
  mcpReport,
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
const mockInclude = {
  runtime: { select: runtimeSelect },
  stats: true,
} as const;
function mockConfig({
  ruleSet,
  configVersion,
  runtime,
  stats,
  ...server
}: Row) {
  const counts = stats as { hitCount: bigint; lastHitAt: Date | null } | null;
  return {
    ...mcpRecord(ruleSet),
    ...progress(runtime as Parameters<typeof progress>[0]),
    ...server,
    hitCount: Number(counts?.hitCount ?? 0),
    lastHitAt: counts?.lastHitAt ?? null,
  };
}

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
          include: mockInclude,
          where: this.mockOwner(uid),
          orderBy: { id: 'asc' },
          skip: offset,
          take: limit + 1,
        });
        return {
          items: rows.slice(0, limit).map(mockConfig),
          nextOffset: rows.length > limit ? offset + limit : null,
        };
      }
      case 'mock_log': {
        const rows = await this.mockRules.fullLogs(
          requireScope(scope),
          uid,
          offset,
          limit + 1,
        );
        return {
          items: rows.slice(0, limit),
          nextOffset: rows.length > limit ? offset + limit : null,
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
        const selected = rows.slice(0, limit);
        const batch = await this.cases.batchSnapshot(
          uid,
          selected.map((row) => row.id),
        );
        return {
          items: selected.map((row) => ({
            ...row,
            requestID: row.id,
            revision: batch.revisions[row.id] ?? 0,
            cases: batch.cases[row.id] ?? [],
          })),
          nextOffset: rows.length > limit ? offset + limit : null,
        };
      }
      case 'capture_session':
        return page(await this.sessions(), limit, offset);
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
          items: await Promise.all(
            value.entries.map((row) =>
              this.get(kind, String(row.id), uid, session),
            ),
          ),
          nextOffset: value.entries.length && offset + value.entries.length < value.total
            ? offset + value.entries.length
            : null,
        };
      }
      case 'history':
        return this.history.mcpEntries(uid, offset, limit);
      case 'automation_schedule': {
        const rows = await this.domain.list('automation', uid, limit, offset);
        return {
          ...rows,
          items: await Promise.all(
            rows.items.map(({ id }) => this.get(kind, id, uid)),
          ),
        };
      }
      case 'automation_report': {
        const reports = await this.automation.mcpReports(uid, offset, limit);
        return { ...reports, items: reports.items.map(mcpReport) };
      }
      case 'load_report':
        return this.loadTests.listByOffset(uid, limit, offset);
      case 'notification_channel':
        return page(await this.channelConfigs(uid), limit, offset);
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
          include: mockInclude,
          where: { ...this.mockOwner(uid), id },
        });
        if (!row?.ruleSet) break;
        return mockConfig(row);
      }
      case 'mock_log':
        return this.mockRules.log(requireScope(scope), uid, id);
      case 'request_cases':
        return { id, ...(await this.cases.one(uid, id)) };
      case 'capture_session': {
        const session = (await this.sessions()).find((row) => row.id === id);
        if (session) return session;
        break;
      }
      case 'capture_record': {
        const session = await this.captureSession(scope);
        if (session)
          return mcpCaptureRecord(session, id, (action, input) =>
            mcpCapture(this.config, action, input),
          );
        break;
      }
      case 'history': {
        const { items } = await this.history.mcpEntries(uid, 0, 1, id);
        if (items.length) return items[0];
        break;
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
          ...schedule,
        };
      }
      case 'automation_report': {
        const { items } = await this.automation.mcpReports(uid, 0, 1, id);
        if (items.length) return mcpReport(items[0]);
        break;
      }
      case 'load_report':
        return this.loadTests.detail(uid, id);
      case 'notification_channel': {
        const channel = (await this.channelConfigs(uid)).find(
          (row) => row.id === id,
        );
        if (channel) return channel;
        break;
      }
      default: {
        if (id !== 'workspace') break;
        switch (kind) {
          case 'capture_settings':
            return { ...(await mcpCapture<Row>(this.config, 'status')), id };
          case 'capture_rules':
            return {
              ...(await mcpCapture<Row>(this.config, 'session_status')),
              id,
            };
          case 'history_settings':
            return { ...(await this.history.policy(uid)), id };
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

  private async channelConfigs(uid: string) {
    return (await this.channels.channelConfigs(uid)).map((channel) => ({
      ...channel,
      hasSecret: !!channel.secret,
    }));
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
