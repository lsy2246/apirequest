import type { Router } from "vue-router"
import type { ActionCall } from "@apirequest/data"
import { v4 as uuid } from "uuid"
import { runWorkbenchSessionCommand } from "./workbench-update"
import { workbenchMcpAPI } from "./workbench-mcp"

export const sessionId = uuid()
export let workbenchRouter: Router | undefined

async function answer(message: { requestId: string; call: ActionCall }) {
  const { requestId, call } = message
  if (!requestId || call?.sessionId !== sessionId) return
  return runWorkbenchSessionCommand(async (allowed) => {
    await executeAndReply(requestId, call, allowed)
  })
}

async function executeAndReply(requestId: string, call: ActionCall, allowed: boolean) {
  let reply
  try {
    if (!allowed) throw new Error("Workspace update required. Reconnect after the update.")
    const { executeSessionAction, serializeWorkbenchResult } = await import("./workbench-session")
    reply = { requestId, result: serializeWorkbenchResult(await executeSessionAction(call)) }
  } catch (error) {
    reply = { requestId, error: String(error) }
  }
  const path = "sessions/" + sessionId + "/reply"
  const json = JSON.stringify(reply.result)
  // Keep a reply under the normal HTTP parser limit even for escaped text.
  const size = 128 * 1024
  if (json && json.length > size) {
    for (let offset = 0; offset < json.length; offset += size)
      await workbenchMcpAPI(path, {
        requestId,
        part: json.slice(offset, offset + size),
        offset,
        last: offset + size >= json.length,
      })
  } else await workbenchMcpAPI(path, reply)
}

async function connect(signal: AbortSignal) {
  const response = await fetch(
    import.meta.env.VITE_BACKEND_API_URL.replace(/\/$/, "") + "/workbench-mcp/sessions/" + sessionId,
    {
      headers: { "X-Workbench-Local": "1" },
      credentials: "omit",
      cache: "no-store",
      signal,
    }
  )
  if (!response.ok || !response.body) throw new Error("Session unavailable")
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += value
      let end
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (line) void answer(JSON.parse(line)).catch(console.error)
      }
    }
  } finally {
    await reader.cancel()
  }
}

export function bindWorkbenchSession(router: Router) {
  workbenchRouter = router
  if (!import.meta.env.VITE_WORKBENCH_WEB) return
  let controller: AbortController | undefined
  function start() {
    if (controller) return
    controller = new AbortController()
    const signal = controller.signal
    const listen = async () => {
      while (!signal.aborted) {
        try {
          await connect(signal)
        } catch {
          /* Retry after a restart. Never replay commands. */
        }
        await new Promise((resolve) => setTimeout(resolve, 3000))
      }
    }
    void listen()
  }
  window.addEventListener("pagehide", () => {
    controller?.abort()
    controller = undefined
  })
  window.addEventListener("pageshow", start)
  start()
}
