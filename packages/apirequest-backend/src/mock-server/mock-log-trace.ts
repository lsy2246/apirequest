import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import type { Prisma } from 'src/generated/prisma/client';

const compress = promisify(gzip);
const decompress = promisify(gunzip);

// Keep one complete trace per execution. Avoid sending thousands of repeated
// JSON properties through Prisma. Summary queries don't need to inflate them.
export async function packMatch(match: Prisma.InputJsonValue) {
  if (
    !match ||
    typeof match !== 'object' ||
    !('trace' in match) ||
    !Array.isArray(match.trace)
  )
    return match;
  const { trace, ...summary } = match;
  const json = JSON.stringify(trace);
  const packed = await compress(json, { level: 1 });
  return { ...summary, traceGzip: packed.toString('base64') };
}

export async function unpackLog<T extends { mockMatch?: Prisma.JsonValue }>(
  log: T,
): Promise<T> {
  const match = log.mockMatch;
  if (!match || typeof match !== 'object' || Array.isArray(match)) return log;
  const { traceGzip, ...summary } = match;
  // Requests that ended before matching have metadata only.
  const trace =
    typeof traceGzip === 'string'
      ? JSON.parse(
          (await decompress(Buffer.from(traceGzip, 'base64'))).toString('utf8'),
        )
      : undefined;
  return { ...log, mockMatch: { ...summary, trace } };
}
