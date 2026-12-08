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

it("prepares only the AI connection state before the first render", async () => {
  const { prepareWorkbenchPage, takeWorkbenchPageData } = await import("../workbench-page-data")
  const state = {
    enabled: true, approvalRequired: false, pendingCount: 2,
    nextPendingExpiry: null, guide: {},
  }
  mocks.api.mockResolvedValue(state)
  await prepareWorkbenchPage("/ai-access")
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
