import { WorkerPool } from './worker-pool';

const executor = `
  const { parentPort, threadId } = require('node:worker_threads');
  parentPort.postMessage('ready');
  parentPort.on('message', ({ input, port }) => {
    if (input.crash) throw new Error('failed');
    if (input.hang) {
      port.postMessage({ started: true });
      while (true) {}
    }
    const finish = () => {
      port.postMessage({ result: { id: input.id, threadId } });
      if (input.late) setTimeout(() => port.postMessage({ result: 'stale' }), 5);
      port.close();
    };
    if (input.wait) {
      port.postMessage({ waiting: true });
      port.once('message', finish);
    } else setTimeout(finish, input.delay ?? 0);
  });
`;

describe('WorkerPool', () => {
  let pool: WorkerPool;
  beforeEach(() => {
    pool = new WorkerPool(executor, { eval: true });
    pool.warm();
  });
  afterEach(() => pool.close());

  it('isolates concurrent results, reuses threads and closes old ports', async () => {
    let finish: () => void;
    const first = pool.run<any>(
      { id: 'A', late: true, wait: true },
      undefined,
      (port) => {
        finish = () => port.postMessage('finish');
      },
    );
    const b = await pool.run<any>({ id: 'B' });
    finish();
    const a = await first;
    expect(a.id).toBe('A');
    expect(b.id).toBe('B');
    expect(a.threadId).not.toBe(b.threadId);
    const c = await pool.run<any>({ id: 'C', delay: 20 });
    expect(c.id).toBe('C');
    expect([a.threadId, b.threadId]).toContain(c.threadId);
  });

  it('lets the first available thread take waiting work while a second one starts', async () => {
    await pool.close();
    const marker = new SharedArrayBuffer(4);
    pool = new WorkerPool(
      executor.replace(
        "parentPort.postMessage('ready');",
        `
      const value = new Int32Array(require('node:worker_threads').workerData);
      if (!Atomics.add(value, 0, 1)) parentPort.postMessage('ready');
    `,
      ),
      { eval: true, workerData: marker },
    );
    const [a, b] = await Promise.all([
      pool.run<any>({ id: 'A' }),
      pool.run<any>({ id: 'B' }),
    ]);
    expect(a.threadId).toEqual(b.threadId);
    expect(b.id).toBe('B');
  });

  it('removes a cancelled job before a starting worker can receive it', async () => {
    const cancel = new AbortController();
    const waiting = pool.run({ hang: true }, cancel.signal);
    cancel.abort(new Error('cancelled while starting'));
    await expect(waiting).rejects.toThrow('cancelled while starting');
    await expect(pool.run({ id: 'next' })).resolves.toMatchObject({
      id: 'next',
    });
  });

  it('propagates startup failures instead of leaving the job queued', async () => {
    await pool.close();
    pool = new WorkerPool('throw new Error("load failed")', { eval: true });
    await expect(pool.run({})).rejects.toThrow('load failed');
  });

  it('discards a stuck thread on cancellation and recovers after a crash', async () => {
    const cancel = new AbortController();
    const first = await pool.run<any>({ id: 'first' });
    await expect(
      pool.run({ hang: true }, cancel.signal, (port) => {
        port.once('message', () => cancel.abort(new Error('timeout')));
      }),
    ).rejects.toThrow('timeout');
    const next = await pool.run<any>({ id: 'next' });
    expect(next.threadId).not.toBe(first.threadId);
    await expect(pool.run({ crash: true })).rejects.toThrow('failed');
    await expect(pool.run({ id: 'ok' })).resolves.toMatchObject({ id: 'ok' });
  });

  it('stops active tasks and refuses new work after shutdown', async () => {
    await pool.run({ id: 'started' });
    const pending = pool.run({ hang: true });
    const rejected = expect(pending).rejects.toThrow('exited');
    await pool.close();
    await rejected;
    await expect(pool.run({})).rejects.toThrow('closed');
  });
});
