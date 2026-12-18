import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CapacityService, MIB } from 'src/capacity/capacity.service';
import { withLocalRelayResponse } from './local-relay';
import { getLocalWorkspaceConfig } from './policy';
import type { WorkbenchRequestInput } from '@apirequest/runner';
import { executeScriptInWorker, prepareInWorker } from 'src/workbench-mcp/script-execution';

export type ScriptedRequest = WorkbenchRequestInput & {
  origin?: string;
  relayOptions?: { timeout?: number; followRedirects?: boolean; security?: unknown; proxy?: unknown };
};

export async function runScriptedRequest(
  body: ScriptedRequest,
  capacity: CapacityService,
  config: ConfigService,
  cancel: AbortSignal,
  archive?: (
    upstream: { status: number; statusText: string; headers: Record<string, string>; body: Buffer },
    duration: number,
  ) => void,
) {
  if (
    !body?.draft ||
    !Array.isArray(body.envs?.global) ||
    !Array.isArray(body.envs?.selected) ||
    !Array.isArray(body.ancestorPre) ||
    !Array.isArray(body.ancestorPost) ||
    !Array.isArray(body.variables) ||
    [...body.ancestorPre, ...body.ancestorPost].some((value) => typeof value !== 'string')
  )
    throw new BadRequestException('Invalid scripted request');

  const started = Date.now();
  const limits = capacity.current;
  const scriptSignal = () => AbortSignal.any([cancel, AbortSignal.timeout(limits.executionTimeoutMs)]);
  const prepared = await prepareInWorker(body, scriptSignal(), limits.relayConcurrency);
  if (prepared._tag === 'Left') return { scriptError: prepared.left };
  const current = prepared.right;
  const options = new URL(current.relay.url).origin === body.origin ? body.relayOptions : undefined;
  const upstream = await withLocalRelayResponse(
    { ...options, ...current.relay },
    limits,
    cancel,
    async (result) => {
      const chunks: Buffer[] = [];
      let length = 0;
      if (result.body)
        for await (const chunk of result.body) {
          length += chunk.byteLength;
          if (length > limits.scriptedResponseMiB * MIB)
            throw new PayloadTooLargeException(`脚本响应超过 ${limits.scriptedResponseMiB} MiB，请在「限制与容量」调整脚本响应大小`);
          chunks.push(Buffer.from(chunk));
        }
      return {
        status: result.status,
        statusText: result.statusText,
        headers: Object.fromEntries(result.headers),
        body: Buffer.concat(chunks, length),
      };
    },
    getLocalWorkspaceConfig(config).origins[0],
    config.get<string>('APIREQUEST_TLS_CERT'),
  );
  const duration = Date.now() - started;
  archive?.(upstream, duration);
  const headers = Object.entries(upstream.headers).map(([key, value]) => ({ key, value }));
  const text = upstream.body.toString('utf8');
  let value: unknown = text;
  if (current.post) {
    try {
      value = JSON.parse(text);
    } catch {}
  }
  const tests = current.post
    ? await executeScriptInWorker(
        {
          stage: 'after',
          script: current.post,
          cookies: null,
          envs: current.envs,
          request: current.request,
          response: {
            status: upstream.status,
            statusText: upstream.statusText,
            headers,
            body: value,
            responseTime: duration,
          },
        },
        scriptSignal(),
        limits.relayConcurrency,
      )
    : undefined;
  return {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
    duration,
    body: upstream.body.toString('base64'),
    envs: tests?._tag === 'Right' ? tests.right.envs : current.envs,
    requestVariables: current.request.requestVariables,
    consoleEntries: current.consoleEntries,
    tests,
  };
}
