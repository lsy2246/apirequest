import {
  type MessagePort,
  MessageChannel,
  receiveMessageOnPort,
} from 'node:worker_threads';
import { bindRunnerTables } from '@apirequest/runner';

// 与 Mock 复用主线程的端口协议，提交消息只由宿主发出。
export function bindWorkerTables(port: MessagePort, timeoutMs = 5000) {
  bindRunnerTables((key: string, raw: string, finish?: boolean) => {
    const command = JSON.stringify({ key, raw, finish });
    const buffer = new SharedArrayBuffer(4);
    const status = new Int32Array(buffer);
    const { port1, port2 } = new MessageChannel();
    try {
      port.postMessage({ tableCall: { command, buffer, reply: port2 } }, [
        port2,
      ]);
      if (Atomics.wait(status, 0, 0, timeoutMs) === 'timed-out')
        throw Error('数据操作超时');
      return receiveMessageOnPort(port1).message;
    } finally {
      port1.close();
    }
  });
}
