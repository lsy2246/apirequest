import { afterEach, expect, it, vi } from "vitest"
import { createApp, nextTick, type App } from "vue"
import type { CapturePage, CaptureWorkbenchData } from "~/helpers/workbench-capture"
import Workbench from "../Workbench.vue"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  refresh: undefined as (() => Promise<void>) | undefined,
}))
vi.mock("vue-router", () => ({ useRouter: () => ({}) }))
vi.mock("dioc/vue", () => ({ useService: () => ({}) }))
vi.mock("~/services/tab/workspace-tabs", () => ({ WorkspaceTabsService: class {} }))
vi.mock("~/helpers/request-as-curl", () => ({ requestAsCurl: vi.fn() }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/toast", () => ({ useToast: () => ({}) }))
vi.mock("~/composables/workbenchLive", () => ({
  useWorkbenchLiveQuery: (_topics: string[], refresh: () => Promise<void>) => {
    mocks.refresh = refresh
  },
}))
vi.mock("~/helpers/workbench-capture", async (importOriginal) => ({
  ...await importOriginal<typeof import("~/helpers/workbench-capture")>(),
  captureWorkbenchAPI: mocks.api,
}))

const initialData: CaptureWorkbenchData = {
  state: {
    revision: 1, systemProxy: false, service: "", server: true,
    capabilities: { local: false }, state: "stopped", archiveID: "current",
    error: "", proxy: "",
  },
  config: { rules: [], revision: 1 },
  page: { entries: [], total: 0, hosts: [], clients: [] },
}
let app: App | undefined

afterEach(() => {
  app?.unmount()
  mocks.refresh = undefined
  mocks.api.mockReset()
})

it("keeps an empty capture list visible during consecutive background refreshes", async () => {
  let finishPage!: (page: CapturePage) => void
  mocks.api.mockImplementation((path: string) =>
    path === "/archive_page"
      ? new Promise<CapturePage>((resolve) => { finishPage = resolve })
      : Promise.resolve(initialData.state)
  )
  const target = document.createElement("div")
  app = createApp(Workbench, { initialData })
  for (const name of ["HoppSmartSpinner", "HoppButtonPrimary", "HoppButtonSecondary", "HoppSmartConfirmModal"]) {
    app.component(name, { render: () => null })
  }
  app.mount(target)
  const empty = target.querySelector(".capture-rows > p")
  expect(empty?.textContent).toContain("workbench_capture.empty")

  for (let attempt = 0; attempt < 2; attempt++) {
    const requestCount = mocks.api.mock.calls.length
    const refresh = mocks.refresh!()
    await vi.waitFor(() => expect(mocks.api.mock.calls.length).toBe(requestCount + 2))
    expect(target.querySelector(".capture-list [aria-busy=true]")).toBeNull()
    expect(target.querySelector(".capture-rows > p")).toBe(empty)
    finishPage(initialData.page)
    await refresh
    await nextTick()
    expect(target.querySelector(".capture-rows > p")).toBe(empty)
  }
})
