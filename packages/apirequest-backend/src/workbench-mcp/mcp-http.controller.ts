import {
  All,
  Controller,
  HttpException,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { controlResources, type McpPermission } from '@apirequest/data';
import type { Request, Response } from 'express';
import { assertLocalWorkspaceRequest } from 'src/auth/local-workspace/policy';
import { CapacityRate, capacityLimit } from 'src/capacity/capacity.service';
import { ExecutionQueue } from 'src/capacity/execution-queue';
import { ThrottlerBehindProxyGuard } from 'src/guards/throttler-behind-proxy.guard';
import { MCP_PATH, getMcpConfig } from './mcp-endpoint';
import { WorkbenchMcpService } from './mcp.service';
import catalog from './workbench-tools.json';

const version = '2025-11-25';
const guide = {
  uri: 'apirequest://guide',
  name: 'Workbench operating guide',
  mimeType: 'text/plain',
};
const prompt = {
  name: 'manage-workbench',
  description: 'Learn how to manage the API workbench safely.',
};
type Auth = Awaited<ReturnType<WorkbenchMcpService['authorize']>>;
type Params = Record<string, unknown>;
const record = (value: unknown): value is Params =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const failure = (code: number, message: string) => ({
  error: { code, message },
});

function scopedTools(permissions: McpPermission[]) {
  const records = permissions.filter(
    (p) => !controlResources.some((r) => r === p.resource),
  );
  const readable = records.map((p) => p.resource);
  const writable = records
    .filter((p) => p.access === 'write' || p.access === 'full')
    .map((p) => p.resource);
  return catalog
    .filter(({ name }) => {
      switch (name) {
        case 'workbench_state':
          return permissions.some((p) => p.resource === 'workspace');
        case 'workbench_change_status':
          return permissions.some((p) => p.access !== 'read');
        case 'workbench_task':
        case 'workbench_cancel':
          return permissions.some(
            (p) => p.access === 'execute' || p.access === 'full',
          );
        case 'workbench_propose_change':
          return writable.length > 0;
        case 'workbench_list':
        case 'workbench_get':
          return readable.length > 0;
        default:
          return true;
      }
    })
    .map((tool) => {
      if (!tool.inputSchema.properties.items?.items.properties.entity) return tool;
      const scoped = structuredClone(tool);
      scoped.inputSchema.properties.items.items.properties.entity.enum =
        tool.name === 'workbench_propose_change' ? writable : readable;
      return scoped;
    });
}

// Stateless Streamable HTTP. Each POST authenticates independently, including discovery.
@Controller({ path: MCP_PATH, version: VERSION_NEUTRAL })
@UseGuards(ThrottlerBehindProxyGuard)
export class McpHttpController {
  private readonly queue = new ExecutionQueue();

  constructor(
    private readonly service: WorkbenchMcpService,
    private readonly config: ConfigService,
  ) {}

  @All()
  @CapacityRate('externalMcp')
  async handle(@Req() req: Request, @Res() res: Response) {
    res.set('Cache-Control', 'no-store');
    const { policy } = getMcpConfig(this.config);
    assertLocalWorkspaceRequest(req, policy, false);
    if (req.method !== 'POST')
      return res.set('Allow', 'POST').status(405).end();

    let auth: Auth;
    try {
      auth = await this.service.authorize(
        /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '',
      );
    } catch (error) {
      if (error instanceof UnauthorizedException)
        res.set('WWW-Authenticate', 'Bearer');
      throw error;
    }
    if (!req.is('application/json')) return res.status(415).end();
    if (!req.accepts('application/json') || !req.accepts('text/event-stream'))
      return res.status(406).end();
    const protocol = req.get('MCP-Protocol-Version');
    if (protocol !== undefined && protocol !== version)
      return res.status(400).end();

    const body: unknown = req.body;
    const invalid = () =>
      res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        ...failure(-32600, 'Invalid Request'),
      });
    if (!record(body) || body.jsonrpc !== '2.0') return invalid();
    const { id, method, params = {} } = body;
    const validID = typeof id === 'string' || Number.isSafeInteger(id);
    if (
      method === undefined &&
      validID &&
      (record(body.result) || record(body.error))
    )
      return res.status(202).end();
    if (typeof method !== 'string' || 'result' in body || 'error' in body)
      return invalid();
    if (id === undefined && method.startsWith('notifications/'))
      return res.status(202).end();
    if (!validID) return invalid();

    const reply = (payload: object) => {
      if (!res.destroyed && !res.writableEnded)
        res.status(200).json({ jsonrpc: '2.0', id, ...payload });
    };
    if (!record(params)) return reply(failure(-32602, 'Invalid params'));

    if (res.destroyed) return;
    const abort = new AbortController();
    const close = () => abort.abort();
    res.once('close', close);
    const timer = setTimeout(() => {
      abort.abort();
      reply(
        failure(
          -32000,
          'MCP request timed out. Check proposal status before retrying.',
        ),
      );
    }, capacityLimit('mcpBridgeTimeoutMs'));
    try {
      const release = await this.queue.acquire(
        capacityLimit('mcpBridgeConcurrency'),
        abort.signal,
      );
      try {
        abort.signal.throwIfAborted();
        reply(await this.dispatch(method, params, auth, abort.signal));
      } finally {
        release();
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        if (error instanceof UnauthorizedException) throw error;
        reply(failure(-32603, 'Internal error'));
      }
    } finally {
      clearTimeout(timer);
      res.off('close', close);
    }
  }

  private async dispatch(method: string, params: Params, auth: Auth, signal: AbortSignal) {
    switch (method) {
      case 'initialize':
        if (typeof params.protocolVersion !== 'string')
          return failure(-32602, 'Missing protocol version');
        return {
          result: {
            protocolVersion: version,
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: { name: 'apirequest-workbench', version: '1.0.0' },
            instructions: await this.service.instructions(auth.uid),
          },
        };
      case 'ping':
        return { result: {} };
      case 'tools/list':
        return { result: { tools: scopedTools(auth.permissions) } };
      case 'resources/list':
        return { result: { resources: [guide] } };
      case 'resources/templates/list':
        return { result: { resourceTemplates: [] } };
      case 'resources/read':
        if (params.uri !== guide.uri)
          return failure(-32002, 'Resource not found');
        return {
          result: {
            contents: [
              {
                uri: guide.uri,
                mimeType: guide.mimeType,
                text: await this.service.instructions(auth.uid),
              },
            ],
          },
        };
      case 'prompts/list':
        return { result: { prompts: [prompt] } };
      case 'prompts/get':
        if (params.name !== prompt.name)
          return failure(-32602, 'Unknown prompt');
        return {
          result: {
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: await this.service.instructions(auth.uid),
                },
              },
            ],
          },
        };
      case 'tools/call': {
        const { name, arguments: args = {} } = params;
        if (typeof name !== 'string' || !catalog.some((t) => t.name === name))
          return failure(-32602, 'Unknown tool');
        if (!record(args))
          return failure(-32602, 'Tool arguments must be an object');
        try {
          const value = await this.service.tool(name, args, auth, signal);
          return {
            result: {
              content: [{ type: 'text', text: JSON.stringify(value) }],
              isError: false,
            },
          };
        } catch (error) {
          if (error instanceof UnauthorizedException) throw error;
          const text =
            error instanceof HttpException &&
            (error.getStatus() < 500 ||
              error instanceof ServiceUnavailableException)
              ? error.message.slice(0, 2000)
              : 'Tool execution failed';
          return {
            result: { content: [{ type: 'text', text }], isError: true },
          };
        }
      }
      default:
        return failure(-32601, 'Method not found');
    }
  }
}
