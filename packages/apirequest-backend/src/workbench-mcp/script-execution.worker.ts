import {bindWorkerTables} from '../data-tables/worker';
import { parentPort } from 'node:worker_threads';
import {
  executeWorkbenchScript,
  prepareWorkbenchRequest,
  setRunnerCapacity,
} from '@apirequest/runner';

parentPort.on('message', async ({ input, port }) => {
  const controller = new AbortController();
  try {
    bindWorkerTables(port, input.capacity?.tableCallTimeoutMs);
  setRunnerCapacity(input.capacity);
    const result =
      input.operation === 'prepare'
        ? await prepareWorkbenchRequest(input.input, controller.signal)
        : await executeWorkbenchScript(input.input, controller.signal);
    port.postMessage({ result });
  } catch (error) {
    port.postMessage({
      error: error instanceof Error ? error.message : 'Script execution failed',
    });
  } finally {
    controller.abort();
    port.close();
  }
});
parentPort.postMessage('ready');
