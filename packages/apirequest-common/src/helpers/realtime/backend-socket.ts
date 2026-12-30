import { workbenchFetch } from "../workbench-update"
import { v4 as uuidV4 } from "uuid"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"

type GraphQLHandshake = { init: string; subscribe: string }

type SocketEvent =
  | { type: "open" | "error" | "heartbeat" }
  | { type: "message"; data: string; binary: boolean }
  | { type: "close"; code: number; reason: string }

type Socket = Pick<WebSocket, "onopen" | "onerror" | "onmessage" | "onclose" | "close" | "send"> & {
  readonly readyState: number
}

class BackendSocket implements Socket {
  onopen: Socket["onopen"] = null
  onerror: Socket["onerror"] = null
  onmessage: Socket["onmessage"] = null
  onclose: Socket["onclose"] = null
  readyState: number = WebSocket.CONNECTING
  private readonly id = uuidV4()
  private readonly abort = new AbortController()
  private sending = Promise.resolve()

  constructor(url: string, protocols: string[], graphql?: GraphQLHandshake) {
    void this.read(url, protocols, graphql)
  }

  private async read(url: string, protocols: string[], graphql?: GraphQLHandshake) {
    try {
      const response = await workbenchFetch(
        `${import.meta.env.VITE_BACKEND_API_URL}/workbench-mcp/execution/socket`,
        {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          headers: { "X-Workbench-Local": "1", "Content-Type": "application/json" },
          body: JSON.stringify({ url, protocols, id: this.id, graphql }),
          signal: this.abort.signal,
        }
      )
      if (!response.ok || !response.body) throw new Error("WebSocket relay failed")

      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ""
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        buffer += part.value
        for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
          const event: SocketEvent = JSON.parse(buffer.slice(0, newline))
          buffer = buffer.slice(newline + 1)
          if (this.abort.signal.aborted) return
          this.receive(event)
        }
      }
      this.finish(1006)
    } catch {
      if (!this.abort.signal.aborted) {
        this.onerror?.call(this as unknown as WebSocket, new Event("error"))
        this.finish(1006)
      }
    }
  }

  private receive(event: SocketEvent) {
    const socket = this as unknown as WebSocket
    if (event.type === "open") {
      this.readyState = WebSocket.OPEN
      this.onopen?.call(socket, new Event("open"))
    } else if (event.type === "message") {
      const data = event.binary ? new Blob([Uint8Array.from(atob(event.data), (byte) => byte.charCodeAt(0))]) : event.data
      this.onmessage?.call(socket, new MessageEvent("message", { data }))
    } else if (event.type === "close") {
      this.finish(event.code, event.reason)
    } else if (event.type === "error") {
      this.onerror?.call(socket, new Event("error"))
    }
  }

  send(message: string) {
    if (this.readyState !== WebSocket.OPEN) return
    this.sending = this.sending.then(async () => {
      await workbenchMcpAPI(`execution/socket/${this.id}/send`, { message }, this.abort.signal)
    }).catch(() => {
      if (this.readyState !== WebSocket.OPEN) return
      this.onerror?.call(this as unknown as WebSocket, new Event("error"))
      this.close()
    })
  }

  close() {
    this.abort.abort()
    this.finish(1000)
  }

  private finish(code: number, reason = "") {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.onclose?.call(this as unknown as WebSocket, new CloseEvent("close", { code, reason }))
  }
}

export function createExecutionSocket(url: string, protocols: string[], graphql?: GraphQLHandshake): Socket {
  return import.meta.env.VITE_WORKBENCH_WEB ? new BackendSocket(url, protocols, graphql) : new WebSocket(url, protocols)
}
