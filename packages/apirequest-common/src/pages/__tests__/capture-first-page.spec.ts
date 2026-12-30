import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp, type App } from "vue"
import Capture from "../capture.vue"

const mocks = vi.hoisted(() => ({
  prepared: undefined as typeof ready | { error: string } | undefined,
  load: vi.fn(),
  query: {} as Record<string, string>,
}))
vi.mock("vue-router", () => ({ useRoute: () => ({ query: mocks.query }) }))
vi.mock("~/helpers/workbench-page-data", () => ({
  takeWorkbenchPageData: () => mocks.prepared,
}))
vi.mock("~/helpers/workbench-capture", () => ({
  loadCaptureFirstPage: mocks.load,
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/workbenchLive", () => ({
  provideWorkbenchLive: vi.fn(),
}))
vi.mock("~/components/capture/Workbench.vue", () => ({
  default: {
    props: ["initialData", "initialTool"],
    template:
      '<section data-workbench :data-tool="initialTool">{{ initialData.page.total }}</section>',
  },
}))
let app: App | undefined
let root: HTMLElement
const ready = {
  workbench: {
    state: { state: "stopped" },
    config: { rules: [] },
    page: { total: 3 },
  },
}
function mount() {
  root = document.createElement("div")
  app = createApp(Capture)
  for (const name of ["HoppButtonPrimary", "HoppButtonSecondary"])
    app.component(name, {
      props: { label: { type: String, default: "" }, disabled: Boolean },
      template: '<button :disabled="disabled">{{ label }}</button>',
    })
  app.mount(root)
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.prepared = undefined
  mocks.query = {}
})
afterEach(() => app?.unmount())

it("mounts the prepared workbench immediately and avoids a duplicate initial read", () => {
  mocks.prepared = ready
  mount()
  expect(root.querySelector("[data-workbench]")?.textContent).toContain("3")
  expect(root.textContent).not.toContain("system_loading")
  expect(mocks.load).not.toHaveBeenCalled()
})

it.each(["system", "rules"])(
  "opens the linked capture tool %s with the prepared page",
  (tool) => {
    mocks.query = { tool }
    mocks.prepared = ready
    mount()
    expect(
      root.querySelector("[data-workbench]")?.getAttribute("data-tool")
    ).toBe(tool)
    expect(mocks.load).not.toHaveBeenCalled()
  }
)

it("loads the workbench directly without an unlock form", async () => {
  mocks.load.mockResolvedValue(ready)
  mount()
  await vi.waitFor(() =>
    expect(root.querySelector("[data-workbench]")).not.toBeNull()
  )
  expect(root.querySelector('input[type="password"]')).toBeNull()
  expect(mocks.load).toHaveBeenCalledOnce()
})

it("shows a preparation failure immediately and retries on demand", async () => {
  mocks.prepared = { error: "engine_unavailable" }
  mocks.load.mockResolvedValue(ready)
  mount()
  expect(root.textContent).toContain("engine_unavailable")
  expect(mocks.load).not.toHaveBeenCalled()
  root.querySelector("button")!.click()
  await vi.waitFor(() =>
    expect(root.querySelector("[data-workbench]")).not.toBeNull()
  )
  expect(mocks.load).toHaveBeenCalledOnce()
})
