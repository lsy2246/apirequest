import express from 'express';
import { createServer, request, Server } from 'node:http';
import { once } from 'node:events';
import { AddressInfo } from 'node:net';
import { createCaptureProxy } from './capture-proxy';

const servers: Server[] = [];
async function listen(server: Server) {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});

it('forwards owner cookies, origin, raw bodies and response cookies before parsing', async () => {
  const upstream = await listen(createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.setHeader('Set-Cookie', '__Host-apirequest-capture=test; Secure; HttpOnly; Path=/');
    res.end(JSON.stringify({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }));
  }));
  const app = express();
  app.use(createCaptureProxy(upstream));
  app.use(express.json());
  const base = await listen(createServer(app));
  const response = await fetch(base + '/__workbench_capture/capture_api?test=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://workbench.test', Cookie: 'owner=secret', 'X-Workbench-Capture': '1' },
    body: '{"action":"status","input":{}}',
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('set-cookie')).toContain('HttpOnly');
  expect(await response.json()).toEqual({
    url: '/__workbench_capture/capture_api?test=1',
    headers: expect.objectContaining({ host: new URL(base).host, origin: 'https://workbench.test', cookie: 'owner=secret', 'x-workbench-capture': '1' }),
    body: '{"action":"status","input":{}}',
  });
});

it('forwards the first event immediately and releases the stream on disconnect', async () => {
  let disconnected!: () => void;
  const closed = new Promise<void>((resolve) => { disconnected = resolve; });
  const upstream = await listen(createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ready\n\n');
    res.on('close', disconnected);
  }));
  const app = express();
  app.use(createCaptureProxy(upstream));
  const base = await listen(createServer(app));
  await new Promise<void>((resolve, reject) => {
    const client = request(base + '/__workbench_capture/events', (response) => {
      response.once('data', (chunk) => {
        expect(chunk.toString()).toBe('data: ready\n\n');
        client.destroy();
        resolve();
      });
    });
    client.on('error', reject);
    client.end();
  });
  await closed;
});

it('reports missing or stopped control services as JSON and keeps other routes working', async () => {
  const stopped = createServer();
  const address = await listen(stopped);
  await new Promise<void>((resolve) => stopped.close(() => resolve()));
  for (const target of [undefined, address]) {
    const app = express();
    app.use(createCaptureProxy(target));
    app.use((_req, res) => res.send('page'));
    const base = await listen(createServer(app));
    const response = await fetch(base + '/__workbench_capture/auth');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'engine_unavailable' });
    expect(await (await fetch(base + '/capture')).text()).toBe('page');
    expect(await (await fetch(base + '/__workbench_capture_other')).text()).toBe('page');
  }
});

it.each(['https://127.0.0.1:3190', 'http://example.com', 'http://127.0.0.1:3190/path', 'http://owner:secret@127.0.0.1'])('rejects an invalid control origin %s', (url) => {
  expect(() => createCaptureProxy(url)).toThrow('loopback');
});
