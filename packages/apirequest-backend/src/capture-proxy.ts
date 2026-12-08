import { request } from 'node:http';
import type { RequestHandler } from 'express';

export function createCaptureProxy(controlURL?: string): RequestHandler {
  const target = controlURL ? new URL(controlURL) : undefined;
  if (target && (
    target.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(target.hostname) ||
    target.username || target.password || target.pathname !== '/' ||
    target.search || target.hash
  )) throw new Error('Capture control must use a loopback HTTP origin');

  return (req, res, next) => {
    if (!/^\/__workbench_capture(?:\/|$)/.test(req.path)) return next();
    const unavailable = () => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else res.status(503).set('Cache-Control', 'no-store').json({ error: 'engine_unavailable' });
    };
    if (!target) return unavailable();

    const upstream = request(target, {
      method: req.method,
      path: req.originalUrl,
      // The control service validates the original Host and Origin.
      headers: { ...req.headers, connection: 'close' },
    }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      res.flushHeaders();
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    // Idle event streams send heartbeats. A failed control process must not leave
    // requests hanging, and closing a browser must release its upstream stream.
    upstream.setTimeout(60000, () => upstream.destroy(new Error('capture_timeout')));
    upstream.on('error', unavailable);
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  };
}
