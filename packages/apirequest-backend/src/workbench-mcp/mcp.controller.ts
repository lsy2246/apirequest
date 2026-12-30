import { PrismaService } from 'src/prisma/prisma.service';
import { uploadAttachment, streamAttachment } from '../data-tables/attachments';
import { DataTables,scriptTables } from '../data-tables/service';
import type { AutomationDeletionTarget } from '@apirequest/data';
import { RetentionService } from './retention.service';
import { workbenchSessions,type SessionReply } from './workbench-sessions';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import {
  assertLocalWorkspaceRequest,
  getLocalWorkspaceConfig,
  LOCAL_WORKSPACE_UID,
} from 'src/auth/local-workspace/policy';
import {
  CapacityRate,
  CapacityService,
  MIB,
} from 'src/capacity/capacity.service';
import { AuthUser } from 'src/types/AuthUser';
import { ThrottlerBehindProxyGuard } from 'src/guards/throttler-behind-proxy.guard';
import { WorkbenchMcpService } from './mcp.service';
import { randomUUID } from 'node:crypto';
import { entity, object, safeJSON } from './contract';
import { WorkbenchAutomationService } from './automation.service';
import { McpDomainService } from './domain.service';
import { workbenchEvents } from '../workbench-events';
import { WorkbenchDataSyncService } from './data-sync.service';
import { WorkspaceIndexService } from './workspace-index.service';
import { AutomationWebhookService } from './automation-webhook.service';
import { SiteSettingsService } from 'src/site-settings/site-settings.service';
import { WorkbenchRequestCasesService } from './request-cases.service';
import { publicationOptions, publicationSlug, publicationInput, publicationVariableInput } from '@apirequest/data';
import { PublishedDocsService } from 'src/published-docs/published-docs.service';
import { runWorkbenchScript } from './script-execution';

import { WorkbenchCloudSync } from './workbench-cloud-sync';
import { WorkbenchLoadTests } from './workbench-load-tests';
import { WorkbenchSockets } from './workbench-sockets';

type OwnerRequest = Request & { user: AuthUser; workbenchImportBytes?: number };
@Controller({ path: 'workbench-mcp', version: '1' })
@UseGuards(ThrottlerBehindProxyGuard)
export class WorkbenchMcpController {
  constructor(
    private readonly service: WorkbenchMcpService,
    private readonly domain: McpDomainService,
    private readonly config: ConfigService,
    private readonly automation: WorkbenchAutomationService,
    private readonly dataSync: WorkbenchDataSyncService,
    private readonly workspaceIndex: WorkspaceIndexService,
    private readonly webhooks: AutomationWebhookService,
    private readonly site: SiteSettingsService,
    private readonly capacity: CapacityService,
    private readonly requestCases: WorkbenchRequestCasesService,
    private readonly sockets: WorkbenchSockets,
    private readonly loadTests: WorkbenchLoadTests,
    private readonly cloudSync: WorkbenchCloudSync,
    private readonly publishedDocs: PublishedDocsService,
    private readonly tables: DataTables,
    private readonly tablePrisma: PrismaService,
    private readonly retentionService: RetentionService,
  ) {}
  private local(req: Request) {
    const policy = getLocalWorkspaceConfig(this.config);
    // 浏览器的同源只读请求不一定发送 Origin；写操作仍要求精确来源。
    assertLocalWorkspaceRequest(
      req,
      policy,
      !['GET', 'HEAD'].includes(req.method),
    );
  }
  private owner(req: OwnerRequest) {
    req.res?.setHeader('Cache-Control', 'no-store');
    this.local(req);
    // MCP 令牌可按当前策略提交变更，只有工作台会话可以审批或修改策略。
    if (
      req.user?.uid !== LOCAL_WORKSPACE_UID ||
      req.headers['x-workbench-local'] !== '1'
    )
      throw new ForbiddenException();
  }
  @Post('tables/:code/file')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  uploadTableFile(@Req() req: OwnerRequest, @Param('code') code: string) {
    this.owner(req);
    return uploadAttachment(this.tablePrisma, req.user.uid, code, req);
  }

  @Get('tables/:code/file/:id')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  downloadTableFile(@Req() req: OwnerRequest, @Param('code') code: string, @Param('id') id: string, @Res() res: Response) {
    this.owner(req);
    return streamAttachment(this.tablePrisma, req.user.uid, code, id, res);
  }

  @Post('tables')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  tablesCommand(@Req() req: OwnerRequest, @Body() input: unknown) {
    this.owner(req);
    return this.tables.handle(req.user.uid, input);
  }

  @Post('retention')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  retention(@Req() req: OwnerRequest, @Body() input: unknown) {
    this.owner(req);
    return this.retentionService.handle(input);
  }

  @Get('publications')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  publications(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.publishedDocs.listPublications(req.user.uid);
  }

  @Get('publications/scope')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  publicationScope(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.publishedDocs.publicationScope(req.user.uid);
  }

  @Get('publications/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  publication(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.publishedDocs.publicationDetails(req.user.uid, id);
  }

  @Post('publications')
  @UseGuards(JwtAuthGuard)
  createPublication(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.publishedDocs.savePublication(req.user.uid, this.parsePublication(body));
  }

  @Post('publications/preview')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  previewPublication(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.publishedDocs.previewPublication(req.user.uid, this.parsePublication(body));
  }

  @Post('publications/variables')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  publicationVariables(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    const parsed = publicationVariableInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid publication selection');
    const { requestIDs, environmentID } = parsed.data;
    return this.publishedDocs.publicationVariableCatalog(req.user.uid, requestIDs, environmentID);
  }

  @Post('publications/:id')
  @UseGuards(JwtAuthGuard)
  updatePublication(@Req() req: OwnerRequest, @Param('id') id: string, @Body() body: unknown) {
    this.owner(req);
    return this.publishedDocs.savePublication(req.user.uid, this.parsePublication(body), id);
  }

  @Post('publications/:id/unpublish')
  @UseGuards(JwtAuthGuard)
  async unpublish(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    const result = await this.publishedDocs.deletePublishedDoc(id, req.user);
    if (result._tag === 'Left') throw new NotFoundException('Publication could not be removed');
    return true;
  }

  @Get('publications/:id/history')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  history(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.publishedDocs.history({ owner: req.user.uid, id });
  }

  @Get('publications/:id/history/:revision')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  revision(@Req() req: OwnerRequest, @Param('id') id: string, @Param('revision') revision: string) {
    this.owner(req);
    return this.publishedDocs.history({ owner: req.user.uid, id }, Number(revision));
  }

  @Post('publications/:id/options')
  @UseGuards(JwtAuthGuard)
  publicationOptions(@Req() req: OwnerRequest, @Param('id') id: string, @Body() body: unknown) {
    this.owner(req);
    const parsed = publicationOptions.extend({ slug: publicationSlug.optional() }).safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid publication options');
    const { shareHistory, channelIDs, slug } = parsed.data;
    return this.publishedDocs.updateOptions(req.user.uid, id, { shareHistory, channelIDs, slug });
  }

  @Post('publications/:id/retry')
  @UseGuards(JwtAuthGuard)
  retryPublication(@Req() req: OwnerRequest, @Param('id') id: string, @Body() body: { eventId: string; revision: number }) {
    this.owner(req);
    if (typeof body?.eventId !== 'string' || !Number.isSafeInteger(body.revision) || body.revision < 1)
      throw new BadRequestException();
    return this.publishedDocs.retryDelivery(req.user.uid, id, body.eventId, body.revision);
  }

  @Post('publications/:id/refresh')
  @UseGuards(JwtAuthGuard)
  refreshPublicationSnapshot(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.publishedDocs.refreshPublicationSnapshot(req.user.uid, id);
  }

  private parsePublication(body: unknown) {
    const parsed = publicationInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid publication selection');
    return parsed.data;
  }

  @Get('state')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async state(@Req() req: OwnerRequest, @Res() res: Response) {
    this.owner(req);
    return this.sendProposalJSON(res, () => this.service.state(req.user.uid));
  }
  @Get('proposals')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async proposals(
    @Req() req: OwnerRequest,
    @Res() res: Response,
    @Query('view') view: unknown,
    @Query('cursor') cursor?: unknown,
  ) {
    this.owner(req);
    if (
      (view !== 'pending' && view !== 'changes') ||
      (cursor !== undefined && typeof cursor !== 'string')
    )
      throw new BadRequestException('Invalid proposal list query');
    return this.sendProposalJSON(res, () =>
      this.service.listProposals(
        req.user.uid,
        view,
        typeof cursor === 'string' ? cursor : undefined,
      ),
    );
  }
  @Post('proposals/:id/task')
  @UseGuards(JwtAuthGuard)
  ownerTask(@Req() req:OwnerRequest,@Param('id') id:string,@Body() body:unknown){
    this.owner(req);
    object(body);
    return this.service.ownerTask(req.user.uid,id,body.stop===true);
  }
  @Get('proposals/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async proposal(
    @Req() req: OwnerRequest,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    this.owner(req);
    return this.sendProposalJSON(res, () =>
      this.service.proposal(req.user.uid, id),
    );
  }
  private async sendProposalJSON(res: Response, read: () => Promise<unknown>) {
    const start = performance.now();
    const result = await read();
    const ready = performance.now();
    const json = JSON.stringify(result);
    res.setHeader(
      'Server-Timing',
      `read;dur=${(ready - start).toFixed(2)}, json;dur=${(performance.now() - ready).toFixed(2)}`,
    );
    return res.type('json').send(json);
  }
  @Get('request-cases/all')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  allRequestCases(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.requestCases.all(req.user.uid);
  }
  @Post('request-cases/deletion-impact')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  deletionImpact(@Req() req: OwnerRequest, @Body() target: AutomationDeletionTarget) {
    this.owner(req);
    return this.requestCases.deletionImpact(req.user.uid, target);
  }
  @Post('request-cases/catalog')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  requestCaseCatalog(
    @Req() req: OwnerRequest,
    @Body() body: { selectedRequestIDs?: unknown; scope?: unknown },
  ) {
    this.owner(req);
    return this.requestCases.catalog(
      req.user.uid,
      body?.selectedRequestIDs ?? [],
      body?.scope,
    );
  }
  @Post('request-cases/batch')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  requestCaseBatch(@Req() req: OwnerRequest, @Body() body: { ids?: unknown }) {
    this.owner(req);
    return this.requestCases.batch(req.user.uid, body?.ids);
  }
  @Get('request-cases/requests/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  requestCasesForRequest(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.requestCases.one(req.user.uid, id);
  }
  @Post('request-cases/requests/:id')
  @UseGuards(JwtAuthGuard)
  saveRequestCases(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    this.owner(req);
    return this.requestCases.replace(req.user.uid, id, body);
  }
  @Get('collections/index')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  async collectionIndex(
    @Req() req: OwnerRequest,
    @Res() res: Response,
    @Query('lazy') lazy: string,
  ) {
    this.owner(req);
    const isLazy = lazy === '1';
    const currentRevision = req.headers['if-none-match']
      ? `${isLazy ? 'lazy-' : ''}${await this.workspaceIndex.revision(req.user.uid)}`
      : undefined;
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader(
      'X-Workbench-Detail-Batch-Size',
      this.capacity.current.detailBatchSize,
    );
    if (req.headers['if-none-match'] === `W/"${currentRevision}"`) {
      res.setHeader('ETag', `W/"${currentRevision}"`);
      return res.status(304).end();
    }
    const data = await this.workspaceIndex.index(req.user.uid, isLazy);
    res.setHeader('ETag', `W/"${data.revision}"`);
    return res.json({
      ...data,
      detailBatchSize: this.capacity.current.detailBatchSize,
    });
  }
  @Get('collections/folders/:id/requests')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async collectionFolderRequests(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Query('revision') revision: string,
    @Query('cursorOrder') cursorOrder?: string,
    @Query('cursorID') cursorID?: string,
  ) {
    this.owner(req);
    return this.workspaceIndex.folderRequests(
      req.user.uid,
      id,
      revision,
      cursorOrder === undefined ? undefined : Number(cursorOrder),
      cursorID,
    );
  }
  @Get('collections/search')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async collectionSearch(@Req() req: OwnerRequest, @Query('q') query: string) {
    this.owner(req);
    return this.workspaceIndex.searchRequests(req.user.uid, query);
  }
  @Get('collections/requests/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async collectionRequest(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.workspaceIndex.request(req.user.uid, id);
  }
  @Post('collections/requests/batch')
  @CapacityRate('batchReads')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async collectionRequests(
    @Req() req: OwnerRequest,
    @Body() body: { ids?: unknown },
  ) {
    this.owner(req);
    return this.workspaceIndex.requests(req.user.uid, body?.ids);
  }
  @Get('data/sync/status')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  cloudSyncStatus(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.cloudSync.status(req.user.uid);
  }

  @Post('data/sync/settings')
  @UseGuards(JwtAuthGuard)
  saveCloudSyncSettings(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.cloudSync.configure(req.user.uid, body);
  }

  @Post('data/sync/preview')
  @UseGuards(JwtAuthGuard)
  previewCloudSync(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.cloudSync.preview(req.user.uid, body);
  }

  @Post('data/sync/commit')
  @UseGuards(JwtAuthGuard)
  commitCloudSync(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.cloudSync.commit(req.user.uid, body);
  }

  @Post('data/http')
  @UseGuards(JwtAuthGuard)
  syncHttp(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.dataSync.http(body);
  }
  @Post('data/oauth/start')
  @UseGuards(JwtAuthGuard)
  syncOAuthStart(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.dataSync.oauthStart(req.user.uid);
  }
  @Post('data/oauth/poll')
  @UseGuards(JwtAuthGuard)
  syncOAuthPoll(@Req() req: OwnerRequest, @Body() body: any) {
    this.owner(req);
    return this.dataSync.oauthPoll(
      req.user.uid,
      String(body?.id),
      body?.cancel === true,
    );
  }
  @Get('data/extras')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  syncExtras(@Req() req: OwnerRequest, @Query('kinds') kinds?: string) {
    this.owner(req);
    return this.dataSync.extras(req.user.uid, kinds);
  }

  @Get('data/catalog-counts')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  syncCatalogCounts(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.dataSync.catalogCounts(req.user.uid);
  }
  @Post('data/workspace/import')
  @UseGuards(JwtAuthGuard)
  syncWorkspace(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    const limitMiB = this.capacity.current.configImportMiB;
    const bytes =
      req.workbenchImportBytes ?? Buffer.byteLength(JSON.stringify(body) ?? '');
    if (bytes > limitMiB * MIB)
      throw new PayloadTooLargeException({
        code: 'WORKSPACE_IMPORT_TOO_LARGE',
        limitMiB,
        message: `Workspace import exceeds ${limitMiB} MiB`,
      });
    return this.dataSync.importWorkspace(req.user.uid, body);
  }
  @Get('events')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  events(@Req() req: OwnerRequest, @Res() res: Response) {
    this.owner(req);
    workbenchEvents.stream(
      req,
      res,
      req.user.uid,
      this.capacity.current.eventConnections,
    );
  }
  @Get('sessions/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  session(@Req() req: OwnerRequest, @Param('id') id:string, @Res() response:Response) {
    this.owner(req);
    workbenchSessions.connect(req.user.uid,id,response);
  }

  @Post('sessions/:id/reply')
  @UseGuards(JwtAuthGuard)
  sessionReply(@Req() req: OwnerRequest, @Param('id') id:string, @Body() body:SessionReply) {
    this.owner(req);
    return workbenchSessions.reply(req.user.uid,id,body);
  }

  @Post('tokens')
  @UseGuards(JwtAuthGuard)
  createToken(
    @Req() req: OwnerRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.owner(req);
    res.setHeader('Cache-Control', 'no-store');
    return this.service.createToken(req.user.uid, body);
  }
  @Post('tokens/:id/permissions')
  @UseGuards(JwtAuthGuard)
  updateTokenPermissions(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    this.owner(req);
    return this.service.updateTokenPermissions(req.user.uid, id, body);
  }
  @Post('tokens/:id/copy')
  @UseGuards(JwtAuthGuard)
  copyToken(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.service.copyToken(req.user.uid, id);
  }
  @Post('tokens/:id/delete')
  @UseGuards(JwtAuthGuard)
  deleteToken(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.service.deleteToken(req.user.uid, id);
  }
  @Post('proposals/:id/decision')
  @UseGuards(JwtAuthGuard)
  decide(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    this.owner(req);
    object(body);
    if (typeof body.approve !== 'boolean') throw new ForbiddenException();
    return this.service.decide(id, body.approve, req.user);
  }
  @Post('custom-prompt')
  @UseGuards(JwtAuthGuard)
  setCustomPrompt(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.service.setCustomPrompt(req.user.uid, body);
  }
  @Post('approval-policy')
  @UseGuards(JwtAuthGuard)
  approvalPolicy(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    object(body);
    if (typeof body.required !== 'boolean') throw new BadRequestException();
    return this.service.setApprovalPolicy(req.user.uid, body.required);
  }
  @Post('configs/load_test')
  @UseGuards(JwtAuthGuard)
  async saveLoadPlan(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    object(body);
    safeJSON(body);
    const change = {
      entity: 'load_test' as const, operation: 'create' as const, data: body,
      reason: 'Save load plan', idempotencyKey: randomUUID(),
    };
    const data = await this.domain.normalize(change, null, req.user.uid);
    const saved = await this.domain.execute(change, data, req.user);
    workbenchEvents.publish(req.user.uid, 'plans', saved.id);
    return saved;
  }

  @Get('configs/:kind')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async configs(
    @Req() req: OwnerRequest,
    @Param('kind') kind: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    this.owner(req);
    entity(kind);
    const pageSize =
      limit === undefined
        ? Math.min(100, this.capacity.current.configPageSize)
        : Number(limit);
    const start = offset === undefined ? 0 : Number(offset);
    if (
      (limit !== undefined && !/^\d+$/.test(limit)) ||
      (offset !== undefined && !/^\d+$/.test(offset)) ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > this.capacity.current.configPageSize ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(start + pageSize)
    )
      throw new BadRequestException('Invalid pagination');
    return this.domain.list(kind, req.user.uid, pageSize, start);
  }
  @Get('configs/:kind/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async configById(
    @Req() req: OwnerRequest,
    @Param('kind') kind: string,
    @Param('id') id: string,
  ) {
    this.owner(req);
    entity(kind);
    return this.domain.get(kind, id, req.user.uid);
  }
  @Get('site-settings')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  siteSettings(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.site.get();
  }

  @Post('site-settings')
  @UseGuards(JwtAuthGuard)
  saveSiteSettings(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.site.save(req.user.uid, body);
  }

  @Get('automation/notification-channels')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  notificationChannels(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.webhooks.channels(req.user.uid);
  }

  @Post('automation/notification-channels')
  @UseGuards(JwtAuthGuard)
  createNotificationChannel(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.webhooks.saveChannel(req.user.uid, body);
  }

  @Post('automation/notification-channels/:id')
  @UseGuards(JwtAuthGuard)
  updateNotificationChannel(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    this.owner(req);
    return this.webhooks.saveChannel(req.user.uid, body, id);
  }

  @Post('automation/notification-channels/:id/delete')
  @UseGuards(JwtAuthGuard)
  deleteNotificationChannel(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.webhooks.deleteChannel(req.user.uid, id);
  }

  @Post('automation/notification-channels/:id/test')
  @UseGuards(JwtAuthGuard)
  testNotificationChannel(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.webhooks.test(req.user.uid, id);
  }

  @Post('automation/webhook/notify')
  @UseGuards(JwtAuthGuard)
  notifyWebhook(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.webhooks.manual(req.user.uid, body);
  }

  @Get('automation/schedules')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  schedules(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.automation.schedules(req.user.uid);
  }

  @Get('execution/load')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  listLoadTests(@Req() req: OwnerRequest, @Query('cursor') cursor?: unknown) {
    this.owner(req);
    return this.loadTests.list(req.user.uid, cursor);
  }

  @Post('execution/load')
  @HttpCode(202)
  @CapacityRate('relayRequests')
  @UseGuards(JwtAuthGuard)
  startLoadTest(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.loadTests.start(req.user.uid, body);
  }

  @Get('execution/load/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  loadTest(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.loadTests.detail(req.user.uid, id);
  }

  @Post('execution/load/:id/stop')
  @UseGuards(JwtAuthGuard)
  stopLoadTest(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.loadTests.stop(req.user.uid, id);
  }

  @Post('execution/load/:id/delete')
  @UseGuards(JwtAuthGuard)
  deleteLoadTest(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.loadTests.remove(req.user.uid, id);
  }

  @Post('execution/socket')
  @CapacityRate('relayRequests')
  @UseGuards(JwtAuthGuard)
  openSocket(@Req() req: OwnerRequest, @Body() body: unknown, @Res() res: Response) {
    this.owner(req);
    this.sockets.open(req.user.uid, body, res);
  }

  @Post('execution/socket/:id/send')
  @CapacityRate('relayRequests')
  @UseGuards(JwtAuthGuard)
  sendSocket(@Req() req: OwnerRequest, @Param('id') id: string, @Body() body: unknown) {
    this.owner(req);
    return this.sockets.send(req.user.uid, id, body);
  }

  @Post('execution/scripts')
  @HttpCode(200)
  @CapacityRate('relayRequests')
  @UseGuards(JwtAuthGuard)
  async executeScript(
    @Req() req: OwnerRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ) {
    this.owner(req);
    const cancel = new AbortController();
    const disconnect = () => cancel.abort();
    res.once('close', disconnect);
    try {
      return await runWorkbenchScript(body,this.capacity,cancel.signal,scriptTables(this.tablePrisma,req.user.uid,'workspace'));
    } finally {
      res.off('close', disconnect);
    }
  }

  @Get('automation/runs')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  runs(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.automation.runs(req.user.uid);
  }

  @Post('automation/runs')
  @HttpCode(202)
  @UseGuards(JwtAuthGuard)
  enqueueRun(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.automation.enqueue(req.user.uid, body);
  }

  @Post('automation/runs/:id/control')
  @UseGuards(JwtAuthGuard)
  controlRun(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    this.owner(req);
    object(body);
    return this.automation.control(req.user.uid, id, body.action, body.choice);
  }

  @Get('automation/reports')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  reports(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.automation.reports(req.user.uid);
  }

  @Get('automation/reports/:id')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  automationReport(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Query('summary') summary: unknown,
    @Query('after') after?: string,
  ) {
    this.owner(req);
    const offset = after === undefined ? undefined : Number(after);
    if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))
      throw new BadRequestException('Invalid report step offset');
    return offset === undefined
      ? this.automation.report(req.user.uid, id, summary === '1')
      : this.automation.report(req.user.uid, id, summary === '1', offset);
  }

  @Post('automation/reports/:id/delete')
  @UseGuards(JwtAuthGuard)
  deleteReport(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.automation.deleteReport(req.user.uid, id);
  }

  @Post('automation/schedules')
  @UseGuards(JwtAuthGuard)
  createSchedule(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.automation.save(req.user.uid, body);
  }

  @Post('automation/schedules/:id')
  @UseGuards(JwtAuthGuard)
  updateSchedule(
    @Req() req: OwnerRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    this.owner(req);
    return this.automation.save(req.user.uid, body, id);
  }

  @Post('automation/plan-cases')
  @UseGuards(JwtAuthGuard)
  changePlanCases(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.automation.changeCaseMembership(req.user.uid, body);
  }

  @Post('automation/plans/:id/delete')
  @UseGuards(JwtAuthGuard)
  deleteAutomationPlan(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.domain.deleteAutomationPlan(id, req.user.uid);
  }
}
