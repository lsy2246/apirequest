import { beforeEach, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ configs: vi.fn(), api: vi.fn(), mock: vi.fn(), history: vi.fn() }))
vi.mock("../workbench-mcp", () => ({ listWorkbenchConfigs: mocks.configs, workbenchMcpAPI: mocks.api }))
vi.mock("../mockServer/rules", () => ({ mockRuleAPI: mocks.mock }))
vi.mock("../workbench-history-results", () => ({ queryWebHistory: mocks.history }))
vi.mock("../refresh-history", () => ({ refreshWebHistory: vi.fn() }))
beforeEach(() => { vi.resetModules(); vi.clearAllMocks() })

it("shares the schedule request and returns the plans while it is pending", async () => {
  const { loadAutomationOverview, prepareWorkbenchPage, takeWorkbenchPageData } = await import("../workbench-page-data")
  let finish!: (value: unknown) => void
  mocks.configs.mockResolvedValue([{ id: "plan" }])
  mocks.api.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const pending = prepareWorkbenchPage("/automation")!
  expect(prepareWorkbenchPage("/automation")).toBe(pending)
  const overview = await loadAutomationOverview()
  expect(overview?.plans).toEqual([{ id: "plan" }])
  expect(overview?.schedules).toBeInstanceOf(Promise)
  expect(takeWorkbenchPageData("/automation")).toBeUndefined()
  finish([{ planID: "plan" }])
  await expect(overview?.schedules).resolves.toEqual([{ planID: "plan" }])
  expect(mocks.configs).toHaveBeenCalledExactlyOnceWith("automation")
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith("automation/schedules")
  expect(prepareWorkbenchPage("/automation")).toBeUndefined()
})

it("retries failed preparation and preserves an empty list as valid initial data", async () => {
  const { prepareWorkbenchPage, takeWorkbenchPageData } = await import("../workbench-page-data")
  mocks.mock.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce([])
  await expect(prepareWorkbenchPage("/mock")).rejects.toThrow("offline")
  await prepareWorkbenchPage("/mock")
  expect(takeWorkbenchPageData("/mock")).toEqual([])
  expect(mocks.mock).toHaveBeenCalledTimes(2)
})

it("prepares the publication list once before mounting document management", async () => {
  const { prepareWorkbenchPage, takeWorkbenchPageData } = await import("../workbench-page-data")
  const entries = [{ id: "published", title: "Release notes" }]
  mocks.api.mockResolvedValueOnce(entries)
  const pending = prepareWorkbenchPage("/documentation")
  expect(prepareWorkbenchPage("/documentation")).toBe(pending)
  await pending
  expect(takeWorkbenchPageData("/documentation")).toEqual(entries)
  expect(prepareWorkbenchPage("/documentation")).toBeUndefined()
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith("publications")
})

it("allows the report request to start without blocking the plan snapshot", async () => {
  const { loadAutomationOverview, prepareAutomationReports } = await import("../workbench-page-data")
  let finishReports!: (value: unknown) => void
  mocks.configs.mockResolvedValue([{ id: "plan" }])
  mocks.api.mockImplementation((path: string) => path === "automation/reports"
    ? new Promise((resolve) => { finishReports = resolve })
    : Promise.resolve([{ planID: "plan" }]))

  const reports = prepareAutomationReports()
  await vi.dynamicImportSettled()
  const overview = await loadAutomationOverview()
  expect(overview?.plans).toEqual([{ id: "plan" }])
  await expect(overview?.schedules).resolves.toEqual([{ planID: "plan" }])
  expect(mocks.api).toHaveBeenCalledWith("automation/reports")
  finishReports([{ id: "report" }])
  await expect(reports).resolves.toEqual([{ id: "report" }])
})

it.each([undefined, "configs", "prompt"])("prepares only the AI connection state for tab %s", async (tab) => {
  const { prepareWorkbenchPage, takeWorkbenchPageData } = await import("../workbench-page-data")
  const state = {
    enabled: true, approvalRequired: false, pendingCount: 2,
    nextPendingExpiry: null, guide: {},
  }
  mocks.api.mockResolvedValue(state)
  await prepareWorkbenchPage("/ai-access", { tab })
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith("state")
  expect(takeWorkbenchPageData("/ai-access")).toMatchObject(state)
  expect(prepareWorkbenchPage("/ai-access")).toBeUndefined()
  expect(mocks.configs).not.toHaveBeenCalled()
})

it("prepares the selected AI list for a direct link without loading proposal details", async () => {
  const { prepareWorkbenchPage, takeWorkbenchPageData } = await import("../workbench-page-data")
  mocks.api.mockImplementation(async (path: string) => path === "state"
    ? { enabled: true, pendingCount: 0 }
    : { items: [], nextCursor: null })
  await prepareWorkbenchPage("/ai-access", { tab: "changes" })
  expect(mocks.api.mock.calls.map(([path]) => path)).toEqual(["state", "proposals?view=changes"])
  expect(takeWorkbenchPageData("/ai-access")?.proposals).toEqual({ view: "changes", page: { items: [], nextCursor: null } })
  expect(mocks.configs).not.toHaveBeenCalled()
})

it("shares in-flight AI route preparation with the mounted page", async () => {
  const { loadAIAccessPageData, prepareWorkbenchPage, takeWorkbenchPageData } = await import("../workbench-page-data")
  let finish!: (value: unknown) => void
  const state = { enabled: false, pendingCount: 0 }
  mocks.api.mockImplementation((path: string) => path === "state"
    ? new Promise(resolve => { finish = resolve })
    : Promise.resolve({ items: [], nextCursor: null }))
  const prepared = prepareWorkbenchPage("/ai-access", { tab: "pending" })
  const data = loadAIAccessPageData({ tab: "pending" })
  await vi.dynamicImportSettled()
  expect(mocks.api.mock.calls.map(([path]) => path)).toEqual(["state", "proposals?view=pending"])
  finish(state)
  await prepared
  expect(await data).toMatchObject({ ...state, proposals: { view: "pending", page: { items: [], nextCursor: null } } })
  expect(takeWorkbenchPageData("/ai-access")).toBeUndefined()
})

it("shares reports prepared on navigation focus and exposes the resolved snapshot", async () => {
  const { prefetchAutomationReports, prepareAutomationReports, getPreparedAutomationReports, clearPreparedAutomationReports } = await import("../workbench-page-data")
  const reports = [{ id: "report" }]
  mocks.api.mockResolvedValue(reports)
  prefetchAutomationReports()
  prefetchAutomationReports()
  await vi.dynamicImportSettled()
  const request = prepareAutomationReports()
  await request
  expect(getPreparedAutomationReports(request)).toEqual(reports)
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith("automation/reports", undefined, expect.any(AbortSignal))
  clearPreparedAutomationReports()
  expect(mocks.api.mock.calls[0][2].aborted).toBe(false)
})

it("cancels unused report preparation and reads again on the next entry", async () => {
  const { prefetchAutomationReports, prepareAutomationReports, clearPreparedAutomationReports } = await import("../workbench-page-data")
  mocks.api.mockResolvedValue([])
  prefetchAutomationReports()
  await vi.dynamicImportSettled()
  clearPreparedAutomationReports()
  expect(mocks.api.mock.calls[0][2].aborted).toBe(true)
  await prepareAutomationReports()
  expect(mocks.api).toHaveBeenCalledTimes(2)
})
