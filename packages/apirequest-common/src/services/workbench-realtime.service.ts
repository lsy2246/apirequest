import { reactive } from "vue";
import { parseWorkbenchEvent, readWorkbenchEvents, type WorkbenchEvent } from "~/helpers/workbench-realtime";

export type LiveSource = "capture" | "backend"
type Status = "connecting" | "live" | "reconnecting" | "offline"
type Subscriber = { source: LiveSource; topics: string[]; receive: () => void }
type Connection = { controller: AbortController; close?: () => void; following?: boolean }
type Invalidation = Pick<WorkbenchEvent, "kind" | "topic">
const subscribers = new Set<Subscriber>()
const connections = new Map<string, Connection>()
let pageSuspended = false
export const liveStatus = reactive<Record<string, Status>>({})

const native = () =>
  !!import.meta.env.VITE_WORKBENCH_NATIVE ||
  window.__APIREQUEST_NATIVE__ === true
export const liveSourceKey = (source: LiveSource) =>
  native() ? "desktop" : source

function deliver(source: string, event: Invalidation) {
  for (const subscriber of subscribers) {
    if (liveSourceKey(subscriber.source) !== source) continue
    if (event.kind === "resync" || subscriber.topics.includes(event.topic))
      subscriber.receive()
  }
}

// JS-owned desktop configuration changes use the same invalidation path as IPC.
export function notifyWorkbenchChange(topic: string) {
  if (!native()) return
  for (const subscriber of subscribers) {
    if (subscriber.source === "backend" && subscriber.topics.includes(topic))
      subscriber.receive()
  }
}

function stop(key: string) {
  const connection = connections.get(key)
  if (!connection) return
  connections.delete(key)
  connection.controller.abort()
  connection.close?.()
  liveStatus[key] = "offline"
}

// On HTTP/1.1, long-lived streams in several tabs can occupy every connection
// to the origin. A waiting write can release this tab's slot until it settles.
export function yieldBackendStream() {
  const connection = connections.get("backend")
  if (!connection || connection.following) return
  stop("backend")
  return () => {
    // Reconnecting starts with a resync, including changes during the write.
    if ([...subscribers].some(({ source }) => source === "backend"))
      connect("backend", "backend")
  }
}

function connect(key: string, source: LiveSource) {
  if (pageSuspended || connections.has(key)) return
  if (key !== "desktop" && !navigator.onLine) {
    liveStatus[key] = "offline"
    return
  }
  const connection: Connection = { controller: new AbortController() }
  connections.set(key, connection)
  const signal = connection.controller.signal
  liveStatus[key] = "connecting"
  if (key === "desktop") {
    void import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const close = await listen("workbench-event", ({ payload }) => {
          if (signal.aborted) return
          try {
            deliver(key, parseWorkbenchEvent(payload))
          } catch {
            /* Ignore other IPC payloads. */
          }
        })
        if (signal.aborted) return close()
        connection.close = close
        liveStatus[key] = "live"
        deliver(key, { topic: "*", kind: "resync" })
      })
      .catch(() => {
        if (!signal.aborted) liveStatus[key] = "offline"
      })
    return
  }
  // Keep one HTTP stream per source across tabs. Only invalidation topics
  // cross the channel. Each subscriber reads its own authoritative data.
  let channel: BroadcastChannel | undefined
  const setStatus = (status: Status) => {
    liveStatus[key] = status
    channel?.postMessage({ status })
  }
  const run = async () => {
    connection.following = false
    let attempts = 0
    while (!signal.aborted) {
      try {
        const capture = source === "capture"
        const url = capture
          ? "/__workbench_capture/events"
          : `${import.meta.env.VITE_BACKEND_API_URL.replace(/\/$/, "")}/workbench-mcp/events`
        const send = () =>
          fetch(url, {
            credentials: "omit",
            cache: "no-store",
            signal,
            headers: capture
              ? { "X-Workbench-Capture": "1" }
              : { "X-Workbench-Local": "1" },
          })
        const response = await send()
        if (
          !response.ok ||
          !response.body ||
          !response.headers.get("content-type")?.includes("text/event-stream")
        )
          throw new Error("stream_unavailable")
        let ready = false
        let epoch = "",
          seq = -1
        await readWorkbenchEvents(response.body, (event) => {
          if (signal.aborted) return
          if (!ready) {
            ready = true
            attempts = 0
            setStatus("live")
          }
          if (
            event.epoch === epoch &&
            event.seq <= seq &&
            event.kind !== "resync"
          )
            return
          // A source epoch change or missed invalidation requires a complete reread.
          const kind = epoch && (epoch !== event.epoch || event.seq > seq + 1)
            ? "resync" : event.kind
          const change = { kind, topic: event.topic } satisfies Invalidation
          channel?.postMessage(change)
          deliver(key, change)
          epoch = event.epoch
          seq = event.seq
        })
        if (!signal.aborted) throw new Error("stream_closed")
      } catch {
        if (signal.aborted) break
        setStatus("reconnecting")
        const delay =
          Math.min(30000, 1000 * 2 ** Math.min(attempts++, 5)) +
          Math.random() * 300
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            signal.removeEventListener("abort", done)
            resolve()
          }
          const timer = setTimeout(done, delay)
          signal.addEventListener("abort", done, { once: true })
        })
      }
    }
  }
  if (!navigator.locks || typeof BroadcastChannel === "undefined") {
    void run()
    return
  }
  const name = `apirequest:events:${source}:${import.meta.env.VITE_BACKEND_API_URL}`
  const shared = new BroadcastChannel(name)
  channel = shared
  connection.following = true
  connection.close = () => shared.close()
  shared.onmessage = ({ data }) => {
    if (signal.aborted || !data) return
    if (!connection.following) {
      if (data.join) shared.postMessage({ joined: true, status: liveStatus[key] })
      return
    }
    // A restored tab may have missed changes while the owner stayed connected.
    // Only the joining tab needs a snapshot, not every existing follower.
    const resync = data.joined && data.status === "live" && liveStatus[key] === "connecting"
    if (data.status === "live" || data.status === "reconnecting" || data.status === "connecting")
      liveStatus[key] = data.status
    if (resync) deliver(key, { kind: "resync", topic: "*" })
    if ((data.kind === "resync" || data.kind === "invalidate") && typeof data.topic === "string")
      deliver(key, data)
  }
  shared.postMessage({ join: true })
  // Holding the lock for the stream's lifetime gives the next open tab
  // ownership on pagehide, disconnect or close. Reconnection starts with resync.
  void navigator.locks.request(name, { signal }, run).catch(() => {
    if (signal.aborted) return
    shared.close()
    channel = undefined
    void run()
  })
}

export function subscribeWorkbench(
  source: LiveSource,
  topics: string[],
  receive: () => void
) {
  const subscriber = { source, topics, receive }
  subscribers.add(subscriber)
  const key = liveSourceKey(source)
  connect(key, source)
  // Every subscription starts with an up-to-date snapshot.
  receive()
  return () => {
    subscribers.delete(subscriber)
    if (![...subscribers].some((entry) => liveSourceKey(entry.source) === key))
      stop(key)
  }
}

const offline = () => {
  if (!native()) for (const key of connections.keys()) stop(key)
}
const online = () => {
  for (const subscriber of subscribers)
    connect(liveSourceKey(subscriber.source), subscriber.source)
}
const suspendPage = () => {
  pageSuspended = true
  for (const key of connections.keys()) stop(key)
}
const resumePage = () => {
  pageSuspended = false
  online()
}
window.addEventListener("offline", offline)
window.addEventListener("online", online)
// A document kept in the back/forward cache retains its subscriptions. Release
// streaming HTTP connections before it is frozen, then resync when restored.
window.addEventListener("pagehide", suspendPage)
window.addEventListener("pageshow", resumePage)

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    window.removeEventListener("offline", offline)
    window.removeEventListener("online", online)
    window.removeEventListener("pagehide", suspendPage)
    window.removeEventListener("pageshow", resumePage)
    for (const key of connections.keys()) stop(key)
  })
