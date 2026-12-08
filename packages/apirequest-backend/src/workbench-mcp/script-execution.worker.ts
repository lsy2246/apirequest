import { parentPort, workerData } from 'node:worker_threads';
import { executeWorkbenchScript, prepareWorkbenchRequest } from '@apirequest/runner';

const signal = new AbortController().signal;
const operation = workerData.operation === 'prepare'
  ? prepareWorkbenchRequest(workerData.input, signal)
  : executeWorkbenchScript(workerData.input, signal);
void operation.then(
  (result) => parentPort?.postMessage({ result }),
  (error) => parentPort?.postMessage({ error: error instanceof Error ? error.message : 'Script execution failed' }),
);
