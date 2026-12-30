import {tablePort, type TableCall} from '../mock-server/table-bridge';
import { BadRequestException } from '@nestjs/common';
import { capacitySnapshot, type CapacityService } from 'src/capacity/capacity.service';
import { object } from './contract';
import { ExecutionQueue } from 'src/capacity/execution-queue';
import { join } from 'node:path';
import { WorkerPool } from 'src/capacity/worker-pool';
import type {
  executeWorkbenchScript,
  prepareWorkbenchRequest,
  WorkbenchRequestInput,
  WorkbenchScriptInput,
} from '@apirequest/runner';

const workers = new ExecutionQueue();
export const scriptPool = new WorkerPool(join(__dirname, 'script-execution.worker.js'));

async function execute<R>(operation: 'prepare' | 'script', input: unknown, signal: AbortSignal, concurrency: number, tables?:TableCall): Promise<R> {
  signal.throwIfAborted();
  const release = await workers.acquire(concurrency, signal);
  try {
    return await scriptPool.run<R>({ operation, input, capacity: capacitySnapshot() }, signal, tablePort(tables??(async()=>{throw new Error('当前入口未授权数据访问')})));
  } finally {
    release();
  }
}

export const prepareInWorker = (input: WorkbenchRequestInput, signal: AbortSignal, concurrency: number, tables?:TableCall) =>
  execute<Awaited<ReturnType<typeof prepareWorkbenchRequest>>>('prepare', input, signal, concurrency,tables);

export const executeScriptInWorker = (input: WorkbenchScriptInput, signal: AbortSignal, concurrency: number, tables?:TableCall) =>
  execute<Awaited<ReturnType<typeof executeWorkbenchScript>>>('script', input, signal, concurrency,tables);

export async function runWorkbenchScript(
  body: unknown,
  capacity: CapacityService,
  signal: AbortSignal,
  tables?:TableCall,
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
    capacity.current.relayConcurrency,tables,
  );
}
