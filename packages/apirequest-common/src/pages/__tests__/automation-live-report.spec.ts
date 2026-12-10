import { afterEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue"
import type { WorkbenchReport } from "~/composables/workbenchReports"
import Automation from "../automation.vue"

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  refresh: undefined as undefined | (() => Promise<void>),
  mounts: 0,
  openNewPlan: vi.fn(),
  query: { report: "run" } as Record<string, string>,
}))
vi.mock("vue-router", () => ({
  useRoute: () => ({ path: "/automation", query: mocks.query }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("dioc/vue", () => ({
  useService: () => ({ getActiveTabs: () => ref([]), tabLoadErrors: new Map(), ensureTabLoaded: vi.fn() }),
}))
vi.mock("~/services/tab/workspace-tabs", () => ({
  WorkspaceTabsService: class {},
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/workbenchReports", () => ({
  useWorkbenchReports: () => ({ reports: ref([]), ready: Promise.resolve() }),
}))
vi.mock("~/composables/workbenchLive", () => ({
  provideWorkbenchLive: vi.fn(),
  useWorkbenchLiveQuery: (_: unknown, refresh: () => Promise<void>) => {
    mocks.refresh = refresh
    return { invalidate: () => void refresh() }
  },
}))
vi.mock("~/helpers/workbench-mcp", () => ({
  workbenchMcpAPI: mocks.request,
  workbenchSchedulesAvailable: () => true,
}))
vi.mock("~/components/workbench/SavedPlans.vue", () => ({
  default: defineComponent({
    setup(_, { expose }) {
      expose({ canCreatePlan: true, openNewPlan: mocks.openNewPlan })
      return () => h("section", { id: "saved-plans" })
    },
  }),
}))
vi.mock("~/components/workbench/Reports.vue", () => ({
  default: { render: () => null },
}))
vi.mock("~/components/workbench/AutomationRunControls.vue", () => ({
  default: { render: () => null },
}))
vi.mock("~/components/workbench/AutomationReportDialog.vue", () => ({
  default: defineComponent({
    props: ["report"],
    setup(props) {
      mocks.mounts++
      return () => {
        const report = props.report as WorkbenchReport | undefined
        return h("div", { id: "results" }, [
          ...(report?.steps ?? []).map(step => step.name), report?.automation?.status,
        ])
      }
    },
  }),
}))

let app: App | undefined
afterEach(() => {
  app?.unmount()
  mocks.query = { report: "run" }
  vi.clearAllMocks()
  vi.useRealTimers()
})

it("opens the plan editor from the overview header", async () => {
  mocks.query = {}
  const container = document.createElement("div")
  app = createApp(Automation)
  app.component("HoppButtonPrimary", defineComponent({
    props: { label: String, disabled: Boolean },
    setup: (props) => () => h("button", { disabled: props.disabled }, props.label),
  }))
  app.component("HoppButtonSecondary", { render: () => null })
  app.mount(container)
  await nextTick()

  const button = container.querySelector<HTMLButtonElement>(".workbench-page-header button")!
  expect(button.textContent).toBe("workbench_schedule.new")
  expect(button.disabled).toBe(false)
  expect(container.querySelector("#saved-plans")?.contains(button)).toBe(false)
  button.click()
  expect(mocks.openNewPlan).toHaveBeenCalledOnce()
})

it("renders completed steps during execution and keeps the result view mounted", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  let completed = 0
  let status = "running"
  mocks.request.mockImplementation(async (path: string) => {
    const tail = new URLSearchParams(path.split("?")[1]).get("after")
    const offset = Number(tail ?? 0)
    return {
    id: "run",
    kind: "automation",
    backendStored: true,
    name: "Suite",
    createdAt: "2026-12-04T00:00:00Z",
    updatedAt: `${status}-${completed}`,
    summary: { completed, failed: 0, elapsedMs: 0 },
    automation: {
      status,
      totalRequests: 2,
      passedTests: completed,
      failedTests: 0,
      totalTests: completed,
    },
    ...(path.endsWith("summary=1")
      ? {}
      : {
          ...(tail && { stepOffset: offset }),
          steps: Array.from({ length: completed - offset }, (_, index) => ({
            name: `Request ${offset + index + 1}`,
            passed: true,
            errors: [],
          })),
        }),
    }
  })
  const container = document.createElement("div")
  app = createApp(Automation)
  app.component("HoppButtonSecondary", { render: () => null })
  app.mount(container)
  await vi.advanceTimersByTimeAsync(0)
  expect(container.textContent).toContain("running")
  expect(mocks.request.mock.calls.map(([path]) => path)).toEqual([
    "automation/reports/run?summary=1",
  ])

  completed = 1
  await mocks.refresh!()
  await vi.dynamicImportSettled()
  await nextTick()
  expect(container.querySelector("#results")?.textContent).toContain(
    "Request 1"
  )
  expect(mocks.mounts).toBe(1)

  completed = 2
  await mocks.refresh!()
  expect(container.querySelector("#results")?.textContent).toContain(
    "Request 1"
  )
  expect(container.querySelector("#results")?.textContent).not.toContain(
    "Request 2"
  )
  await vi.advanceTimersByTimeAsync(750)
  expect(container.querySelector("#results")?.textContent).toContain(
    "Request 2"
  )
  expect(mocks.mounts).toBe(1)
  expect(mocks.request.mock.calls.some(([path]) => path === "automation/reports/run?after=1")).toBe(true)

  status = "passed"
  await mocks.refresh!()
  await nextTick()
  expect(container.querySelector("#results")?.textContent).toContain(
    "passed"
  )
  expect(mocks.mounts).toBe(1)
})
