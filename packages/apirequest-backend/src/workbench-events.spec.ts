import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { WorkbenchEventHub } from './workbench-events';

class TestResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  writes: string[] = [];
  acceptWrites = true;

  writeHead() {
    return this;
  }
  flushHeaders() {
    return this;
  }
  write(chunk: string) {
    if (this.writableEnded) throw new Error('write after end');
    this.writes.push(chunk);
    return this.acceptWrites;
  }
  end() {
    this.writableEnded = true;
    return this;
  }
  destroy() {
    this.destroyed = true;
    this.emit('close');
    return this;
  }
}

describe('WorkbenchEventHub', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('isolates owners and removes disconnected consumers', () => {
    const hub = new WorkbenchEventHub();
    const a = new TestResponse();
    const b = new TestResponse();
    hub.stream({} as Request, a as unknown as Response, 'a');
    hub.stream({} as Request, b as unknown as Response, 'b');
    expect(a.writes[0]).toContain('"kind":"resync"');
    hub.publish('a', 'mock');
    expect(a.writes).toHaveLength(2);
    expect(b.writes).toHaveLength(1);
    a.emit('close');
    hub.publish('a', 'ai');
    expect(a.writes).toHaveLength(2);
    b.emit('close');
  });

  it('stops heartbeats before ending an expired stream', () => {
    const hub = new WorkbenchEventHub();
    const response = new TestResponse();
    hub.stream({} as Request, response as unknown as Response, 'lsy');
    jest.advanceTimersByTime(5 * 60_000);
    const count = response.writes.length;
    expect(response.writableEnded).toBe(true);
    jest.advanceTimersByTime(30_000);
    expect(response.writes).toHaveLength(count);
    expect(() =>
      response.emit('error', new Error('late write error')),
    ).not.toThrow();
  });

  it('removes a slow stream before ending it', () => {
    const hub = new WorkbenchEventHub();
    const response = new TestResponse();
    hub.stream({} as Request, response as unknown as Response, 'lsy');
    response.acceptWrites = false;
    hub.publish('lsy', 'requests');
    const count = response.writes.length;
    expect(response.writableEnded).toBe(true);
    jest.advanceTimersByTime(30_000);
    hub.publish('lsy', 'requests');
    expect(response.writes).toHaveLength(count);
  });
});
