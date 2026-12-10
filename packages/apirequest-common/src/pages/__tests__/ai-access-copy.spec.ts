import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, reactive, type App } from "vue"
import AIAccess from "../ai-access.vue"
import type { AIAccessState, AIAccessPageData } from "~/helpers/workbench-page-data"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  planProps: undefined as any,
  prepare: vi.fn(),
  planMounts: 0,
  write: vi.fn(),
  native: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  platform: { localDesktop: false },
  refresh: undefined as undefined | (() => Promise<void>),
  initialState: undefined as AIAccessPageData | undefined,
  options: undefined as { skipInitial?: boolean } | undefined,
  route: { path: "/ai-access", query: {} as Record<string, string> },
}))
vi.mock("~/platform", () => ({ platform: mocks.platform }))
vi.mock("vue-router", () => ({ useRoute: () => mocks.route }))
vi.mock("~/helpers/workbench-page-data", () => ({ takeWorkbenchPageData: () => mocks.initialState, loadAIAccessPageData: mocks.prepare }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string, values?: { page?: number }) => values?.page ? `${key} ${values.page}` : key }))
vi.mock("~/composables/toast", () => ({ useToast: () => mocks }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.native }))
vi.mock("~/helpers/workbench-mcp", () => ({ workbenchMcpAPI: mocks.api }))
vi.mock("~/composables/workbenchLive", () => ({
  provideWorkbenchLive: () => ({}),
  useWorkbenchLiveQuery: (_: unknown, load: () => Promise<void>, options: { skipInitial?: boolean }) => {
    mocks.refresh = load
    mocks.options = options
    return { invalidate: vi.fn() }
  },
}))
vi.mock("~/components/workbench/SavedPlans.vue", () => ({
  default: {
    props: ["initialData", "loadInitialData"],
    setup: (props: unknown) => {
      mocks.planProps = props
      mocks.planMounts++
      return () => h("div", { "data-testid": "saved-plans" }, "Saved plans")
    },
  },
}))
vi.mock("~/components/workbench/Select.vue", () => ({
  default: { render: () => null },
}))

let app: App | undefined
let target: HTMLElement
const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard")
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.platform.localDesktop = false
  mocks.initialState = undefined
  mocks.prepare.mockResolvedValue(undefined)
  mocks.planMounts = 0
  mocks.planProps = undefined
  mocks.route = reactive({ path: "/ai-access", query: {} })
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: mocks.write },
  })
  mocks.api.mockImplementation(async (path: string) =>
    path === "access"
      ? {
          enabled: true,
          mcpServers: {
            apirequest: mocks.platform.localDesktop
              ? {
                  url: "http://127.0.0.1:1234/mcp",
                  headers: { Authorization: "Bearer test" },
                }
              : { command: "node", args: [], env: { TOKEN: "test" } },
          },
        }
      : path === "automation/schedules" ? [] : path.startsWith("proposals?")
        ? { items: [], nextCursor: null }
        : {
            enabled: false,
            approvalRequired: true,
            pendingCount: 0,
            nextPendingExpiry: null,
            guide: {},
          }
  )
})
afterEach(() => {
  app?.unmount()
  vi.useRealTimers()
  if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor)
  else Reflect.deleteProperty(navigator, "clipboard")
})

async function mount(enable = true, refresh = true) {
  target = document.createElement("div")
  app = createApp(AIAccess)
  for (const name of ["HoppButtonPrimary", "HoppButtonSecondary"])
    app.component(
      name,
      defineComponent({
        props: ["label", "disabled", "loading"],
        setup: (props) => () =>
          h("button", { disabled: props.disabled }, props.label),
      })
    )
  app.component("HoppSmartConfirmModal", { render: () => null })
  app.component("HoppSmartSpinner", { render: () => null })
  app.mount(target)
  await vi.dynamicImportSettled()
  if (refresh) await mocks.refresh!()
  await nextTick()
  if (enable) {
    button("workbench_mcp.enable").click()
    await vi.waitFor(() => expect(target.textContent).toContain("action.copy"))
  }
}
function button(label: string) {
  return Array.from(target.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label
  )!
}

describe("AI connection state rendering", () => {
  const enabledState: AIAccessState = {
    enabled: true,
    approvalRequired: false,
    pendingCount: 0,
    nextPendingExpiry: null,
    guide: {},
  }

  it("renders the prepared status and controls together without an initial loading state", async () => {
    mocks.initialState = enabledState
    await mount(false, false)
    expect(target.textContent).toContain("workbench_mcp.enabled")
    expect(target.textContent).toContain("workbench_mcp.direct_notice")
    expect(target.textContent).not.toContain("state.loading")
    expect(button("workbench_mcp.rotate").disabled).toBe(false)
    expect(mocks.options?.skipInitial).toBe(true)
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("renders an empty prepared changes list without a second loading state", async () => {
    mocks.route.query = { tab: "changes" }
    mocks.initialState = { ...enabledState, proposals: { view: "changes", page: { items: [], nextCursor: null } } }
    await mount(false, false)
    expect(target.textContent).toContain("workbench_mcp.no_changes")
    expect(target.textContent).not.toContain("state.loading")
    expect(mocks.options?.skipInitial).toBe(true)
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("retains the status and control nodes while refreshing and applies the final state once", async () => {
    mocks.initialState = enabledState
    await mount(false, false)
    const rotate = button("workbench_mcp.rotate")
    let finish!: (state: AIAccessState) => void
    mocks.api.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const refreshing = mocks.refresh!()
    await nextTick()
    expect(button("workbench_mcp.rotate")).toBe(rotate)
    expect(target.textContent).not.toContain("state.loading")
    finish({ ...enabledState, enabled: false })
    await refreshing
    await nextTick()
    expect(target.textContent).toContain("workbench_mcp.disabled")
    expect(button("workbench_mcp.enable")).toBe(rotate)
    expect(target.textContent).not.toContain("state.loading")
  })

  it("refreshes an expired prefetched state through the existing expiry timer", async () => {
    mocks.initialState = { ...enabledState, expiresAt: Date.now() + 1000 }
    await mount(false, false)
    await vi.advanceTimersByTimeAsync(1100)
    expect(mocks.api.mock.calls.filter(([path]) => path === "state")).toEqual([["state", undefined, expect.any(AbortSignal)]])
    expect(target.textContent).toContain("workbench_mcp.disabled")
  })

  it("keeps the selected AI view when an inactive page sees another route's query", async () => {
    await mount(false)
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    mocks.route.path = "/documentation"
    mocks.route.query = { tab: "preview" }
    await nextTick()
    expect(button("workbench_mcp.changes_tab").getAttribute("aria-pressed")).toBe("true")
  })
})

describe("MCP connection copy", () => {
  it("waits for the web clipboard before showing success", async () => {
    let complete!: () => void
    mocks.write.mockReturnValueOnce(
      new Promise<void>((resolve) => (complete = resolve))
    )
    await mount()
    button("action.copy").click()
    await nextTick()
    expect(button("action.copy").disabled).toBe(true)
    expect(mocks.success).not.toHaveBeenCalled()
    complete()
    await vi.waitFor(() => expect(target.textContent).toContain("state.copied"))
    expect(mocks.write).toHaveBeenCalledWith(
      expect.stringContaining("[mcp_servers.apirequest]")
    )
    expect(mocks.success).toHaveBeenCalledWith("state.copied_to_clipboard")
  })
  it("shows a failure when the native clipboard rejects the configuration", async () => {
    mocks.platform.localDesktop = true
    mocks.native.mockRejectedValueOnce(new Error("Clipboard unavailable"))
    await mount()
    button("action.copy").click()
    await vi.waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith("error.copy_failed")
    )
    expect(mocks.native).toHaveBeenCalledWith("workbench_copy_text", {
      text: expect.stringContaining("http_headers"),
    })
    expect(mocks.success).not.toHaveBeenCalled()
    expect(button("action.copy").disabled).toBe(false)
  })
})

describe("MCP access error recovery", () => {
  it("releases loading after an enable failure and allows retry", async () => {
    await mount(false)
    mocks.api.mockRejectedValueOnce(new Error("Access service unavailable"))
    button("workbench_mcp.enable").click()
    await vi.waitFor(() =>
      expect(target.textContent).toContain("Access service unavailable")
    )
    expect(button("workbench_mcp.enable").disabled).toBe(false)
    button("workbench_mcp.enable").click()
    await vi.waitFor(() => expect(target.textContent).toContain("action.copy"))
    expect(target.textContent).not.toContain("Access service unavailable")
  })
})

describe("AI Access proposal loading", () => {
  it("opens the connection first and fetches proposal summaries and details on demand", async () => {
    const initial = mocks.api.getMockImplementation()!
    const summary = {
      id: "past",
      status: "applied",
      change: { entity: "request", operation: "update", reason: "Past change" },
    }
    mocks.api.mockImplementation(async (path: string) => {
      if (path === "proposals?view=changes")
        return { items: [summary], nextCursor: null }
      if (path === "proposals/past")
        return { ...summary, after: { title: "Full history detail" } }
      return initial(path)
    })
    await mount(false)
    expect(mocks.api.mock.calls.map(([path]) => path)).toEqual(["state"])
    await vi.waitFor(() => expect(button("workbench_mcp.enable").disabled).toBe(false))
    button("workbench_mcp.pending_tab").click()
    await vi.waitFor(() => expect(mocks.api.mock.calls.map(([path]) => path))
      .toContain("proposals?view=pending"))
    button("workbench_mcp.changes_tab").click()
    await vi.waitFor(() => expect(target.textContent).toContain("Past change"))
    expect(mocks.api.mock.calls.map(([path]) => path)).not.toContain(
      "proposals/past"
    )
    const details = target.querySelector<HTMLDetailsElement>(
      'details[name="workbench-proposal"]'
    )!
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    await vi.waitFor(() =>
      expect(target.textContent).toContain("Full history detail")
    )
  })
})

describe("AI tab switching", () => {
  it("keeps navigation between the title and every tab's content", async () => {
    await mount(false)
    for (const label of ["workbench_mcp.connection", "workbench_mcp.pending_tab", "workbench_mcp.changes_tab", "workbench_mcp.saved_plans"]) {
      button(label).click()
      await nextTick()
      const header = target.querySelector("header")!
      const nav = target.querySelector("nav")!
      expect(header.nextElementSibling).toBe(nav)
      for (const section of Array.from(target.querySelectorAll("section")))
        if (section.parentElement === nav.parentElement)
          expect(nav.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it("retains an empty loaded tab while its new request is pending", async () => {
    await mount(false)
    button("workbench_mcp.pending_tab").click()
    await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.no_pending"))
    button("workbench_mcp.connection").click()
    await nextTick()
    mocks.api.mockImplementation((path: string) => path.startsWith("proposals?")
      ? new Promise(() => {}) : Promise.resolve({ enabled: false, pendingCount: 0 }))
    button("workbench_mcp.pending_tab").click()
    await nextTick()
    expect(target.textContent).toContain("workbench_mcp.no_pending")
    expect(target.querySelector(".workbench-state-loading")).toBeNull()
  })

  it("shares hover and rapid tab requests and keeps results in their own tab", async () => {
    await mount(false)
    let finishPending!: (value: unknown) => void
    let finishChanges!: (value: unknown) => void
    mocks.api.mockImplementation((path: string) => new Promise(resolve => {
      if (path === "proposals?view=pending") finishPending = resolve
      if (path === "proposals?view=changes") finishChanges = resolve
    }))
    button("workbench_mcp.pending_tab").dispatchEvent(new Event("pointerenter"))
    button("workbench_mcp.pending_tab").click()
    await nextTick()
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    button("workbench_mcp.pending_tab").click()
    await nextTick()
    expect(mocks.api.mock.calls.filter(([path]) => path === "proposals?view=pending")).toHaveLength(1)
    finishChanges({ items: [{ id: "change", status: "applied", change: { reason: "Completed change" } }], nextCursor: null })
    await nextTick()
    expect(target.textContent).not.toContain("Completed change")
    finishPending({ items: [{ id: "pending", status: "pending", change: { reason: "Waiting proposal" } }], nextCursor: null })
    await vi.waitFor(() => expect(target.textContent).toContain("Waiting proposal"))
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    expect(target.textContent).toContain("Completed change")
    expect(target.textContent).not.toContain("Waiting proposal")
    expect(target.querySelector(".workbench-state-loading")).toBeNull()
  })

  it("shows the shell during preparation and consumes the state and selected list once", async () => {
    mocks.route.query = { tab: "changes" }
    let finish!: (state: AIAccessPageData) => void
    mocks.prepare.mockReturnValue(new Promise(resolve => { finish = resolve }))
    await mount(false, false)
    const loading = mocks.refresh!()
    await nextTick()
    expect(target.querySelector("header")?.nextElementSibling?.tagName).toBe("NAV")
    button("workbench_mcp.connection").click()
    await nextTick()
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    expect(mocks.api).not.toHaveBeenCalled()
    finish({ enabled: false, approvalRequired: true, pendingCount: 0, nextPendingExpiry: null, guide: {}, proposals: { view: "changes", page: { items: [], nextCursor: null } } })
    await loading
    await nextTick()
    expect(target.textContent).toContain("workbench_mcp.no_changes")
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("retries failed preparation through the panel retry action", async () => {
    mocks.prepare.mockRejectedValue(new Error("Connection unavailable"))
    await mount(false)
    expect(target.textContent).toContain("Connection unavailable")
    button("action.retry").click()
    await vi.waitFor(() => expect(button("workbench_mcp.enable").disabled).toBe(false))
    expect(target.textContent).not.toContain("Connection unavailable")
  })

  it("reuses the saved plans component after switching away and back", async () => {
    await mount(false)
    const prepared = target.querySelector('[data-testid="saved-plans"]')
    expect(prepared).not.toBeNull()
    expect(prepared?.parentElement?.style.display).toBe("none")
    button("workbench_mcp.saved_plans").click()
    await vi.dynamicImportSettled()
    await nextTick()
    const plans = target.querySelector('[data-testid="saved-plans"]')
    expect(plans).not.toBeNull()
    button("workbench_mcp.connection").click()
    await nextTick()
    expect(target.querySelector('[data-testid="saved-plans"]')).toBe(plans)
    expect(plans?.parentElement?.style.display).toBe("none")
    button("workbench_mcp.saved_plans").click()
    await nextTick()
    expect(target.querySelector('[data-testid="saved-plans"]')).toBe(plans)
    expect(plans).toBe(prepared)
    expect(plans?.parentElement?.style.display).toBe("")
    expect(mocks.planMounts).toBe(1)
  })
})

it("discards a pending-list response that predates an approval", async () => {
  const proposal = {
    id: "review",
    status: "pending" as const,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    change: { entity: "request" as const, operation: "update" as const, reason: "Review this change" },
  }
  mocks.route.query = { tab: "pending" }
  mocks.initialState = {
    enabled: true, approvalRequired: true, pendingCount: 1,
    nextPendingExpiry: null, guide: {},
    proposals: { view: "pending", page: { items: [proposal], nextCursor: null } },
  }
  await mount(false, false)
  let finishOldList!: (page: unknown) => void
  mocks.api.mockReturnValueOnce(new Promise(resolve => { finishOldList = resolve }))
  const oldRead = mocks.refresh!()
  await nextTick()
  expect(mocks.api).toHaveBeenLastCalledWith("proposals?view=pending", undefined, expect.any(AbortSignal))
  const original = mocks.api.getMockImplementation()!
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "proposals/review") return { ...proposal, after: {} }
    if (path === "proposals/review/decision") return { ...proposal, status: "applied" }
    return original(path)
  })
  const details = target.querySelector<HTMLDetailsElement>('details[name="workbench-proposal"]')!
  details.open = true
  details.dispatchEvent(new Event("toggle"))
  await vi.waitFor(() => expect(button("workbench_mcp.approve")).toBeDefined())
  button("workbench_mcp.approve").click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.no_pending"))
  finishOldList({ items: [proposal], nextCursor: null })
  await oldRead
  await nextTick()
  expect(target.textContent).not.toContain("Review this change")
  expect(target.textContent).toContain("workbench_mcp.no_pending")
})

it("reads fresh data when a server update arrives during a tab-triggered request", async () => {
  await mount(false)
  let finish!: (page: unknown) => void
  mocks.api.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  button("workbench_mcp.changes_tab").click()
  await nextTick()
  expect(mocks.api).toHaveBeenLastCalledWith("proposals?view=changes", undefined, expect.any(AbortSignal))
  const liveRefresh = mocks.refresh!()
  mocks.api.mockResolvedValue({
    items: [{ id: "latest", status: "applied", change: { reason: "Latest server change" } }],
    nextCursor: null,
  })
  finish({ items: [], nextCursor: null })
  await liveRefresh
  await nextTick()
  expect(target.textContent).toContain("Latest server change")
  expect(mocks.api.mock.calls.filter(([path]) => path === "proposals?view=changes")).toHaveLength(2)
})

it("passes a prepared overview to saved plans when opening the configs link", async () => {
  const overview = { plans: [{ id: "prepared-plan", name: "Prepared" }], schedules: [] }
  mocks.route.query = { tab: "configs" }
  mocks.initialState = {
    enabled: false, approvalRequired: true, pendingCount: 0,
    nextPendingExpiry: null, guide: {}, plans: overview,
  }
  await mount(false, false)
  expect(mocks.planProps.initialData).toEqual(overview)
  expect(mocks.api).not.toHaveBeenCalled()
})

it("paginates changes without appending and refreshes the selected page", async () => {
  const row = (id: string) => ({ id, status: "applied", change: { reason: `Change ${id}` } })
  await mount(false)
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "proposals?view=changes") return { items: [row("one")], nextCursor: "cursor-2" }
    if (path === "proposals?view=changes&cursor=cursor-2") return { items: [row("two")], nextCursor: "cursor-3" }
    if (path === "proposals?view=changes&cursor=cursor-3") return { items: [row("three")], nextCursor: null }
    return { items: [], nextCursor: null }
  })
  button("workbench_mcp.changes_tab").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change one"))
  expect(button("workbench_mcp.load_more")).toBeUndefined()
  expect(button("workbench.previous_page").disabled).toBe(true)
  button("workbench.next_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change two"))
  expect(target.textContent).not.toContain("Change one")
  expect(target.textContent).toContain("workbench_mcp.page_number 2")
  button("workbench.next_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change three"))
  expect(button("workbench.next_page").disabled).toBe(true)
  button("workbench.previous_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change two"))
  await mocks.refresh!()
  expect(mocks.api).toHaveBeenLastCalledWith("proposals?view=changes&cursor=cursor-2", undefined, expect.any(AbortSignal))
  button("workbench_mcp.pending_tab").click()
  await nextTick()
  button("workbench_mcp.changes_tab").click()
  await nextTick()
  expect(target.textContent).toContain("workbench_mcp.page_number 2")
  expect(target.textContent).toContain("Change two")
})

it("keeps the current page visible while the next page is pending or fails", async () => {
  await mount(false)
  mocks.api.mockResolvedValue({ items: [{ id: "one", status: "applied", change: { reason: "First page" } }], nextCursor: "next" })
  button("workbench_mcp.changes_tab").click()
  await vi.waitFor(() => expect(target.textContent).toContain("First page"))
  let fail!: (error: Error) => void
  mocks.api.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
  button("workbench.next_page").click()
  await nextTick()
  expect(target.textContent).toContain("First page")
  expect(target.querySelector('.workbench-state-loading')).toBeNull()
  expect(button("workbench.next_page").disabled).toBe(true)
  fail(new Error("Page unavailable"))
  await vi.waitFor(() => expect(target.textContent).toContain("Page unavailable"))
  expect(target.textContent).toContain("First page")
  expect(target.textContent).toContain("workbench_mcp.page_number 1")
  expect(button("workbench.next_page").disabled).toBe(false)
  mocks.api.mockResolvedValueOnce({ items: [], nextCursor: null })
  button("workbench.next_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.page_number 2"))
  expect(button("workbench.next_page").disabled).toBe(true)
  expect(button("workbench.previous_page").disabled).toBe(false)
})

it("hands the in-flight configs overview to the panel once while the page shell is visible", async () => {
  let finish!: (page: AIAccessPageData) => void
  mocks.prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  mocks.route.query = { tab: "configs" }
  await mount(false, false)
  const loading = mocks.planProps.loadInitialData()
  const overview = { plans: [{ id: "prepared-plan", name: "Prepared" }], schedules: [] }
  finish({ enabled: false, approvalRequired: true, pendingCount: 0, nextPendingExpiry: null, guide: {}, plans: overview })
  await expect(loading).resolves.toEqual(overview)
  await expect(mocks.planProps.loadInitialData()).resolves.toBeUndefined()
  expect(mocks.prepare).toHaveBeenCalledTimes(1)
})
