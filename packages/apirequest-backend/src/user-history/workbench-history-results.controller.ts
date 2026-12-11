import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { basename, dirname, resolve } from 'node:path';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { LOCAL_WORKSPACE_UID } from '../auth/local-workspace/policy';
import { ThrottlerBehindProxyGuard } from '../guards/throttler-behind-proxy.guard';
import { WorkbenchHistoryResultsService } from './workbench-history-results.service';
import { InfraConfigService } from '../infra-config/infra-config.service';
import { PubSubService } from '../pubsub/pubsub.service';
import { InfraConfigEnum } from '../types/InfraConfig';
import { ServiceStatus } from '../infra-config/helper';
import { CapacityService, KIB } from 'src/capacity/capacity.service';

type AuthRequest = Request & { user: { uid: string } };

@Controller({ path: 'workbench-history-results', version: '1' })
@UseGuards(ThrottlerBehindProxyGuard, JwtAuthGuard)
export class WorkbenchHistoryResultsController {
  constructor(
    private readonly results: WorkbenchHistoryResultsService,
    private readonly infraConfig: InfraConfigService,
    private readonly pubsub: PubSubService,
    private readonly capacity: CapacityService,
  ) {}

  private owner(request: AuthRequest) {
    if (request.user.uid !== LOCAL_WORKSPACE_UID)
      throw new ForbiddenException();
    return request.user.uid;
  }

  @Post('recording/enable')
  async enableRecording(@Req() request: AuthRequest) {
    this.owner(request);
    await this.infraConfig.enableHistory();
    await this.pubsub.publish(
      `infra_config/${InfraConfigEnum.USER_HISTORY_STORE_ENABLED}/updated`,
      ServiceStatus.ENABLE,
    );
    return { enabled: true };
  }

  @Get('policy')
  @Header('Cache-Control', 'no-store')
  policy(@Req() request: AuthRequest) {
    return this.results.policy(this.owner(request));
  }

  @Put('policy')
  setPolicy(
    @Req() request: AuthRequest,
    @Body() body: Parameters<WorkbenchHistoryResultsService['setPolicy']>[1],
  ) {
    return this.results.setPolicy(this.owner(request), body);
  }

  @Post('cleanup/preview')
  preview(
    @Req() request: AuthRequest,
    @Body() body: Parameters<WorkbenchHistoryResultsService['cleanup']>[1],
  ) {
    return this.results.cleanup(this.owner(request), body, true);
  }

  @Post('cleanup')
  cleanup(
    @Req() request: AuthRequest,
    @Body() body: Parameters<WorkbenchHistoryResultsService['cleanup']>[1],
  ) {
    return this.results.cleanup(this.owner(request), body, false);
  }

  @Get('entries')
  @Header('Cache-Control', 'private, no-store')
  entries(
    @Req() request: AuthRequest,
    @Query('beforeID') beforeID?: string,
    @Query('beforeTime') beforeTime?: string,
    @Query('search') search?: string,
    @Query('starred') starred?: string,
  ) {
    return this.results.historyPage(this.owner(request), {
      beforeID,
      beforeTime,
      search,
      starred: starred === '1',
    });
  }

  @Get('entries/:historyId')
  @Header('Cache-Control', 'private, no-store')
  entry(@Req() request: AuthRequest, @Param('historyId') historyId: string) {
    return this.results.historyEntry(this.owner(request), historyId);
  }

  @Get(':historyId')
  @Header('Cache-Control', 'no-store')
  async detail(@Req() request: AuthRequest, @Param('historyId') historyId: string) {
    const result = await this.results.detail(this.owner(request), historyId);
    return result.state === 'saved'
      ? { ...result, previewLimitKiB: this.capacity.current.responsePreviewKiB }
      : result;
  }

  @Put(':historyId')
  save(@Req() request: AuthRequest, @Param('historyId') historyId: string) {
    return this.results.save(this.owner(request), historyId, request);
  }

  @Post(':historyId/attachments')
  attach(
    @Req() request: AuthRequest,
    @Param('historyId') historyId: string,
    @Body('url') url: unknown,
  ) {
    return this.results.attach(this.owner(request), historyId, url);
  }

  @Get(':historyId/body')
  body(
    @Req() request: AuthRequest,
    @Param('historyId') historyId: string,
    @Query('download') download: string | undefined,
    @Res() response: Response,
  ) {
    return this.sendFile(request, response, historyId, download);
  }

  @Get(':historyId/attachments/:fileId')
  attachment(
    @Req() request: AuthRequest,
    @Param('historyId') historyId: string,
    @Param('fileId') fileId: string,
    @Query('download') download: string | undefined,
    @Res() response: Response,
  ) {
    return this.sendFile(request, response, historyId, download, fileId);
  }

  private async sendFile(
    request: AuthRequest,
    response: Response,
    historyId: string,
    download?: string,
    fileId?: string,
  ) {
    const file = await this.results.body(
      this.owner(request),
      historyId,
      fileId,
    );
    const limitKiB = this.capacity.current.responsePreviewKiB;
    if (download !== '1' && !fileId && file.size > BigInt(limitKiB * KIB))
      throw new PayloadTooLargeException({
        code: 'HISTORY_PREVIEW_TOO_LARGE',
        limitKiB,
        message: 'This history response exceeds the preview limit. Download the full body.',
      });
    const media = /^(image|video)\//.test(file.contentType);
    if (download === '1') response.attachment(file.name);
    response.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Content-Type':
        download === '1'
          ? 'application/octet-stream'
          : media
            ? file.contentType
            : 'text/plain; charset=utf-8',
    });
    if (file.path)
      return response.sendFile(basename(file.path), {
        root: resolve(dirname(file.path)),
      });
    return response.send(file.text);
  }
}
