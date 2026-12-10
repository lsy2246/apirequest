import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mcpCapture } from './mcp-capture';

it('calls only the configured loopback capture control with the workspace origin', async () => {
  const received: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, host: req.headers.host, origin: req.headers.origin, body: JSON.parse(body) });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"recording":false}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const config = {
      get: (key: string) => ({
        APIREQUEST_CAPTURE_CONTROL_URL: `http://127.0.0.1:${port}`,
        APIREQUEST_CAPTURE_ORIGIN: 'https://workspace.example',
      })[key],
    } as any;
    await expect(mcpCapture(config, 'status')).resolves.toEqual({ recording: false });
    expect(received).toEqual([{
      path: '/__workbench_capture/capture_api', host: 'workspace.example', origin: 'https://workspace.example', body: { action: 'status', input: {} },
    }]);
    await expect(mcpCapture({ get: () => 'http://capture.example' } as any, 'status')).rejects.toThrow('loopback');
    expect(received).toHaveLength(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
