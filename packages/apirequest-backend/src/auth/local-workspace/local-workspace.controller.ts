import { Body } from '@nestjs/common';
import { CapacityRate, CapacityService } from 'src/capacity/capacity.service';
import { AdoptLocalCollectionsDto } from './adopt-collections.dto';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { LOCAL_WORKSPACE_UID } from './policy';
import {
  Controller,
  Post,
  Req,
  Res,
  ForbiddenException,
  NotAcceptableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { ThrottlerBehindProxyGuard } from 'src/guards/throttler-behind-proxy.guard';
import { assertLocalWorkspaceRequest, getLocalWorkspaceConfig } from './policy';
import { LocalWorkspaceService } from './local-workspace.service';
import { RELAY_CONTENT_TYPE, relayLocalRequest } from './local-relay';

@Controller({ path: 'auth', version: '1' })
@UseGuards(ThrottlerBehindProxyGuard)
export class LocalWorkspaceController {
  constructor(
    private readonly config: ConfigService,
    private readonly workspace: LocalWorkspaceService,
    private readonly capacity: CapacityService,
  ) {}

  @Post('local-collections')
  @UseGuards(JwtAuthGuard)
  async adopt(
    @Req() request: Request & { user: { uid: string } },
    @Body() body: AdoptLocalCollectionsDto,
  ) {
    const config = getLocalWorkspaceConfig(this.config);
    assertLocalWorkspaceRequest(request, config);
    if (
      request.user.uid !== LOCAL_WORKSPACE_UID ||
      request.headers['x-workbench-local'] !== '1'
    )
      throw new ForbiddenException();
    this.capacity.checkCollectionSize(body.collectionsJSON);
    return this.workspace.adoptCollections(
      body.collectionsJSON,
      body.collectionType,
    );
  }

  @Post('local-relay')
  @CapacityRate('relayRequests')
  @UseGuards(JwtAuthGuard)
  async relay(
    @Req() request: Request & { user: { uid: string } },
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    const config = getLocalWorkspaceConfig(this.config);
    assertLocalWorkspaceRequest(request, config);
    if (
      request.user.uid !== LOCAL_WORKSPACE_UID ||
      request.headers['x-workbench-local'] !== '1' ||
      !request.is('application/json')
    )
      throw new ForbiddenException();

    if (request.headers.accept !== RELAY_CONTENT_TYPE)
      throw new NotAcceptableException(`Accept must be ${RELAY_CONTENT_TYPE}`);

    response.setHeader('Cache-Control', 'no-store');
    response.status(200);
    return relayLocalRequest(
      body,
      response,
      this.capacity.current,
      config.origins[0],
      this.config.get<string>('APIREQUEST_TLS_CERT'),
    );
  }
}
