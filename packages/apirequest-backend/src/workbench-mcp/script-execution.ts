import { ServiceUnavailableException } from '@nestjs/common';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  executeWorkbenchScript,
  prepareWorkbenchRequest,
  WorkbenchRequestInput,
  WorkbenchScriptInput,
} from '@apirequest/runner';

let activeWorkers = 0;

async function execute<R>(operation: 'prepare' | 'script', input: unknown, signal: AbortSignal, concurrency: number): Promise<R> {
  signal.throwIfAborted();
  if (activeWorkers >= concurrency)
    throw new ServiceUnavailableException('Request script execution is busy');
  const worker = new Worker(join(__dirname, 'script-execution.worker.js'), {
    workerData: { operation, input },
    env: {},
    stdout: true,
    stderr: true,
  });
  activeWorkers++;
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
    activeWorkers--;
  }
}
export const prepareInWorker = (input: WorkbenchRequestInput, signal: AbortSignal, concurrency: number) =>
  execute<Awaited<ReturnType<typeof prepareWorkbenchRequest>>>('prepare', input, signal, concurrency);

export const executeScriptInWorker = (input: WorkbenchScriptInput, signal: AbortSignal, concurrency: number) =>
  execute<Awaited<ReturnType<typeof executeWorkbenchScript>>>('script', input, signal, concurrency);
