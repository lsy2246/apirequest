import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue"
import SavedPlans from "../SavedPlans.vue"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  list: vi.fn(),
  navigate: vi.fn(),
  start: vi.fn(),
  refresh: undefined as undefined | (() => Promise<void>),
  reports: undefined as any,
}))
vi.mock("vue-router", () => ({ useRouter: () => ({ push: mocks.navigate }) }))
vi.mock("dioc/vue", () => ({ useService: () => ({}) }))
vi.mock("~/modules/dioc", () => ({ getService: () => ({}) }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/workbenchCollections", () => ({
  useWorkbenchCollections: () => ({ entries: ref([]) }),
}))
vi.mock("~/composables/workbenchReports", () => ({
  useWorkbenchReports: () => ({ reports: mocks.reports }),
}))
vi.mock("~/composables/workbenchLive", () => ({
  useWorkbenchLiveQuery: (_: unknown, refresh: () => Promise<void>) => {
    mocks.refresh = refresh
  },
}))
vi.mock("~/helpers/workbench-mcp", () => ({
  listWorkbenchConfigs: mocks.list,
  workbenchMcpAPI: mocks.api,
  workbenchSchedulesAvailable: () => true,
}))
vi.mock("~/helpers/test-runner/recorded-run", () => ({
  startRunnerTab: mocks.start,
}))
vi.mock("~/helpers/RequestRunner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/helpers/RequestRunner")>()),
  captureInitialEnvironmentState: () => ({
    initialEnvironmentIndex: { type: "NO_ENV_SELECTED" },
    initialEnvID: "",
    initialEnvName: "",
    initialEnvs: { global: [], selected: [], temp: [] },
  }),
}))
vi.mock("~/newstore/environments", () => ({
  environmentsStore: { value: { environments: [] } },
  setSelectedEnvironmentIndex: vi.fn(),
}))
vi.mock("~/newstore/collections", () => ({
  cascadeParentCollectionForProperties: vi.fn(),
}))
vi.mock("../AutomationSchedule.vue", () => ({
  default: defineComponent({ setup: () => () => null }),
}))
vi.mock("../LoadTestPanel.vue", () => ({
  default: defineComponent({ setup: () => () => null }),
}))
vi.mock("~/components/http/test/RunnerModal.vue", () => ({
  default: defineComponent({ setup: () => () => null }),
}))

const plan = {
  id: "plan-1",
  name: "Gateway checks",
  config: {
    dimension: "gateway",
    selectedCaseIDs: [],
    selectedRequestIDs: ["request-1"],
    iterations: 1,
  },
  environmentID: null,
}
const pausedReport = {
  id: "report-1",
  kind: "automation",
  name: "Gateway checks",
  runTabID: "tab-1",
  createdAt: "2026-12-01T12:00:00Z",
  source: { collectionID: "collection-1", config: {}, planID: plan.id },
  recovery: {},
  canResume: true,
  summary: { completed: 2, failed: 0, elapsedMs: 100 },
  automation: {
    status: "interrupted",
    passedTests: 2,
    failedTests: 0,
    totalTests: 2,
  },
}

let app: App | undefined
function mountPlans() {
  const target = document.createElement("div")
  app = createApp(SavedPlans, { kind: "automation", allowScheduling: true })
  for (const name of ["HoppButtonPrimary", "HoppButtonSecondary"])
    app.component(
      name,
      defineComponent({
        props: ["label", "disabled"],
        emits: ["click"],
        setup:
          (props, { emit }) =>
          () =>
            h(
              "button",
              { disabled: props.disabled, onClick: () => emit("click") },
              props.label
            ),
      })
    )
  app.component(
    "HoppSmartConfirmModal",
    defineComponent({
      props: ["show"],
      emits: ["resolve"],
      setup:
        (props, { emit }) =>
        () =>
          props.show
            ? h(
                "button",
                { id: "confirm-delete", onClick: () => emit("resolve") },
                "confirm"
              )
            : null,
    })
  )
  app.component(
    "HoppSmartModal",
    defineComponent({
      setup:
        (_, { slots }) =>
        () =>
          h("div", { role: "dialog" }, slots.body?.()),
    })
  )
  app.component(
    "HoppSmartSpinner",
    defineComponent({ setup: () => () => null })
  )
  app.mount(target)
  return target
}
beforeEach(() => {
  mocks.reports = ref([pausedReport])
  mocks.list.mockResolvedValue([plan])
  mocks.api.mockResolvedValue([])
})
afterEach(() => {
  app?.unmount()
  app = undefined
  mocks.refresh = undefined
  vi.clearAllMocks()
})

it("shows the latest paused status but starts a new run from the plan", async () => {
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()

  expect(target.textContent).toContain("workbench.manual_run_paused")
  const run = [...target.querySelectorAll("button")].find(
    (item) => item.textContent === "test.run"
  )!
  expect(run.disabled).toBe(false)
  mocks.api.mockResolvedValueOnce(plan)
  run.click()
  await nextTick()
  expect(mocks.api).toHaveBeenCalledWith(
    "configs/automation/plan-1",
    undefined,
    expect.anything()
  )
  expect(mocks.start).not.toHaveBeenCalled()
})

it("keeps the start button available while the latest run is active", async () => {
  mocks.reports = ref([
    {
      ...pausedReport,
      automation: { ...pausedReport.automation, status: "running" },
    },
  ])
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  expect(target.textContent).toContain("workbench.manual_run_running")
  const runButton = [...target.querySelectorAll("button")].find(
    (item) => item.textContent === "test.run"
  )!
  expect(runButton.disabled).toBe(false)
})

it("prepares different plans independently", async () => {
  const second = { ...plan, id: "plan-2", name: "Pricing checks" }
  mocks.reports = ref([])
  mocks.list.mockResolvedValue([plan, second])
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  const resolutions = new Map<string, (value: typeof plan) => void>()
  mocks.api.mockImplementation((path: string) =>
    path.startsWith("configs/automation/")
      ? new Promise<typeof plan>((resolve) => resolutions.set(path, resolve))
      : Promise.resolve([])
  )
  const buttons = [...target.querySelectorAll("button")].filter(
    (item) => item.textContent === "test.run"
  )
  expect(buttons).toHaveLength(2)
  buttons[0].click()
  await nextTick()
  expect(buttons[0].disabled).toBe(true)
  expect(buttons[1].disabled).toBe(false)
  buttons[1].click()
  await nextTick()
  expect(buttons[1].disabled).toBe(true)
  expect(resolutions.size).toBe(2)
  resolutions.get("configs/automation/plan-1")!(plan)
  resolutions.get("configs/automation/plan-2")!(second)
  await Promise.resolve()
  await nextTick()
})

it("shows only the newest report status for a plan", async () => {
  mocks.reports = ref([
    pausedReport,
    {
      ...pausedReport,
      id: "report-2",
      createdAt: "2026-12-02T12:00:00Z",
      automation: { ...pausedReport.automation, status: "completed" },
      recovery: undefined,
      canResume: false,
    },
  ])
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  expect(target.textContent).toContain("workbench.manual_run_succeeded")
  expect(target.textContent).not.toContain("workbench.manual_run_paused")
})

it("shows a loading dialog as soon as settings is clicked", async () => {
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  let resolveConfig!: (value: typeof plan) => void
  mocks.api.mockImplementation((path: string) =>
    path === "configs/automation/plan-1"
      ? new Promise<typeof plan>((resolve) => (resolveConfig = resolve))
      : Promise.resolve([])
  )
  const settings = [...target.querySelectorAll("button")].find(
    (item) => item.textContent === "workbench_schedule.settings"
  )!
  settings.click()
  await nextTick()
  expect(target.querySelector('[role="dialog"]')).toBeTruthy()
  expect(target.textContent).toContain("state.loading")
  resolveConfig(plan)
  await Promise.resolve()
  await nextTick()
})

it("shows preparation immediately while the run configuration loads", async () => {
  mocks.reports = ref([])
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  let resolveConfig!: (value: typeof plan) => void
  mocks.api.mockImplementation((path: string) =>
    path === "configs/automation/plan-1"
      ? new Promise<typeof plan>((resolve) => (resolveConfig = resolve))
      : Promise.resolve([])
  )
  const run = [...target.querySelectorAll("button")].find(
    (item) => item.textContent === "test.run"
  )!
  run.click()
  await nextTick()
  expect(target.textContent).toContain("workbench.manual_run_preparing")
  expect(run.disabled).toBe(true)
  resolveConfig(plan)
  await Promise.resolve()
  await nextTick()
})

it("shows deletion progress immediately and preserves the plan on failure", async () => {
  mocks.reports = ref([])
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  let rejectDelete!: (error: Error) => void
  mocks.api.mockImplementation((path: string) =>
    path.endsWith("/delete")
      ? new Promise((_, reject) => (rejectDelete = reject))
      : Promise.resolve([])
  )
  const deleteButton = [...target.querySelectorAll("button")].find(
    (item) => item.textContent === "action.delete"
  )!
  deleteButton.click()
  await nextTick()
  target.querySelector<HTMLButtonElement>("#confirm-delete")!.click()
  await nextTick()
  expect(target.textContent).toContain("workbench_schedule.deleting")
  rejectDelete(new Error("network failed"))
  await Promise.resolve()
  await nextTick()
  expect(target.textContent).toContain("workbench_schedule.dimension_gateway")
  expect(target.textContent).toContain("network failed")
})
