import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, reactive, type App } from "vue"
import AIAccess from "../ai-access.vue"
import type { AIAccessState, AIAccessPageData } from "~/helpers/workbench-page-data"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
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
vi.mock("~/helpers/workbench-page-data", () => ({ takeWorkbenchPageData: () => mocks.initialState }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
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
  default: { render: () => null },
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
      : path.startsWith("proposals?")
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
    expect(mocks.api).toHaveBeenCalledExactlyOnceWith("state", undefined, expect.any(AbortSignal))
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
