import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { capacityLimit } from 'src/capacity/capacity.service';
import type { ActionCall } from '@apirequest/data';

export type SessionReply = {
  requestId: string;
  error?: string;
  result?: unknown;
  part?: string;
  offset?: number;
  last?: boolean;
};
type Session = {
  uid: string;
  stream: Response;
  pending: Map<
    string,
    { finish: (error?: string, result?: unknown) => void; parts: string[]; offset: number; reset: () => void }
  >;
};

// A command belongs to one connected page. Never replay a command on reconnect.
export class WorkbenchSessions {
  private sessions = new Map<string, Session>();

  connect(uid: string, id: string, stream: Response) {
    if (!/^[\da-f-]{36}$/i.test(id)) throw new BadRequestException('Invalid session ID');
    if (this.sessions.has(id)) throw new ConflictException('Workspace already connected');
    const session: Session = { uid, stream, pending: new Map() };
    this.sessions.set(id, session);
    stream.setHeader('Content-Type', 'application/x-ndjson');
    stream.setHeader('Cache-Control', 'no-store, no-transform');
    stream.setHeader('X-Accel-Buffering', 'no');
    stream.write(JSON.stringify({ sessionId: id }) + '\n');
    const heartbeat = setInterval(() => stream.write('\n'), 15000);
    stream.once('close', () => {
      clearInterval(heartbeat);
      this.sessions.delete(id);
      for (const { finish } of session.pending.values())
        finish('Workspace disconnected. Check the operation before retrying.');
    });
  }

  reply(uid: string, id: string, body: SessionReply) {
    const session = this.sessions.get(id);
    const pending = session?.uid === uid && session.pending.get(body?.requestId);
    if (!pending) throw new BadRequestException('Unknown session command');
    if (body.part !== undefined) {
      if (typeof body.part !== 'string' || pending.offset !== body.offset)
        throw new BadRequestException('Invalid chunk offset');
      pending.parts.push(body.part);
      pending.offset += body.part.length;
      pending.reset();
      if (body.last) {
        try {
          pending.finish(undefined, JSON.parse(pending.parts.join('')));
        } catch {
          pending.finish('Invalid JSON result');
        }
      }
    } else pending.finish(body.error, body.result);
    return { received: true };
  }

  resolve(uid: string, requested?: string) {
    const ids = [...this.sessions].filter(([, s]) => s.uid === uid).map(([id]) => id);
    if (!requested && ids.length > 1) throw new ConflictException('Specify sessionId from workbench_state');
    const id = requested ?? ids[0];
    if (!id || !ids.includes(id)) throw new ServiceUnavailableException('Workspace not connected');
    return id;
  }

  async execute(uid: string, call: ActionCall) {
    const ids = [...this.sessions].filter(([, s]) => s.uid === uid).map(([key]) => key);
    if (!call.sessionId && ids.length > 1) {
      if (call.action === 'workspace.get') return { sessions: ids, selectSession: true };
      throw new ConflictException('Specify sessionId from workbench_state');
    }
    const sessionId = call.sessionId ?? ids[0];
    const session = this.sessions.get(sessionId);
    if (!session || session.uid !== uid) throw new ServiceUnavailableException('Workspace not connected');
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => finish('Workspace timed out. Verify the result before retrying.'),
        capacityLimit('mcpBridgeTimeoutMs'),
      );
      const finish = (error?: string, result?: unknown) => {
        clearTimeout(timeout);
        session.pending.delete(requestId);
        if (error) reject(new BadRequestException(error));
        else resolve(result);
      };
      session.pending.set(requestId, { finish, parts: [], offset: 0, reset: () => timeout.refresh() });
      session.stream.write(JSON.stringify({ requestId, call: { ...call, sessionId } }) + '\n');
    });
  }
}
export const workbenchSessions = new WorkbenchSessions();
