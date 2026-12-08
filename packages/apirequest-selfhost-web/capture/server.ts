import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import { fileURLToPath } from "node:url"
import { createCaptureService, reply } from "./service"

const prefix = "/__workbench_capture"
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

export function createCaptureAccess(origin: string) {
  const expected = new URL(origin)
  if (
    expected.protocol !== "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(expected.hostname)
  )
    throw Error("Capture management requires HTTPS outside localhost")

  return (req: IncomingMessage, res: ServerResponse) => {
    // The workspace validates the browser connection before forwarding to this loopback listener.
    if (
      !loopback.has(req.socket.remoteAddress ?? "") ||
      req.headers.host !== expected.host ||
      req.headers["x-workbench-capture"] !== "1" ||
      (req.headers.origin !== undefined && req.headers.origin !== expected.origin) ||
      (req.method !== "GET" && req.headers.origin !== expected.origin)
    ) {
      reply(res, 403, { error: "forbidden" })
      return false
    }
    return true
  }
}

export function runCaptureServer() {
  const origin =
    process.env.APIREQUEST_CAPTURE_ORIGIN ?? "http://localhost:3190"
  const bind = process.env.APIREQUEST_CAPTURE_CONTROL_BIND ?? "127.0.0.1"
  if (bind !== "127.0.0.1" && bind !== "::1")
    throw Error("Capture control must listen on a loopback address")
  const authorize = createCaptureAccess(origin)
  process.env.APIREQUEST_CAPTURE_SERVER = "true"
  const root = process.env.APIREQUEST_CAPTURE_CA_DIR
  if (!root) throw Error("APIREQUEST_CAPTURE_CA_DIR is required")
  const service = createCaptureService(
    origin,
    process.env.APIREQUEST_CAPTURE_BACKEND_ORIGIN ?? origin,
    process.env.APIREQUEST_CAPTURE_EXECUTABLE ?? "mitmdump",
    root,
    {
      server: true,
      recorder: fileURLToPath(new URL("./engine/recorder.py", import.meta.url)),
    }
  )
  const server = createServer(async (req, res) => {
    try {
      const path = req.url?.split("?", 1)[0]
      if (path !== prefix && !path?.startsWith(prefix + "/")) {
        res.writeHead(404)
        res.end()
        return
      }
      if (authorize(req, res)) await service.handle(req, res)
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" })
        res.end('{"error":"engine_unavailable"}')
      } else res.destroy()
    }
  })
  server.requestTimeout = 60000
  server.headersTimeout = 15000
  server.listen(
    Number(process.env.APIREQUEST_CAPTURE_CONTROL_PORT ?? 3190),
    bind
  )
  // Prepare the control process while the service starts. Recording still
  // requires the explicit record command and does not resume after a restart.
  void service.initialize().catch(() => {
    console.error("Capture control initialization failed")
  })
  let closing = false
  const close = async () => {
    if (closing) return
    closing = true
    server.close()
    await service.close()
    server.closeAllConnections()
  }
  process.once("SIGTERM", () => void close())
  process.once("SIGINT", () => void close())
  return { server, close }
}

if (process.env.APIREQUEST_CAPTURE_SERVER_ENTRY === "true") runCaptureServer()
