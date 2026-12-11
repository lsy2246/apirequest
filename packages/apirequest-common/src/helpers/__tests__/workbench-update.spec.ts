import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
  service.configureWorkbenchUpdate({ blocked, flush: save })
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
