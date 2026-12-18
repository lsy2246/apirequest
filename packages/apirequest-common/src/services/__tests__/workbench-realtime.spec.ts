import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ReadableStream } from "node:stream/web"
import { liveStatus, subscribeWorkbench, yieldBackendStream } from "../workbench-realtime.service"

const stops: (() => void)[] = []
beforeEach(() => {
  vi.stubEnv("VITE_BACKEND_API_URL", "https://example.test/v1/")
})
afterEach(() => {
  stops.splice(0).forEach((stop) => stop())
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("workbench shared transport", () => {
  it("follows another tab without opening a stream and takes over when the lock is released", async () => {
    const postMessage = vi.fn()
    const close = vi.fn()
    let message!: (data: unknown) => void
    class Channel {
      postMessage = postMessage
      close = close
      set onmessage(receive: (event: { data: unknown }) => void) {
        message = (data) => receive({ data })
      }
    }
    let takeOver!: () => Promise<void>
    const request = vi.fn((_name, _options, run) => {
      takeOver = run
      return new Promise(() => {})
    })
    vi.stubGlobal("navigator", { onLine: true, locks: { request } })
    vi.stubGlobal("BroadcastChannel", Channel)
    const fetch = vi.fn(async (_url, { signal }) => ({
      ok: true,
      headers: new Headers({ "content-type": "text/event-stream" }),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener("abort", () => controller.close())
          controller.enqueue(new TextEncoder().encode(
            'data: {"source":"backend","epoch":"a","seq":1,"topic":"*","kind":"resync","scopeId":"private"}\n\n'
          ))
        },
      }),
    }))
    vi.stubGlobal("fetch", fetch)
    const receive = vi.fn()
    const stop = subscribeWorkbench("backend", ["ai"], receive)
    stops.push(stop)
    expect(request).toHaveBeenCalledOnce()
    expect(postMessage).toHaveBeenCalledWith({ join: true })
    message({ joined: true, status: "live" })
    message({ joined: true, status: "live" })
    message({ kind: "invalidate", topic: "plans" })
    expect(receive).toHaveBeenCalledTimes(2)
    message({ kind: "invalidate", topic: "ai" })
    expect(receive).toHaveBeenCalledTimes(3)
    expect(liveStatus.backend).toBe("live")
    expect(yieldBackendStream()).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
    const running = takeOver()
    await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(4))
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith(
      "https://example.test/v1/workbench-mcp/events",
      expect.objectContaining({ headers: { "X-Workbench-Local": "1" } })
    )
    expect(postMessage).toHaveBeenLastCalledWith({ kind: "resync", topic: "*" })
    message({ join: true })
    expect(postMessage).toHaveBeenLastCalledWith({ joined: true, status: "live" })
    stop()
    await running
    expect(close).toHaveBeenCalledOnce()
  })

  it("yields only the backend stream and resumes only with active subscribers", () => {
    const signals: AbortSignal[] = []
    const fetch = vi.fn((_url: string, options: { signal: AbortSignal }) => {
      signals.push(options.signal)
      return new Promise(() => {})
    })
    vi.stubGlobal("fetch", fetch)
    expect(yieldBackendStream()).toBeUndefined()
    const stop = subscribeWorkbench("backend", ["capacity"], vi.fn())
    stops.push(stop, subscribeWorkbench("capture", ["capture"], vi.fn()))
    const resume = yieldBackendStream()!
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
    resume()
    resume()
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(signals[2].aborted).toBe(false)
    const afterLeaving = yieldBackendStream()!
    stop()
    afterLeaving()
    expect(signals[2].aborted).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it("shares one source connection and closes it after the last subscriber leaves", async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>
    let signal!: AbortSignal
    const fetch = vi.fn(
      async (_url: string, options: { signal: AbortSignal }) => {
        signal = options.signal
        return {
          ok: true,
          headers: new Headers({ "content-type": "text/event-stream" }),
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              stream =
                controller as unknown as ReadableStreamDefaultController<Uint8Array>
              signal.addEventListener(
                "abort",
                () => controller.error(new Error("aborted")),
                { once: true }
              )
            },
          }),
        }
      }
    )
    vi.stubGlobal("fetch", fetch)
    const a = vi.fn(),
      b = vi.fn()
    const stopA = subscribeWorkbench("capture", ["capture"], a)
    const stopB = subscribeWorkbench("capture", ["capture"], b)
    stops.push(stopA, stopB)
    await Promise.resolve()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      "/__workbench_capture/events",
      expect.objectContaining({ credentials: "omit" })
    )
    stream.enqueue(
      new TextEncoder().encode(
        `data: ${JSON.stringify({ schemaVersion: 1, source: "capture", epoch: "a", seq: 0, topic: "capture", kind: "resync" })}\n\n`
      )
    )
    await vi.waitFor(() => expect(a).toHaveBeenCalledTimes(2))
    expect(b).toHaveBeenCalledTimes(2)
    stopA()
    expect(signal.aborted).toBe(false)
    const online = vi.spyOn(navigator, "onLine", "get")
    online.mockReturnValue(false)
    window.dispatchEvent(new Event("offline"))
    expect(signal.aborted).toBe(true)
    online.mockReturnValue(true)
    window.dispatchEvent(new Event("online"))
    await Promise.resolve()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(signal.aborted).toBe(false)
    stopB()
    expect(signal.aborted).toBe(true)
    stops.length = 0
  })

  it("releases streams before a page is frozen and reconnects once when restored", async () => {
    const signals: AbortSignal[] = []
    const fetch = vi.fn(async (_url: string, options: { signal: AbortSignal }) => {
      signals.push(options.signal)
      return {
        ok: true,
        headers: new Headers({ "content-type": "text/event-stream" }),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            options.signal.addEventListener("abort", () => controller.error(new Error("aborted")), { once: true })
            controller.enqueue(new TextEncoder().encode(
              `data: ${JSON.stringify({ schemaVersion: 1, source: "capture", epoch: "a", seq: 0, topic: "*", kind: "resync" })}\n\n`
            ))
          },
        }),
      }
    })
    vi.stubGlobal("fetch", fetch)
    const receive = vi.fn()
    stops.push(subscribeWorkbench("capture", ["capture"], receive))
    await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(2))

    window.dispatchEvent(new Event("pagehide"))
    expect(signals[0].aborted).toBe(true)
    stops.push(subscribeWorkbench("capture", ["capture"], vi.fn()))
    window.dispatchEvent(new Event("online"))
    expect(fetch).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new Event("pageshow"))
    window.dispatchEvent(new Event("pageshow"))
    await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(3))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(signals[1].aborted).toBe(false)
  })
})
