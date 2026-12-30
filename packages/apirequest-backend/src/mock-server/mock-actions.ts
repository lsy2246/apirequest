import { capacityLimit } from 'src/capacity/capacity.service';
import { tablePort, tableFacade, type TableCall } from './table-bridge';
import { WorkerPool } from 'src/capacity/worker-pool';
import { IncomingMock, Step, parseMockRules } from './mock-engine';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

const scriptWorker = String.raw`
const { parentPort, workerData, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
const engine = require(workerData.module).getQuickJS();
parentPort.on('message', async ({ input, port }) => {
  let runtime, context, result;
  try {
    runtime = (await engine).newRuntime();
    runtime.setMemoryLimit(input.memoryMiB*1024*1024);runtime.setMaxStackSize(512*1024);
    const deadline=Date.now()+input.timeout;
    runtime.setInterruptHandler(()=>Date.now()>=deadline);
    context=runtime.newContext();
    const bridge=context.newFunction('perform',handle=>{
      if(!input.data) return context.newString('{"error":"预览或当前执行环境未授权数据访问"}');
      const command=context.getString(handle);
      const buffer=new SharedArrayBuffer(4);
      const status=new Int32Array(buffer);
      const {port1,port2}=new MessageChannel();
      try{
        port.postMessage({tableCall:{command,buffer,reply:port2}},[port2]);
        if(Atomics.wait(status,0,0,Math.max(0,deadline-Date.now()))==='timed-out')throw new Error('数据操作超时');
        return context.newString(receiveMessageOnPort(port1).message);
      }finally{port1.close()}
    });
    context.setProp(context.global,'perform',bridge);bridge.dispose();
    // 仅执行沙盒自己的微任务，不提供宿主的网络、磁盘或数据库对象。
    const source='(async function(request,scope){"use strict";\n'+input.facade+'\nreturn (async function(){\n'+input.code+'\n}).call(undefined)})('+JSON.stringify(input.request)+','+JSON.stringify(input.scope)+').then(v=>JSON.stringify(v))';
    const promise=context.unwrapResult(context.evalCode(source));
    try{
      const jobs=runtime.executePendingJobs();
      if(jobs.error){jobs.error.dispose();throw Error('Mock script failed')}
      const state=context.getPromiseState(promise);
      if(state.type==='pending')throw Error('Unresolved Mock promise');
      if(state.type==='rejected'){
        const reason=context.dump(state.error);state.error.dispose();throw Error(reason?.message??String(reason))
      }
      const value=state.value;
      try {const text=context.getString(value);if(text.length>1048576)throw new Error('Response exceeds 1 MiB');result = JSON.parse(text);}finally{value.dispose();}
    }finally{promise.dispose()}
  } catch(error) {
    port.postMessage({ error: 'Mock script: ' + String(error.message ?? error) });
    return;
  } finally {
    context?.dispose();
    runtime?.dispose();
  }
  port.postMessage({ result });
  port.close();
});
engine.then(() => parentPort.postMessage('ready'));`;
export const mockScriptPool = new WorkerPool(scriptWorker, {
  eval: true,
  workerData: { module: require.resolve('quickjs-emscripten') },
  resourceLimits: { maxOldGenerationSizeMb: 64 },
});
let activeScripts = 0;
const scriptQueue: (() => void)[] = [];
export async function runMockScript(
  code: string,
  request: IncomingMock,
  params: Record<string, string>,
  timeoutMs = Math.min(capacityLimit('mockDefaultScriptMs'), capacityLimit('mockScriptTimeoutMs')),
  call?: TableCall,
  scope = "",
  memoryMiB = 32,
): Promise<unknown> {
  if (activeScripts >= capacityLimit('mockScriptConcurrency')) {
    if (scriptQueue.length >= capacityLimit('mockScriptQueue'))
      throw new Error('Too many pending Mock scripts');
    await new Promise<void>((resolve) => scriptQueue.push(resolve));
  } else activeScripts++;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error('Mock script timed out')),
    timeoutMs + 3000,
  );
  try {
    return await mockScriptPool.run(
      { code, request: { ...request, params }, timeout: timeoutMs, data:!!call, facade:tableFacade, scope, memoryMiB },
      controller.signal, call ? tablePort(call) : undefined,
    );
  } finally {
    clearTimeout(timer);
    // 容量下调时等待在途任务释放名额，上调时一次唤醒可运行的排队任务。
    activeScripts--;
    while (scriptQueue.length && activeScripts < capacityLimit('mockScriptConcurrency')) {
      activeScripts++;
      scriptQueue.shift()!();
    }
  }
}
export function callbackMock(
  step: Step,
  request: IncomingMock,
  params: Record<string, string>,
): Promise<unknown> {
  const config = step.callback!;
  const target = new URL(config.url);
  const body = Buffer.from(JSON.stringify({ ...request, params }));
  return new Promise((resolve, reject) => {
    const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(
      target,
      {
        method: 'POST',
        headers: {
          ...config.headers,
          'content-type': 'application/json',
          'content-length': body.length,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1048576) {
            req.destroy(new Error('Mock callback response exceeds 1 MiB'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          if (
            !res.statusCode ||
            res.statusCode < 200 ||
            res.statusCode >= 300
          ) {
            reject(new Error(`Mock callback HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('Mock callback must return JSON'));
          }
        });
      },
    );
    const timer = setTimeout(
      () => req.destroy(new Error('Mock callback timed out')),
      config.timeoutMs,
    );
    req.once('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end(body);
  });
}
export async function resolveMockAction(
  step: Step,
  request: IncomingMock,
  params: Record<string, string>,
  call?: TableCall,
  scope = "",
  memoryMiB = 32,
): Promise<Step> {
  if (step.action !== 'script' && step.action !== 'callback') return step;
  const result =
    step.action === 'script'
      ? await runMockScript(
          step.script!.code,
          request,
          params,
          step.script!.timeoutMs,call,scope,memoryMiB,
        )
      : await callbackMock(step, request, params);
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new Error('Mock action must return a response object');
  const response = result as any;
  const [rule] = parseMockRules([
    {
      id: 'generated-response',
      name: 'Generated response',
      method: 'GET',
      path: '/',
      enabled: true,
      conditions: [],
      exhausted: 'repeat_last',
      steps: [
        {
          ...step,
          action: 'http',
          statusCode: response.statusCode ?? 200,
          // 脚本仅决定等待时长，仍由统一响应校验执行延时上限检查。
          delayMs: step.action === "script" ? response.delayMs ?? step.delayMs : step.delayMs,
          headers: response.headers ?? {},
          cookies: response.cookies ?? step.cookies ?? [],
          body:
            typeof response.body === 'string'
              ? response.body
              : JSON.stringify(response.body ?? null),
          template: false,
        },
      ],
    },
  ]);
  return rule.steps[0];
}
// Cookies on path-based Mock endpoints must not replace the workbench session.
export function scopedMockCookies(values: string[], prefix?: string): string[] {
  return values.map((value) => {
    if (!prefix) return value;
    const parts = value
      .split(';')
      .map((v) => v.trim())
      .filter(Boolean);
    const path = parts.find((v) => /^path=/i.test(v))?.slice(5);
    return [
      ...parts.filter((v) => !/^path=|^domain=/i.test(v)),
      `Path=${path?.startsWith(prefix) ? path : prefix}`,
    ].join('; ');
  });
}
