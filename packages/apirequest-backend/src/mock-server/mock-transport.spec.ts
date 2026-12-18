import { createServer, Server } from 'node:http';
import express from 'express';
import { MockServerController } from './mock-server.controller';
import request from 'supertest';
import { WebSocket } from 'ws';
import { EMPTY } from 'rxjs';
import { proxyMock, MockTransportService } from './mock-transport';
import { MockServerLoggingInterceptor } from './mock-server-logging.interceptor';
import {
  parseForward,
  normalizeIncoming,
  parseMockRules,
  explainMock,
} from './mock-engine';
const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as any).port),
    ),
  );
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
describe('Mock network workflows', () => {
  it('delays each event separately and cuts the stream inside a UTF-8 sequence', async () => {
    const app = express();
    const step = { action: 'sse', statusCode: 200, headers: {}, delayMs: 0, intervalMs: 5000,
      eventDelaysMs: [0, 45], disconnectAfterBytes: 16, body: 'data: a\n\ndata: 中' };
    const writtenAt: number[] = [];
    const controller = new MockServerController({} as any, {
      match: async () => ({ rule: { id: 'rule-stop' }, step, params: {} }),
    } as any);
    app.use((req, res) => {
      Object.assign(req, { mockServerId: 'mock1', mockServer: { ruleSet: {}, subdomain: 'mock1' } });
      const write = res.write.bind(res);
      res.write = ((...args: any[]) => {
        writtenAt.push(performance.now());
        return write(...args);
      }) as typeof res.write;
      void controller.handleMockRequest(req, res);
    });
    const server = createServer(app);
    const port = await listen(server);
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/mock/mock1/events', {signal: AbortSignal.timeout(2500)});
      const reader = response.body!.getReader();
      const chunks: Buffer[] = [];
      const consume = async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          chunks.push(Buffer.from(value));
        }
      };
      await expect(consume()).rejects.toThrow();
      expect(Buffer.concat(chunks)).toEqual(Buffer.from('data: a\n\ndata: 中').subarray(0, 16));
      // TCP can coalesce writes. Measure frame timing at the server.
      expect(writtenAt).toHaveLength(2);
      expect(writtenAt[1] - writtenAt[0]).toBeGreaterThanOrEqual(40);
    } finally {
      await close(server);
    }
  });
  it('forwards raw bytes, repeated query values and overrides without leaking hop headers', async () => {
    let received: any;
    const upstream = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        received = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks),
        };
        res.writeHead(201, { 'content-type': 'application/octet-stream' });
        res.end(Buffer.from([0, 255, 1]));
      });
    });
    const port = await listen(upstream);
    const app = express();
    app.use(express.raw({ type: () => true }));
    app.use((req, res) => {
      (req as any).rawBody = req.body;
      void proxyMock(
        req,
        res,
        parseForward({
          url: `http://127.0.0.1:${port}/v2`,
          path: '/rewritten/{{query.id}}',
          headers: { 'x-override': 'new' },
          removeHeaders: ['x-remove'],
        }),
        normalizeIncoming({
          method: req.method,
          path: req.originalUrl,
          headers: {},
          body: null,
        }),
        {},
        true,
      );
    });
    try {
      const reply = await request(app)
        .post('/source?id=7&tag=a&tag=b')
        .set('content-type', 'application/octet-stream')
        .set('x-api-key', 'private')
        .set('x-remove', 'secret')
        .set('x-override', 'old')
        .send(Buffer.from([0, 128, 255]));
      expect(reply.status).toBe(201);
      expect(reply.body).toEqual(Buffer.from([0, 255, 1]));
      expect(received).toMatchObject({
        method: 'POST',
        url: '/v2/rewritten/7?id=7&tag=a&tag=b',
        body: Buffer.from([0, 128, 255]),
      });
      expect(received.headers['x-remove']).toBeUndefined();
      expect(received.headers['x-api-key']).toBeUndefined();
      expect(received.headers['x-override']).toBe('new');
    } finally {
      await close(upstream);
    }
  });
  it.each(['direct', 'forward'])(
    'records and replays a %s body larger than 10 MiB',
    async (path) => {
      const payload = 'x'.repeat(10 * 1024 * 1024) + 'end';
      const upstream = createServer((req, res) => {
        res.setHeader('content-type', 'text/plain');
        req.pipe(res);
      });
      const upstreamPort = await listen(upstream);
      const logRequest = jest.fn(async (_entry: any) => {});
      const servers = {
        logRequest,
        incrementHitCount: jest.fn(async () => {}),
        getMockServer: async () => ({
          _tag: 'Right',
          right: { subdomain: 'test' },
        }),
      };
      const interceptor = new MockServerLoggingInterceptor(servers as any);
      const app = express();
      app.use(express.raw({ type: () => true, limit: '20mb' }));
      app.use((req, res) => {
        Object.assign(req, {
          mockServer: { subdomain: 'test' },
          mockServerId: 'test',
          rawBody: req.body,
        });
        interceptor.intercept(
          {
            switchToHttp: () => ({
              getRequest: () => req,
              getResponse: () => res,
            }),
          } as any,
          { handle: () => EMPTY },
        );
        if (path === 'forward') {
          void proxyMock(
            req,
            res,
            parseForward({ url: `http://127.0.0.1:${upstreamPort}` }),
            normalizeIncoming({ method: req.method, path: `/${path}` }),
            {},
            true,
          );
        } else {
          res.type('text/plain');
          res.write(req.body.subarray(0, 10 * 1024 * 1024));
          res.end(req.body.subarray(10 * 1024 * 1024));
        }
      });
      const server = createServer(app);
      const port = await listen(server);
      const transport = new MockTransportService(
        {} as any,
        {
          state: async () => {},
          log: async () => logRequest.mock.calls[0][0],
        } as any,
        servers as any,
        {} as any,
        { get: () => port } as any,
      );
      try {
        const result = (await transport.test('test', 'user', {
          method: 'POST',
          path: `/${path}`,
          headers: { 'content-type': 'text/plain' },
          body: payload,
        })) as { body: string };
        expect(result.body === payload).toBe(true);
        const entry = logRequest.mock.calls[0][0];
        expect(entry.requestBody === payload).toBe(true);
        expect(
          Buffer.from(entry.mockMatch.rawRequestBase64, 'base64').toString() ===
            payload,
        ).toBe(true);
        expect(entry.responseBody === payload).toBe(true);
        expect(entry.mockMatch.bodyTruncated).toBeFalsy();
        expect(entry.mockMatch.requestTruncated).toBeFalsy();
        const replay = (await transport.replay('test', 'user', 'log')) as {
          body: string;
        };
        expect(replay.body === payload).toBe(true);
      } finally {
        await Promise.all([close(server), close(upstream)]);
      }
    },
  );
  it('streams SSE and terminates forwarding loops', async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      setTimeout(() => res.end('data: second\n\n'), 20);
    });
    const port = await listen(upstream);
    const app = express();
    app.use((req, res) => {
      void proxyMock(
        req,
        res,
        parseForward({ url: `http://127.0.0.1:${port}` }),
        normalizeIncoming({ path: req.originalUrl }),
        {},
        true,
      );
    });
    try {
      const response = await request(app).get('/stream');
      expect(response.text).toBe('data: first\n\ndata: second\n\n');
      expect(
        (await request(app).get('/stream').set('x-apirequest-mock-hop', '3'))
          .status,
      ).toBe(508);
    } finally {
      await close(upstream);
    }
  });
  it('returns a gateway timeout when the upstream does not respond', async () => {
    const upstream = createServer((_req, res) => {
      const timer = setTimeout(() => res.end('late'), 1000);
      res.once('close', () => clearTimeout(timer));
    });
    const port = await listen(upstream);
    const app = express();
    app.use((req, res) => {
      void proxyMock(
        req,
        res,
        parseForward({ url: `http://127.0.0.1:${port}`, timeoutMs: 100 }),
        normalizeIncoming({ path: '/slow' }),
      );
    });
    try {
      expect((await request(app).get('/slow')).status).toBe(504);
    } finally {
      await close(upstream);
    }
  });
  it.each([
    { binary: false, secure: false },
    { binary: true, secure: false },
    { binary: false, secure: true },
  ])(
    'serves WebSocket pushes, replies and close (binary=$binary, secure=$secure)',
    async ({ binary, secure }) => {
      const rules = parseMockRules([
        {
          id: 'socket-rule',
          name: 'socket',
          path: '/chat',
          method: 'GET',
          secure,
          enabled: true,
          conditions: [],
          exhausted: 'repeat_last',
          steps: [
            {
              action: 'websocket',
              times: 1,
              delayMs: 0,
              intervalMs: 0,
              headers: {},
              websocket: {
                messages: [
                  binary ? { type: 'binary', data: 'AP8=' } : 'connected',
                ],
                matchers: [
                  {
                    operator: 'equals',
                    type: binary ? 'binary' : 'text',
                    value: binary ? 'AQI=' : 'ping',
                    replies: [
                      binary ? { type: 'binary', data: 'AwQ=' } : 'pong',
                    ],
                    close: true,
                  },
                ],
                closeCode: 1000,
              },
            },
          ],
        },
      ]);
      const server = createServer();
      const port = await listen(server);
      let logDone: () => void;
      const logged = new Promise<void>((resolve) => {
        logDone = resolve;
      });
      const recorded = jest.fn(async () => {
        logDone();
      });
      const service = new MockTransportService(
        { httpAdapter: { getHttpServer: () => server } } as any,
        {
          match: async (_id: string, req: any) => ({
            ...explainMock({ revision: 0, rules, hits: {} }, req).selection!,
            trace: [],
          }),
        } as any,
        {
          getMockServerBySubdomain: async () => ({
            _tag: 'Right',
            right: {
              id: 'server',
              subdomain: 'server',
              collectionID: '',
              ruleSet: {},
              isActive: true,
              isPublic: true,
            },
          }),
          logRequest: recorded,
          incrementHitCount:jest.fn(),
        } as any,
        {} as any,
        {
          get: (key: string) =>
            key === 'TRUST_PROXY' && secure ? 'true' : undefined,
        } as any,
      );
      const graphqlHandler = jest.fn((_req: any, socket: any) =>
        socket.end('HTTP/1.1 404 Not Found\r\n\r\n'),
      );
      server.on('upgrade', graphqlHandler);
      service.onApplicationBootstrap();
      try {
        const messages: string[] = [];
        await new Promise<void>((resolve, reject) => {
          const socket = new WebSocket(
            `ws://127.0.0.1:${port}/mock/server/chat`,
            { headers: { 'x-forwarded-proto': 'https' } },
          );
          socket.on('error', reject);
          socket.on('message', (data, isBinary) => {
            expect(isBinary).toBe(binary);
            messages.push(data.toString(binary ? 'base64' : 'utf8'));
            if (messages.length === 1)
              socket.send(binary ? Buffer.from([1, 2]) : 'ping');
          });
          socket.on('close', (code) => {
            try {
              expect(code).toBe(1000);
              resolve();
            } catch (error) {
              reject(error);
            }
          });
        });
        await logged;
        expect(messages).toEqual(
          binary ? ['AP8=', 'AwQ='] : ['connected', 'pong'],
        );
        expect(graphqlHandler).not.toHaveBeenCalled();
        expect(recorded).toHaveBeenCalledTimes(1);
      } finally {
        service.onModuleDestroy();
        await close(server);
      }
    },
  );
});
