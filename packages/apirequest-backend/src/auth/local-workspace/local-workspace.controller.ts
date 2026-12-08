import { Body } from '@nestjs/common';
import { CapacityRate, CapacityService, MIB } from 'src/capacity/capacity.service';
import { AdoptLocalCollectionsDto } from './adopt-collections.dto';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { LOCAL_WORKSPACE_UID } from './policy';
import {
  BadRequestException,
  PayloadTooLargeException,
  Controller,
  Post,
  Req,
  Res,
  ForbiddenException,
  NotAcceptableException,
  UseGuards,
} from '@nestjs/common';
import { UserHistoryService } from 'src/user-history/user-history.service';
import { WorkbenchHistoryResultsService } from 'src/user-history/workbench-history-results.service';
import { InfraConfigService } from 'src/infra-config/infra-config.service';
import { ServiceStatus } from 'src/infra-config/helper';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { ThrottlerBehindProxyGuard } from 'src/guards/throttler-behind-proxy.guard';
import { assertLocalWorkspaceRequest, getLocalWorkspaceConfig } from './policy';
import { LocalWorkspaceService } from './local-workspace.service';
import { RELAY_CONTENT_TYPE, relayLocalRequest, withLocalRelayResponse } from './local-relay';
import type { WorkbenchRequestInput } from '@apirequest/runner';
import { executeScriptInWorker, prepareInWorker } from 'src/workbench-mcp/script-execution';

type HistoryInput = { protocol?: string; request?: unknown; requestID?: string };
type ResponseMetadata = { status: number; statusText: string; headers: Record<string, string> };

@Controller({ path: 'auth', version: '1' })
@UseGuards(ThrottlerBehindProxyGuard)
export class LocalWorkspaceController {
  constructor(
    private readonly config: ConfigService,
    private readonly workspace: LocalWorkspaceService,
    private readonly capacity: CapacityService,
    private readonly history: UserHistoryService,
    private readonly historyResults: WorkbenchHistoryResultsService,
    private readonly infra: InfraConfigService,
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

  @Post('local-execute')
  @CapacityRate('relayRequests')
  @UseGuards(JwtAuthGuard)
  async execute(
    @Req() request: Request & { user: { uid: string } },
    @Res({ passthrough: true }) response: Response,
    @Body() body: WorkbenchRequestInput & {
      history?: HistoryInput;
      origin?: string;
      relayOptions?: { timeout?: number; followRedirects?: boolean; security?: unknown; proxy?: unknown };
    },
  ) {
    const config = getLocalWorkspaceConfig(this.config);
    assertLocalWorkspaceRequest(request, config);
    if (request.user.uid !== LOCAL_WORKSPACE_UID ||
      request.headers['x-workbench-local'] !== '1' || !request.is('application/json'))
      throw new ForbiddenException();
    if (!body?.draft || !Array.isArray(body.envs?.global) || !Array.isArray(body.envs?.selected) ||
      !Array.isArray(body.ancestorPre) || !Array.isArray(body.ancestorPost) || !Array.isArray(body.variables) ||
      [...body.ancestorPre, ...body.ancestorPost].some((value) => typeof value !== 'string'))
      throw new BadRequestException('Invalid scripted request');

    response.status(200).setHeader('Cache-Control', 'no-store');
    const cancel = new AbortController();
    const disconnect = () => cancel.abort();
    response.once('close', disconnect);
    const started = Date.now();
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(this.capacity.current.relayTimeoutSeconds * 1000)]);
    try {
      const prepared = await prepareInWorker(body, signal, this.capacity.current.relayConcurrency);
      if (prepared._tag === 'Left') return { scriptError: prepared.left };
      const current = prepared.right;
      const options = new URL(current.relay.url).origin === body.origin
        ? body.relayOptions
        : undefined;
      const upstream = await withLocalRelayResponse(
        { ...options, ...current.relay },
        this.capacity.current, signal,
        async (result) => {
          const chunks: Buffer[] = [];
          let length = 0;
          if (result.body) for await (const chunk of result.body) {
            length += chunk.byteLength;
            if (length > this.capacity.current.relayBodyMiB * MIB)
              throw new PayloadTooLargeException('Scripted response exceeds the workbench body limit');
            chunks.push(Buffer.from(chunk));
          }
          return {
            status: result.status, statusText: result.statusText,
            headers: Object.fromEntries(result.headers), body: Buffer.concat(chunks, length),
          };
        },
        config.origins[0], this.config.get<string>('APIREQUEST_TLS_CERT'),
      );
      const duration = Date.now() - started;
      if (body.history) {
        const bytes = async function* () { yield upstream.body; };
        void this.archiveHistory(request.user.uid, body.history, upstream, bytes(), duration).catch(() => {});
      }
      const headers = Object.entries(upstream.headers).map(([key, value]) => ({ key, value }));
      const text = upstream.body.toString('utf8');
      let value: unknown = text;
      if (current.post) {
        try { value = JSON.parse(text); } catch {}
      }
      const tests = current.post
        ? await executeScriptInWorker({
            stage: 'after', script: current.post, cookies: null, envs: current.envs, request: current.request,
            response: { status: upstream.status, statusText: upstream.statusText, headers, body: value, responseTime: duration },
          }, signal, this.capacity.current.relayConcurrency)
        : undefined;
      return {
        status: upstream.status, statusText: upstream.statusText, headers, duration,
        body: upstream.body.toString('base64'),
        envs: current.envs, requestVariables: current.request.requestVariables,
        consoleEntries: current.consoleEntries, tests,
      };
    } finally {
      response.off('close', disconnect);
    }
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

    const started = Date.now();
    const history = (body as { history?: unknown } | null)?.history;
    const archive = history && typeof history === 'object'
      ? (history as { protocol?: string; request?: unknown; requestID?: string })
      : undefined;
    response.setHeader('Cache-Control', 'no-store');
    response.status(200);
    return relayLocalRequest(
      body,
      response,
      this.capacity.current,
      config.origins[0],
      this.config.get<string>('APIREQUEST_TLS_CERT'),
      archive ? (metadata, bytes) =>
        this.archiveHistory(request.user.uid, archive, metadata, bytes, Date.now() - started) : undefined,
    );
  }
  private async archiveHistory(
    uid: string, archive: HistoryInput, metadata: ResponseMetadata,
    bytes: AsyncIterable<Uint8Array>, duration: number,
  ) {
    if (archive.protocol !== 'REST' && archive.protocol !== 'GQL') return;
    if (!archive.request || typeof archive.request !== 'object') return;
    const enabled = await this.infra.isUserHistoryEnabled();
    if (enabled._tag === 'Left' || enabled.right.value !== ServiceStatus.ENABLE) return;
    const entry = await this.history.createUserHistory(
      uid, JSON.stringify(archive.request),
      JSON.stringify({ statusCode: metadata.status, duration }), archive.protocol,
    );
    if (entry._tag === 'Left' || !(await this.historyResults.policy(uid)).enabled) return;
    async function* snapshot() {
      yield Buffer.from(JSON.stringify({
        statusCode: metadata.status, statusText: metadata.statusText, duration,
        headers: Object.entries(metadata.headers).map(([key, value]) => ({ key, value })),
        contentType: metadata.headers['content-type'] ?? 'application/octet-stream',
        requestId: typeof archive.requestID === 'string' ? archive.requestID : undefined,
      }) + '\n');
      yield* bytes;
    }
    await this.historyResults.saveStream(uid, entry.right.id, snapshot());
  }

}
