import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { loadCaptureFirstPage } from "../workbench-capture"

const fetchMock = vi.fn()
const state = { state: "stopped", archiveID: "session-1", recording: false }
const config = { rules: [], revision: 3, archive: { dropped: 0 } }
const page = { entries: [{ id: "request-1" }], total: 1, hosts: [], clients: [] }
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" },
})
beforeEach(() => {
  vi.stubEnv("VITE_WORKBENCH_NATIVE", "")
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockReset()
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it("reads status and the first archive page directly without reading details", async () => {
  let finishPage!: (value: Response) => void
  fetchMock.mockImplementation(async (_url: string, options: RequestInit) => {
    const { action, input } = JSON.parse(String(options.body))
    if (action === "status") return response(state)
    if (action === "session_status") return response(config)
    expect(action).toBe("archive_page")
    expect(input).toMatchObject({ session: "session-1", offset: 0, limit: 200 })
    return new Promise<Response>((resolve) => { finishPage = resolve })
  })
  let finished = false
  const loading = loadCaptureFirstPage().then((value) => { finished = true; return value })
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
  expect(finished).toBe(false)
  finishPage(response(page))
  expect(await loading).toEqual({
    workbench: { state, config, page },
  })
})

it("returns a ready empty page when there is no capture session", async () => {
  fetchMock.mockResolvedValueOnce(response({ ...state, archiveID: undefined }))
    .mockResolvedValueOnce(response(config))
  expect((await loadCaptureFirstPage()).workbench?.page).toEqual({ entries: [], total: 0, hosts: [], clients: [] })
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it("exposes preparation errors for the retry UI and propagates cancellation", async () => {
  fetchMock.mockResolvedValueOnce(response({ error: "engine_unavailable" }, 503))
  expect(await loadCaptureFirstPage()).toEqual({ error: "engine_unavailable" })
  const controller = new AbortController()
  controller.abort()
  fetchMock.mockRejectedValueOnce(Error("aborted"))
  await expect(loadCaptureFirstPage(controller.signal)).rejects.toThrow("aborted")
})

it("keeps capture reads and writes available after discovering a new build", async () => {
  const meta = document.createElement("meta")
  meta.name = "apirequest-build"
  meta.content = "/assets/index-old.js"
  document.head.append(meta)
  try {
    const { checkWorkbenchVersion } = await import("../workbench-update")
    const { captureWorkbenchAPI } = await import("../workbench-capture")
    fetchMock.mockResolvedValueOnce(response({ entry: "/assets/index-next.js" }))
    await checkWorkbenchVersion(true)
    fetchMock.mockImplementation(async () => response(state))
    await captureWorkbenchAPI("status")
    await captureWorkbenchAPI("record", { recording: false })
    await captureWorkbenchAPI("stop")
    await captureWorkbenchAPI("record", { recording: true })
    await captureWorkbenchAPI("archive_delete", { session: "session-1" })
    expect(fetchMock).toHaveBeenCalledTimes(6)
  } finally {
    meta.remove()
  }
})
