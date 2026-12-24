import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ExecutionQueue } from 'src/capacity/execution-queue';
import { MIB, type RelayCapacity } from 'src/capacity/capacity.service';
import type { Response } from 'express';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readFileSync } from 'node:fs';
import { fetch, type Dispatcher } from 'undici';
import { createLocalRelayDispatcher } from './local-relay-settings';

export const RELAY_CONTENT_TYPE = 'application/x-workbench-relay';

const blockedMethods = new Set(['CONNECT', 'TRACE', 'TRACK']);
const httpToken = /^[!#$%&'*+.^_\x60|~0-9a-z-]+$/i;
const framingHeaders = [
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];
const requests = new ExecutionQueue();

export async function relayLocalRequest(
  input: unknown,
  response: Response,
  capacity: RelayCapacity,
  ownOrigin?: string,
  ownCertificatePath?: string,
  archive?: (metadata: { status: number; statusText: string; headers: Record<string, string> }, body: AsyncIterable<Uint8Array>) => Promise<void>,
) {
  const cancel = new AbortController();
  const disconnect = () => cancel.abort();
  response.once('close', disconnect);
  if (response.destroyed) disconnect();
  try {
    return await withLocalRelayResponse(input, capacity, cancel.signal, async (upstream) => {
      const metadata = {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: Object.fromEntries(upstream.headers),
      };
      response.type(RELAY_CONTENT_TYPE);
      response.write(JSON.stringify(metadata) + '\n');
      if (!archive) {
        if (upstream.body) await pipeline(upstream.body, response);
        else response.end();
        return;
      }
      const copy = new PassThrough();
      copy.on('error', () => {});
      void archive(metadata, copy).catch(() => {}).finally(() => copy.destroy());
      async function* relayBody() {
        try {
          for await (const bytes of upstream.body ?? []) {
            if (!copy.destroyed) await new Promise<void>((resolve) => copy.write(bytes, () => resolve()));
            yield bytes;
          }
          copy.end();
        } finally {
          if (!copy.writableEnded) copy.destroy(new Error("Incomplete relay response"));
        }
      }
      await pipeline(Readable.from(relayBody()), response);
    }, ownOrigin, ownCertificatePath);
  } catch (error) {
    if (!response.headersSent && !response.destroyed) throw error;
    response.destroy();
  } finally {
    response.off('close', disconnect);
  }
}

export async function withLocalRelayResponse<T>(
  input: unknown,
  capacity: RelayCapacity,
  callerSignal: AbortSignal,
  handle: (upstream: Awaited<ReturnType<typeof fetch>>, started: number) => Promise<T>,
  ownOrigin?: string,
  ownCertificatePath?: string,
): Promise<T> {
  const maxBytes = capacity.relayBodyMiB ? capacity.relayBodyMiB * MIB : Infinity;
  const tooLarge = () => new PayloadTooLargeException({
    code: 'RELAY_BODY_TOO_LARGE',
    limitMiB: capacity.relayBodyMiB,
    message: `Request body exceeds ${capacity.relayBodyMiB} MiB`,
  });
  if (!input || typeof input !== 'object') throw new BadRequestException();
  const {
    url,
    method,
    headers,
    data,
    timeout,
    followRedirects,
    security,
    proxy,
  } = input as Record<string, unknown>;
  let target: URL;
  try {
    if (typeof url !== 'string') throw new Error();
    target = new URL(url);
  } catch {
    throw new BadRequestException('Invalid target URL');
  }
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    typeof method !== 'string' ||
    !httpToken.test(method) ||
    blockedMethods.has(method.toUpperCase()) ||
    (data !== undefined && typeof data !== 'string')
  )
    throw new BadRequestException('Invalid HTTP request');
  if (typeof data === 'string' && data.length > 4 * Math.ceil(maxBytes / 3))
    throw tooLarge();

  const body =
    typeof data === 'string' ? Buffer.from(data, 'base64') : undefined;
  if (body && body.byteLength > maxBytes)
    throw tooLarge();
  const requestHeaders = new Headers();
  if (headers !== undefined) {
    if (!headers || typeof headers !== 'object' || Array.isArray(headers))
      throw new BadRequestException('Invalid request headers');
    try {
      for (const [name, value] of Object.entries(headers)) {
        if (typeof value !== 'string') throw new Error();
        requestHeaders.append(name, value);
      }
    } catch {
      throw new BadRequestException('Invalid request headers');
    }
  }
  for (const value of requestHeaders.get('connection')?.split(',') ?? []) {
    const name = value.trim();
    if (httpToken.test(name)) requestHeaders.delete(name);
  }
  for (const name of framingHeaders) requestHeaders.delete(name);

  const cancel = new AbortController();
  const limit =
    typeof timeout === 'number' && Number.isInteger(timeout) && timeout > 0
      ? Math.min(timeout, capacity.relayTimeoutSeconds * 1000 || Infinity)
      : capacity.relayTimeoutSeconds * 1000;
  if (limit > 0x7fffffff) {
    throw new BadRequestException('Request timeout exceeds the timer range');
  }
  const deadline = limit ? AbortSignal.timeout(limit) : undefined;
  let release: (() => void) | undefined;
  let dispatcher: Dispatcher | undefined;
  try {
    const signal = AbortSignal.any([cancel.signal, callerSignal, ...(deadline ? [deadline] : [])]);
    release = await requests.acquire(capacity.relayConcurrency, signal);
    signal.throwIfAborted();
    const ownCertificate =
      ownCertificatePath && target.origin === ownOrigin && target.protocol === 'https:'
        ? readFileSync(ownCertificatePath)
        : undefined;
    dispatcher = createLocalRelayDispatcher(
      security,
      proxy,
      signal,
      ownCertificate,
    );
    // 只转发请求编辑器里的头部。工作台会话、请求地址和响应数据不写入日志。
    // 浏览器取消时中止上游读取。每次点击只发起一次请求。
    const started = performance.now();
    const upstream = await fetch(target, {
      method,
      headers: Object.fromEntries(requestHeaders),
      body: ['GET', 'HEAD'].includes(method.toUpperCase()) ? undefined : body,
      signal,
      dispatcher,
      redirect: followRedirects === false ? 'manual' : 'follow',
    });
    return await handle(upstream, started);
  } catch (error) {
    if (callerSignal.aborted) throw callerSignal.reason;
    if (
      error instanceof PayloadTooLargeException ||
      error instanceof BadRequestException
    )
      throw error;
    if (deadline?.aborted)
      throw new GatewayTimeoutException('Target request timed out');
    const cause = error instanceof Error && error.cause ? error.cause : error;
    const code =
      cause &&
      typeof cause === 'object' &&
      'code' in cause &&
      typeof cause.code === 'string' &&
      /^[A-Z0-9_]+$/.test(cause.code)
        ? cause.code
        : undefined;
    const certificateFailure = code && /CERT|TLS|SSL/.test(code);
    throw new BadGatewayException({
      message: certificateFailure
        ? 'TLS certificate validation failed'
        : 'Could not reach target API',
      kind: certificateFailure ? 'certificate' : 'network',
      code,
    });
  } finally {
    cancel.abort();
    release?.();
    await dispatcher?.destroy();
  }
}
