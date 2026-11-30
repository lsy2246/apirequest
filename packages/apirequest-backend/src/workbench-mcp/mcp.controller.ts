import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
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
import { entity, object } from './contract';
import { WorkbenchAutomationService } from './automation.service';
import { McpDomainService } from './domain.service';
import { workbenchEvents } from '../workbench-events';
import { WorkbenchDataSyncService } from './data-sync.service';
import { WorkspaceIndexService } from './workspace-index.service';
import { AutomationWebhookService } from './automation-webhook.service';
import { SiteSettingsService } from 'src/site-settings/site-settings.service';
import { WorkbenchRequestCasesService } from './request-cases.service';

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
  @Get('state')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  async state(
    @Req() req: OwnerRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.owner(req);
    res.setHeader('Cache-Control', 'no-store');
    return this.service.state(req.user.uid);
  }
  @Get('request-cases/all')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  allRequestCases(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.requestCases.all(req.user.uid);
  }
  @Post('request-cases/catalog')
  @CapacityRate('batchReads')
  @UseGuards(JwtAuthGuard)
  requestCaseCatalog(
    @Req() req: OwnerRequest,
    @Body() body: { selectedRequestIDs?: unknown },
  ) {
    this.owner(req);
    return this.requestCases.catalog(
      req.user.uid,
      body?.selectedRequestIDs ?? [],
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
  @Post('access')
  @UseGuards(JwtAuthGuard)
  access(
    @Req() req: OwnerRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.owner(req);
    object(body);
    if (typeof body.enabled !== 'boolean') throw new ForbiddenException();
    res.setHeader('Cache-Control', 'no-store');
    return this.service.setAccess(req.user.uid, body.enabled);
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
  @Post('approval-policy')
  @UseGuards(JwtAuthGuard)
  approvalPolicy(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    object(body);
    if (typeof body.required !== 'boolean') throw new BadRequestException();
    return this.service.setApprovalPolicy(req.user.uid, body.required);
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

  @Get('automation/webhook')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  webhook(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.webhooks.get(req.user.uid);
  }

  @Post('automation/webhook')
  @UseGuards(JwtAuthGuard)
  saveWebhook(@Req() req: OwnerRequest, @Body() body: unknown) {
    this.owner(req);
    return this.webhooks.save(req.user.uid, body);
  }

  @Post('automation/webhook/test')
  @UseGuards(JwtAuthGuard)
  testWebhook(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.webhooks.test(req.user.uid);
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

  @Get('automation/runs')
  @CapacityRate('workspaceReads')
  @UseGuards(JwtAuthGuard)
  runs(@Req() req: OwnerRequest) {
    this.owner(req);
    return this.automation.runs(req.user.uid);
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

  @Post('automation/plans/:id/delete')
  @UseGuards(JwtAuthGuard)
  deleteAutomationPlan(@Req() req: OwnerRequest, @Param('id') id: string) {
    this.owner(req);
    return this.domain.deleteAutomationPlan(id, req.user.uid);
  }

  @Post('tool')
  @CapacityRate('externalMcp')
  async tool(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.local(req);
    object(body);
    res.setHeader('Cache-Control', 'no-store');
    const token = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : '';
    const auth = await this.service.authorize(token);
    return this.service.tool(String(body.name), body.arguments ?? {}, auth);
  }
}
