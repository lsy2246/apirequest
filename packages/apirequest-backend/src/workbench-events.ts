import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';

type Event = {
  schemaVersion: 1;
  source: string;
  epoch: string;
  seq: number;
  topic: string;
  kind: 'invalidate' | 'resync';
  scopeId?: string;
};

// Single-process local workspace. Reconnect always resynchronizes authoritative data.
export class WorkbenchEventHub {
  private readonly epoch = randomUUID();
  private seq = 0;
  private readonly clients = new Map<
    Response,
    { owner: string; close: () => void }
  >();

  private event(topic: string, kind: Event['kind'], scopeId?: string): Event {
    return {
      schemaVersion: 1,
      source: 'backend',
      epoch: this.epoch,
      seq: this.seq,
      topic,
      kind,
      ...(scopeId ? { scopeId } : {}),
    };
  }

  publish(owner: string, topic: string, scopeId?: string) {
    ++this.seq;
    const data = this.event(topic, 'invalidate', scopeId);
    for (const [response, client] of this.clients) {
      if (client.owner === owner) this.send(response, data);
    }
  }

  private send(response: Response, event: Event) {
    const client = this.clients.get(response);
    if (response.destroyed || response.writableEnded) {
      client?.close();
      return;
    }
    // A slow consumer reconnects and takes a snapshot instead of accumulating events.
    try {
      if (
        !response.write(
          `id: ${event.epoch}:${event.seq}\ndata: ${JSON.stringify(event)}\n\n`,
        )
      ) {
        client?.close();
        response.end();
      }
    } catch {
      client?.close();
      response.destroy();
    }
  }

  stream(_request: Request, response: Response, owner: string, limit = 16) {
    if (
      [...this.clients.values()].filter((client) => client.owner === owner)
        .length >= limit
    ) {
      response.status(503).json({ error: 'too_many_streams', limit });
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    response.flushHeaders();
    let heartbeat: NodeJS.Timeout | undefined;
    let lease: NodeJS.Timeout | undefined;
    const close = () => {
      if (heartbeat) clearInterval(heartbeat);
      if (lease) clearTimeout(lease);
      this.clients.delete(response);
    };
    this.clients.set(response, { owner, close });
    response.once('close', close);
    // A write can emit an error asynchronously after the response has ended.
    response.on('error', close);
    this.send(response, this.event('*', 'resync'));
    if (!this.clients.has(response)) return;
    heartbeat = setInterval(() => {
      if (response.destroyed || response.writableEnded) {
        close();
        return;
      }
      try {
        if (!response.write(': heartbeat\n\n')) {
          close();
          response.end();
        }
      } catch {
        close();
        response.destroy();
      }
    }, 15000);
    heartbeat.unref();
    // Reauthorize long-running connections, including expired/revoked owner sessions.
    lease = setTimeout(() => {
      close();
      if (!response.destroyed && !response.writableEnded) response.end();
    }, 5 * 60000);
    lease.unref();
  }
}

export const workbenchEvents = new WorkbenchEventHub();
