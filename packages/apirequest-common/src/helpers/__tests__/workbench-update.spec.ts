import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const notifyUpdate = vi.fn()
const save = vi.fn()
const blocked = vi.fn()

const oldBuild = "/assets/index-old.js"
const newBuild = "/assets/index-new.js"
const editor = { kind: "mock", serverID: "mock-1", panel: "edit", ruleID: "rule-1" } as const

let meta: HTMLMetaElement
let service: typeof import("../workbench-update")
const assign = vi.fn()
const replace = vi.fn()

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  sessionStorage.clear()
  meta = document.createElement("meta")
  meta.name = "apirequest-build"
  meta.content = oldBuild
  document.head.append(meta)
  vi.stubGlobal("location", {
    origin: "https://workspace.test", pathname: "/mock", search: "", hash: "", assign, replace,
  })
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ entry: newBuild })))
  blocked.mockReturnValue(false)
  save.mockResolvedValue(true)
  service = await import("../workbench-update")
  service.configureWorkbenchUpdate({ blocked, flush: save, notifyUpdate })
})

afterEach(() => {
  meta.remove()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe("automatic workbench updates", () => {
  it("loads the target route after saving the current workspace", async () => {
    expect(await service.updateWorkbenchBeforeOpening("/history?search=a#latest")).toBe("updating")
    expect(save).toHaveBeenCalledOnce()
    expect(assign).toHaveBeenCalledExactlyOnceWith("https://workspace.test/history?search=a#latest")
  })

  it("restores the requested editor once the new build loads", async () => {
    expect(await service.updateWorkbenchBeforeOpening("/mock", editor)).toBe("updating")
    expect(replace).toHaveBeenCalledExactlyOnceWith("https://workspace.test/mock")
    expect(service.takeWorkbenchUpdateIntent("mock")).toBeUndefined()
    meta.content = newBuild
    expect(service.takeWorkbenchUpdateIntent("mock")).toEqual(editor)
    expect(service.takeWorkbenchUpdateIntent("mock")).toBeUndefined()
  })

  it("keeps running requests and a failed draft save in the current page", async () => {
    blocked.mockReturnValue(true)
    expect(await service.updateWorkbenchBeforeOpening("/history")).toBe("blocked")
    expect(save).not.toHaveBeenCalled()
    blocked.mockReturnValue(false)
    save.mockResolvedValue(false)
    expect(await service.updateWorkbenchBeforeOpening("/history")).toBe("blocked")
    expect(assign).not.toHaveBeenCalled()
  })

  it("continues to work when the frontend matches or the version check fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ entry: oldBuild }))
    expect(await service.updateWorkbenchBeforeOpening("/history")).toBe("current")
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("offline"))
    expect(await service.updateWorkbenchBeforeOpening("/history", undefined, { force: true })).toBe("current")
    expect(save).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })
})

describe("workbench update scheduling", () => {
  let stop: () => void
  beforeEach(() => {
    vi.useFakeTimers()
    stop = service.watchWorkbenchUpdates(() => false)
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  it("preloads on a version change and waits for dialogs without polling", async () => {
    blocked.mockReturnValue(true)
    window.dispatchEvent(new Event("vite:preloadError"))
    await service.checkWorkbenchVersion()
    expect(document.querySelector('link[rel="prefetch"]')?.getAttribute("href")).toBe(newBuild)
    await vi.advanceTimersByTimeAsync(11000)
    expect(fetch).toHaveBeenCalledOnce()
    expect(replace).not.toHaveBeenCalled()
    blocked.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(4000)
    expect(save).toHaveBeenCalledOnce()
    expect(replace).toHaveBeenCalledExactlyOnceWith("https://workspace.test/mock")
  })

  it("does not reload mid-command or replay after the reply", async () => {
    const command = vi.fn(async (allowed: boolean) => {
      expect(allowed).toBe(true)
      await service.checkWorkbenchVersion(true)
      await vi.advanceTimersByTimeAsync(8000)
      expect(replace).not.toHaveBeenCalled()
      expect(await service.updateWorkbenchBeforeOpening("/capture")).toBe("blocked")
    })
    await service.runWorkbenchSessionCommand(command)
    await vi.advanceTimersByTimeAsync(4000)
    expect(command).toHaveBeenCalledOnce()
    expect(replace).toHaveBeenCalledOnce()
  })

  it("continues accepting MCP commands after a new build or a failed check", async () => {
    await service.checkWorkbenchVersion()
    const command = vi.fn().mockResolvedValue(undefined)
    await service.runWorkbenchSessionCommand(command)
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"))
    await service.checkWorkbenchVersion(true)
    await service.runWorkbenchSessionCommand(command)
    expect(command.mock.calls).toEqual([[true], [true]])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("only declines a new MCP command once the browser has committed to a reload", async () => {
    expect(await service.updateWorkbenchBeforeOpening("/mock")).toBe("updating")
    const command = vi.fn().mockResolvedValue(undefined)
    await service.runWorkbenchSessionCommand(command)
    expect(command).toHaveBeenCalledWith(false)
  })

  it("waits for an in-flight write before upgrading and never replays it", async () => {
    let finish!: (response: Response) => void
    vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve }))
    const write = service.workbenchFetch("/v1/action", { method: "POST", headers: { "X-Workbench-Local": "1" } })
    const headers = new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers)
    expect(headers.has("X-Workbench-Build")).toBe(false)
    expect(headers.get("X-Workbench-Local")).toBe("1")
    await service.checkWorkbenchVersion(true)
    await vi.advanceTimersByTimeAsync(8000)
    expect(replace).not.toHaveBeenCalled()
    finish(Response.json({ ok: true }))
    await write
    await vi.advanceTimersByTimeAsync(4000)
    expect(replace).toHaveBeenCalledOnce()
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === "/v1/action")).toHaveLength(1)
  })

  it("lets users save edits and send requests even if a draft cannot be flushed", async () => {
    save.mockResolvedValue(false)
    expect(await service.updateWorkbenchBeforeOpening("/mock")).toBe("blocked")
    for (const url of ["/v1/workbench-mock-rules/one", "/v1/auth/local-execute"]) {
      const result = Response.json({ ok: true })
      vi.mocked(fetch).mockResolvedValueOnce(result)
      expect(await service.workbenchFetch(url, { method: "POST" })).toBe(result)
    }
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(replace).not.toHaveBeenCalled()
    expect(notifyUpdate).not.toHaveBeenCalled()
  })

  it("reports an available update once without hiding errors or replaying writes", async () => {
    blocked.mockReturnValue(true)
    await service.checkWorkbenchVersion()
    for (const status of [404, 422]) {
      const response = Response.json({ message: "unknown field" }, { status })
      vi.mocked(fetch).mockResolvedValueOnce(response)
      const result = await service.workbenchFetch("/v1/action", { method: "POST" })
      expect(result.status).toBe(status)
      expect(await result.json()).toEqual({ message: "unknown field" })
    }
    expect(notifyUpdate).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(replace).not.toHaveBeenCalled()
  })

  it("does not report an update for a business error on the current build", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ entry: oldBuild }))
    await service.checkWorkbenchVersion()
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 400 }))
    await service.workbenchFetch("/v1/action", { method: "POST" })
    expect(notifyUpdate).not.toHaveBeenCalled()
  })

  it("does not finish a reload using a snapshot taken before a new operation", async () => {
    save.mockImplementationOnce(async () => {
      await service.workbenchFetch("/v1/action", { method: "POST" })
      return true
    })
    expect(await service.updateWorkbenchBeforeOpening("/mock")).toBe("blocked")
    expect(replace).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4000)
    expect(replace).toHaveBeenCalledOnce()
  })

  it("waits for background tasks after the first reply and allows cancellation", async () => {
    let finish!: () => void
    service.trackWorkbenchTask(new Promise<void>((resolve) => { finish = resolve }))
    await service.checkWorkbenchVersion(true)
    await vi.advanceTimersByTimeAsync(8000)
    expect(replace).not.toHaveBeenCalled()
    const run = vi.fn().mockResolvedValue(undefined)
    await service.runWorkbenchSessionCommand(run)
    expect(run).toHaveBeenLastCalledWith(true)
    finish()
    await vi.advanceTimersByTimeAsync(4000)
    expect(replace).toHaveBeenCalledOnce()
  })

  it("does not interrupt new user activity during a save", async () => {
    await service.checkWorkbenchVersion()
    save.mockImplementationOnce(async () => {
      window.dispatchEvent(new Event("input"))
      return true
    })
    await vi.advanceTimersByTimeAsync(3600)
    expect(replace).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3600)
    expect(replace).toHaveBeenCalledOnce()
  })
})
