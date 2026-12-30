import {bindWorkerTables} from '../data-tables/worker';
import { parentPort } from 'node:worker_threads';
import { runWorkbenchAutomation, setRunnerCapacity } from '@apirequest/runner';

parentPort.on('message', ({ input, port }) => {
  // 工作线程使用独立的模块实例，按本轮快照应用超时和摘录设置。
  bindWorkerTables(port, input.capacity?.tableCallTimeoutMs);
  setRunnerCapacity(input.capacity);
  let paused = false;
  let resume: (() => void) | undefined;
  let acknowledge: (() => void) | undefined;
  port.on('message', (message) => {
    if (message.action === 'ack') {
      acknowledge?.();
      acknowledge = undefined;
    }
    if (message.action === 'pause') paused = true;
    if (message.action === 'resume') {
      paused = false;
      resume?.();
    }
  });
  void runWorkbenchAutomation(
    input,
    (progress) =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
        port.postMessage({ progress });
      }),
    async (pauseForError) => {
      if (pauseForError) paused = true;
      while (paused) {
        const resumed = new Promise<void>((resolve) => {
          resume = resolve;
        });
        port.postMessage({ paused: true, auto: pauseForError });
        await resumed;
        resume = undefined;
      }
    },
    { incrementalProgress: true },
  )
    .then(
      (result) => port.postMessage({ result }),
      (error) =>
        port.postMessage({
          error:
            error instanceof Error && error.message === 'invalid_request'
              ? 'invalid_request'
              : 'runner_error',
          details:
            error instanceof Error
              ? { name: error.name, message: error.message, stack: error.stack }
              : String(error),
        }),
    )
    .finally(() => port.close());
});
parentPort.postMessage('ready');
