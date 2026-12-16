import { BadRequestException, Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';
import WebSocket from 'ws';
import { CapacityService } from 'src/capacity/capacity.service';
import { object } from './contract';

@Injectable()
export class WorkbenchSockets implements OnModuleDestroy {
  private readonly sessions = new Map<string, { owner: string; socket: WebSocket }>();

  constructor(private readonly capacity: CapacityService) {}

  open(owner: string, body: unknown, response: Response) {
    object(body);
    const { id, protocols, graphql } = body;
    if (graphql !== undefined &&
      (!graphql || typeof graphql.init !== 'string' || typeof graphql.subscribe !== 'string' ||
        graphql.init.length > this.capacity.current.socketMessageKiB * 1024 || graphql.subscribe.length > this.capacity.current.socketMessageKiB * 1024))
      throw new BadRequestException('Invalid GraphQL subscription');
    let url: URL;
    try {
      url = new URL(body.url);
    } catch {
      throw new BadRequestException('Invalid WebSocket URL');
    }
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password ||
      typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id) || this.sessions.has(id) ||
      !Array.isArray(protocols) || protocols.length > 16 ||
      protocols.some((value) => typeof value !== 'string' || value.length > 128)
    ) throw new BadRequestException('Invalid WebSocket connection');
    if (this.sessions.size >= this.capacity.current.relayConcurrency)
      throw new ServiceUnavailableException('Too many WebSocket sessions');

    const socket = new WebSocket(url, protocols, {
      handshakeTimeout: this.capacity.current.relayTimeoutSeconds * 1000,
      maxPayload: this.capacity.current.socketMessageKiB * 1024,
      perMessageDeflate: false,
    });
    this.sessions.set(id, { owner, socket });
    response.type('application/x-ndjson');
    response.set('Cache-Control', 'no-store');
    response.flushHeaders();
    const send = (event: unknown) => {
      if (response.destroyed || response.writableEnded) return;
      if (response.writableLength > this.capacity.current.socketBufferKiB * 1024) {
        socket.terminate();
        response.destroy();
        return;
      }
      response.write(JSON.stringify(event) + '\n');
    };
    const heartbeat = setInterval(() => send({ type: 'heartbeat' }), 15000);
    heartbeat.unref();
    response.once('close', () => socket.terminate());

    socket.on('open', () => {
      if (graphql) socket.send(graphql.init);
      send({ type: 'open' });
    });
    let subscribed = false;
    socket.on('message', (data, binary) => {
      const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      const value = buffer.toString(binary ? 'base64' : 'utf8');
      if (graphql && !binary) {
        try {
          const message = JSON.parse(value);
          if (message?.type === 'connection_ack' && !subscribed) {
            subscribed = true;
            socket.send(graphql.subscribe);
          }
          if (message?.type === 'ping') {
            socket.send(JSON.stringify({ type: 'pong', payload: message.payload }));
            return;
          }
        } catch {}
      }
      send({ type: 'message', data: value, binary });
    });
    socket.on('error', () => send({ type: 'error' }));
    socket.once('close', (code, reason) => {
      clearInterval(heartbeat);
      this.sessions.delete(id);
      send({ type: 'close', code, reason: reason.toString() });
      if (!response.destroyed && !response.writableEnded) response.end();
    });
  }

  send(owner: string, id: string, body: unknown) {
    object(body);
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner || session.socket.readyState !== WebSocket.OPEN ||
      typeof body.message !== 'string' || Buffer.byteLength(body.message) > this.capacity.current.socketMessageKiB * 1024
    ) throw new BadRequestException('WebSocket session is unavailable');
    return new Promise<{ sent: true }>((resolve, reject) => {
      session.socket.send(body.message, (error) => {
        if (error) reject(new ServiceUnavailableException('WebSocket send failed'));
        else resolve({ sent: true });
      });
    });
  }
  onModuleDestroy() {
    for (const { socket } of this.sessions.values()) socket.terminate();
  }

}
