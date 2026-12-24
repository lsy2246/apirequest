import {
  MessageChannel,
  MessagePort,
  Worker,
  WorkerOptions,
} from 'node:worker_threads';

// Admission stays with each executor's queue. Never share a message port between jobs:
// a late acknowledgement or cancellation must not reach the next borrower.
export class WorkerPool {
  private readonly workers = new Set<Worker>();
  private readonly idle = new Map<Worker, NodeJS.Timeout>();
  private readonly waiting = new Map<
    (worker: Worker) => void,
    (error: Error) => void
  >();
  private starting = 0;
  private closed = false;

  constructor(
    private readonly entry: string,
    private readonly options: WorkerOptions = {},
  ) {}

  private create() {
    const worker = new Worker(this.entry, {
      ...this.options,
      env: {},
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    this.workers.add(worker);
    this.starting++;
    let starting = true;
    worker.once('message', () => {
      starting = false;
      this.starting--;
      this.release(worker);
    });
    const forget = (reason: Error | number) => {
      if (!this.workers.delete(worker)) return;
      if (starting) {
        this.starting--;
        const fail = this.waiting.values().next().value;
        fail?.(
          typeof reason === 'number'
            ? new Error('Worker failed to start')
            : reason,
        );
      }
      clearTimeout(this.idle.get(worker));
      this.idle.delete(worker);
    };
    worker.once('error', forget);
    worker.once('exit', forget);
  }

  private release(worker: Worker) {
    if (this.closed || !this.workers.has(worker)) return;
    // A warm thread can finish before a newly spawned one has loaded the runner.
    const next = this.waiting.keys().next().value;
    if (next) {
      this.waiting.delete(next);
      next(worker);
      return;
    }
    worker.unref();
    // Keep one warm thread. Retire extra threads after a burst.
    const timer = setTimeout(() => {
      if (this.idle.size > 1 && this.idle.delete(worker))
        void worker.terminate();
    }, 60_000).unref();
    this.idle.set(worker, timer);
  }

  warm() {
    if (!this.closed && !this.workers.size) this.create();
  }

  async run<T>(
    input: unknown,
    signal?: AbortSignal,
    setup?: (port: MessagePort, fail: (error: Error) => void) => void,
  ): Promise<T> {
    signal?.throwIfAborted();
    if (this.closed) throw new Error('Worker pool closed');
    let worker: Worker | undefined;
    let start: (ready: Worker) => void;
    const { port1, port2 } = new MessageChannel();
    let fail: (error: Error) => void;
    const abort = () => fail(signal.reason);
    const exit = () => fail(new Error('Worker exited during execution'));
    let completed = false;
    try {
      const result = await new Promise<T>((resolve, reject) => {
        fail = (error) => {
          this.waiting.delete(start);
          reject(error);
        };
        signal?.addEventListener('abort', abort, { once: true });
        port1.on('messageerror', reject);
        port1.on('message', (message) => {
          if (Object.hasOwn(message, 'error'))
            reject(new Error(message.error, { cause: message.details }));
          else if (Object.hasOwn(message, 'result')) resolve(message.result);
        });
        start = (ready) => {
          worker = ready;
          worker.ref();
          worker.once('error', fail);
          worker.once('exit', exit);
          try {
            worker.postMessage({ input, port: port2 }, [port2]);
          } catch (error) {
            reject(error);
          }
        };
        setup?.(port1, fail);
        const available = this.idle.keys().next().value;
        if (available) {
          clearTimeout(this.idle.get(available));
          this.idle.delete(available);
          start(available);
        } else {
          this.waiting.set(start, fail);
          if (this.starting < this.waiting.size) this.create();
        }
      });
      completed = true;
      return result;
    } finally {
      signal?.removeEventListener('abort', abort);
      this.waiting.delete(start);
      port1.close();
      port2.close();
      if (worker) {
        worker.off('error', fail);
        worker.off('exit', exit);
        if (completed) this.release(worker);
        else await worker.terminate();
      }
    }
  }

  async close() {
    this.closed = true;
    for (const fail of this.waiting.values())
      fail(new Error('Worker pool closed'));
    for (const timer of this.idle.values()) clearTimeout(timer);
    this.idle.clear();
    await Promise.all([...this.workers].map((worker) => worker.terminate()));
  }
}
