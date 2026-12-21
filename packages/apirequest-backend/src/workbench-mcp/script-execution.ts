import { BadRequestException } from '@nestjs/common';
import type { CapacityService } from 'src/capacity/capacity.service';
import { object } from './contract';
import { ExecutionQueue } from 'src/capacity/execution-queue';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  executeWorkbenchScript,
  prepareWorkbenchRequest,
  WorkbenchRequestInput,
  WorkbenchScriptInput,
} from '@apirequest/runner';

const workers = new ExecutionQueue();

async function execute<R>(operation: 'prepare' | 'script', input: unknown, signal: AbortSignal, concurrency: number): Promise<R> {
  signal.throwIfAborted();
  const release = await workers.acquire(concurrency, signal);
  try {
    signal.throwIfAborted();
    return await runWorker<R>(operation, input, signal);
  } finally {
    release();
  }
}

async function runWorker<R>(operation: 'prepare' | 'script', input: unknown, signal: AbortSignal): Promise<R> {
  const worker = new Worker(join(__dirname, 'script-execution.worker.js'), {
    workerData: { operation, input },
    env: {},
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let abort = () => {};
  try {
    return await new Promise<R>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.once('message', ({ result, error }: { result: R; error?: string }) => {
        if (error) reject(new Error(error));
        else resolve(result);
      });
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Script worker stopped')));
      if (signal.aborted) abort();
    });
  } finally {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}
export const prepareInWorker = (input: WorkbenchRequestInput, signal: AbortSignal, concurrency: number) =>
  execute<Awaited<ReturnType<typeof prepareWorkbenchRequest>>>('prepare', input, signal, concurrency);

export const executeScriptInWorker = (input: WorkbenchScriptInput, signal: AbortSignal, concurrency: number) =>
  execute<Awaited<ReturnType<typeof executeWorkbenchScript>>>('script', input, signal, concurrency);

export async function runWorkbenchScript(
  body: unknown,
  capacity: CapacityService,
  signal: AbortSignal,
) {
  object(body);
  if (
    (body.stage !== 'before' && body.stage !== 'after') ||
    typeof body.script !== 'string' ||
    body.script.length > capacity.current.executionScriptChars ||
    !body.request ||
    typeof body.request !== 'object' ||
    !body.envs ||
    typeof body.envs !== 'object' ||
    !Array.isArray((body.envs as Record<string, unknown>).global) ||
    !Array.isArray((body.envs as Record<string, unknown>).selected) ||
    (body.stage === 'after' &&
      (!body.response || typeof body.response !== 'object'))
  )
    throw new BadRequestException('Invalid request script payload');

  if (body.stage === 'after') {
    const response = body.response as Record<string, unknown>;
    delete response.rawBytes;
    if (body.bodyEncoding === 'base64') {
      if (typeof response.body !== 'string')
        throw new BadRequestException('Invalid response body');
      const bytes = Buffer.from(response.body, 'base64');
      response.rawBytes = bytes;
      response.body = bytes.toString('utf8');
    }
  }

  return await executeScriptInWorker(
    body as WorkbenchScriptInput,
    AbortSignal.any([
      signal,
      AbortSignal.timeout(capacity.current.executionTimeoutMs),
    ]),
    capacity.current.relayConcurrency,
  );
}
