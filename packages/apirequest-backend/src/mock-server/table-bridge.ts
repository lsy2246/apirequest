export { tableFacade } from '@apirequest/data';
import type { MessagePort } from 'node:worker_threads';

export type TableCall = (input: any) => Promise<any>;
// 每个沙盒独占一对消息端口。同步等待只发生在独立执行线程，绝不阻塞服务主线程。
export function tablePort(call: TableCall) {
  return (port: MessagePort, fail: (err: Error) => void) => {
    port.on('message', async (message) => {
      if (!message?.tableCall) return;
      const { buffer, command, reply } = message.tableCall;
      try {
        let text: string;
        try {
          text = JSON.stringify({ value: await call(JSON.parse(command)) });
        } catch (e) {
          text = JSON.stringify({ error: e.message });
        }
        // 独立回复端口避免误取自动化事件，也不必为每次调用预分配最大响应缓冲区。
        reply.postMessage(text);
        reply.close();
        const status = new Int32Array(buffer);
        Atomics.store(status, 0, 1);
        Atomics.notify(status, 0);
      } catch (e) {
        fail(e);
      }
    });
  };
}
