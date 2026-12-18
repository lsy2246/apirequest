// Share a FIFO between calls to the same executor. Waiting callers can cancel
// before any I/O starts, and an already running operation is never replayed.
export class ExecutionQueue {
  private running = 0;
  private readonly pending = new Set<() => boolean>();

  private drain() {
    for (const start of this.pending) {
      if (!start()) break;
    }
  }

  acquire(concurrency: number, signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const cancel = () => {
        this.pending.delete(start);
        reject(signal.reason);
        this.drain();
      };
      const start = () => {
        if (this.running >= concurrency) return false;
        this.pending.delete(start);
        signal.removeEventListener('abort', cancel);
        this.running++;
        resolve(() => {
          this.running--;
          this.drain();
        });
        return true;
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.pending.add(start);
      this.drain();
    });
  }
}
