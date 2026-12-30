import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { request } from 'node:http';
import { capacityLimit, MIB } from 'src/capacity/capacity.service';

export type McpCaptureAction =
  | keyof typeof import('@apirequest/data').captureControls
  | 'status'
  | 'session_status'
  | 'archive_delete'
  | 'archive_list'
  | 'archive_page'
  | 'archive_entry'
  | 'archive_body'
  | 'archive_frames'
  | 'capture_settings'
  | 'configure'
  | 'archive_rename';

export async function mcpCapture<T>(
  config: ConfigService,
  action: McpCaptureAction,
  input: object = {},
): Promise<T> {
  const configured = config.get<string>('APIREQUEST_CAPTURE_CONTROL_URL');
  if (!configured)
    throw new ServiceUnavailableException('Capture is unavailable');
  const target = new URL(configured);
  if (
    target.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(target.hostname) ||
    target.username ||
    target.password ||
    target.pathname !== '/' ||
    target.search ||
    target.hash
  )
    throw new ServiceUnavailableException(
      'Capture control must use a loopback HTTP origin',
    );
  const origin = new URL(
    config.get<string>('APIREQUEST_CAPTURE_ORIGIN') ??
      config.getOrThrow<string>('VITE_BASE_URL'),
  );
  const body = JSON.stringify({ action, input });
  return new Promise((resolve, reject) => {
    const fail = () =>
      reject(new ServiceUnavailableException('Capture is unavailable'));
    const upstream = request(
      target,
      {
        method: 'POST',
        path: '/__workbench_capture/capture_api',
        headers: {
          Host: origin.host,
          Origin: origin.origin,
          'X-Workbench-Capture': '1',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        signal: AbortSignal.timeout(capacityLimit('mcpBridgeTimeoutMs')),
      },
      (reply) => {
        if (reply.statusCode !== 200) {
          reply.resume();
          reject(new BadRequestException('Capture rejected the operation'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        reply.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > capacityLimit('jsonBodyMaxMiB') * MIB)
            reply.destroy(new Error('Capture response too large'));
          else chunks.push(chunk);
        });
        reply.on('error', fail);
        reply.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
          } catch {
            fail();
          }
        });
      },
    );
    upstream.on('error', fail);
    upstream.end(body);
  });
}
