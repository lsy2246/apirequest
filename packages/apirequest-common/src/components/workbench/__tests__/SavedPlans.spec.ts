import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue"
import type { AutomationOverview } from "~/helpers/workbench-page-data"
import SavedPlans from "../SavedPlans.vue"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  list: vi.fn(),
  catalog: vi.fn(),
  navigate: vi.fn(),
  start: vi.fn(),
  refresh: undefined as undefined | (() => Promise<void>),
  verifyPlan: undefined as undefined | ((id: string, signal: AbortSignal) => Promise<unknown>),
  initialCatalog: undefined as Promise<unknown> | undefined,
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
  loadAutomationCaseCatalog: mocks.catalog,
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
  default: defineComponent({
    props: ["verifyPlan", "initialCatalog"],
    setup(props) {
      mocks.verifyPlan = props.verifyPlan
      mocks.initialCatalog = props.initialCatalog
      return () => h("div", { role: "dialog" })
    },
  }),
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
    dimension: "gateway" as const,
    selectedCaseIDs: [],
    selectedRequestIDs: ["request-1"],
    iterations: 1,
  },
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
function mountPlans(props: {
  initialData?: AutomationOverview
  loadInitialData?: () => Promise<AutomationOverview>
} = {}) {
  const target = document.createElement("div")
  app = createApp(SavedPlans, { kind: "automation", allowScheduling: true, ...props })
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
  mocks.catalog.mockResolvedValue({})
})
afterEach(() => {
  app?.unmount()
  app = undefined
  mocks.refresh = undefined
  mocks.verifyPlan = undefined
  mocks.initialCatalog = undefined
  vi.clearAllMocks()
})

it("prepares cases on settings focus and hands the same request to the editor", async () => {
  const target = mountPlans({ initialData: { plans: [plan], schedules: [] } })
  const settings = Array.from(target.querySelectorAll("button")).find(
    (button) => button.textContent === "workbench_schedule.settings"
  )!
  settings.dispatchEvent(new Event("focus"))
  expect(mocks.catalog).toHaveBeenCalledExactlyOnceWith(plan, expect.any(AbortSignal))
  settings.dispatchEvent(new Event("pointerenter"))
  expect(mocks.catalog).toHaveBeenCalledOnce()
  settings.click()
  await nextTick()
  expect(mocks.initialCatalog).toBe(mocks.catalog.mock.results[0].value)
  settings.dispatchEvent(new Event("blur"))
  expect(mocks.catalog.mock.calls[0][1].aborted).toBe(false)
})

it("cancels unused preparation when leaving settings and starts fresh on return", async () => {
  const target = mountPlans({ initialData: { plans: [plan], schedules: [] } })
  const settings = Array.from(target.querySelectorAll("button")).find(
    (button) => button.textContent === "workbench_schedule.settings"
  )!
  settings.dispatchEvent(new Event("pointerenter"))
  settings.dispatchEvent(new Event("pointerleave"))
  expect(mocks.catalog.mock.calls[0][1].aborted).toBe(true)
  settings.dispatchEvent(new Event("pointerenter"))
  expect(mocks.catalog).toHaveBeenCalledTimes(2)
})

it("retains prepared cases across an unchanged list refresh and discards them when the plan changes", async () => {
  const target = mountPlans({ initialData: { plans: [plan], schedules: [] } })
  const settings = Array.from(target.querySelectorAll("button")).find(
    (button) => button.textContent === "workbench_schedule.settings"
  )!
  settings.dispatchEvent(new Event("pointerenter"))
  mocks.list.mockResolvedValueOnce(JSON.parse(JSON.stringify([plan])))
  await mocks.refresh?.()
  await nextTick()
  expect(mocks.catalog.mock.calls[0][1].aborted).toBe(false)
  settings.dispatchEvent(new Event("focus"))
  expect(mocks.catalog).toHaveBeenCalledOnce()
  mocks.list.mockResolvedValueOnce([{ ...plan, config: { ...plan.config, selectedCaseIDs: ["new-case"] } }])
  await mocks.refresh?.()
  expect(mocks.catalog.mock.calls[0][1].aborted).toBe(true)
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
  mocks.api.mockResolvedValueOnce({ id: "run-1", status: "queued" })
  run.click()
  await nextTick()
  expect(mocks.api).toHaveBeenCalledWith(
    "automation/runs",
    { planID: "plan-1", requestID: expect.any(String) },
    expect.anything()
  )
  expect(mocks.start).not.toHaveBeenCalled()
  await vi.waitFor(() =>
    expect(target.textContent).toContain("workbench.manual_run_queued")
  )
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
  const resolutions = new Map<
    string,
    (value: { id: string; status: string }) => void
  >()
  mocks.api.mockImplementation((path: string, body: { planID: string }) =>
    path === "automation/runs"
      ? new Promise<{ id: string; status: string }>((resolve) =>
          resolutions.set(body.planID, resolve)
        )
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
  resolutions.get("plan-1")!({ id: "run-1", status: "queued" })
  resolutions.get("plan-2")!({ id: "run-2", status: "queued" })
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

it("opens the editor immediately and reuses the overview schedules", async () => {
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  mocks.api.mockClear()
  mocks.api.mockResolvedValue(plan)
  const settings = [...target.querySelectorAll("button")].find(
    (item) => item.textContent === "workbench_schedule.settings"
  )!
  settings.click()
  await nextTick()
  expect(target.querySelector('[role="dialog"]')).toBeTruthy()
  const signal = new AbortController().signal
  await expect(mocks.verifyPlan?.(plan.id, signal)).resolves.toMatchObject({ plan })
  expect(mocks.api.mock.calls).toEqual([["configs/automation/plan-1", undefined, signal]])
})

it("replaces the static placeholder as soon as plans arrive and keeps the pending schedules", async () => {
  const schedule = { planID: plan.id, environmentID: null, rule: null, nextRunAt: Date.now() + 60_000 }
  let finishSchedules!: (rows: typeof schedule[]) => void
  const schedules = new Promise<typeof schedule[]>((resolve) => { finishSchedules = resolve })
  const target = mountPlans({ loadInitialData: async () => ({ plans: [plan], schedules }) })
  const placeholder = () => target.querySelector('[data-testid="automation-plans-loading"]')
  expect(placeholder()).toBeTruthy()
  expect(target.querySelector(".workbench-state-loading")).toBeNull()
  const refresh = mocks.refresh?.()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_schedule.settings"))
  expect(placeholder()).toBeNull()
  expect(target.textContent).not.toContain("workbench_schedule.next_run")
  const summary = target.querySelector("h3 + p")!
  const summaryClass = summary.className

  const settings = Array.from(target.querySelectorAll("button")).find(
    (button) => button.textContent === "workbench_schedule.settings"
  )!
  settings.click()
  await nextTick()
  const signal = new AbortController().signal
  mocks.api.mockResolvedValueOnce(plan)
  const verification = mocks.verifyPlan?.(plan.id, signal)
  expect(mocks.api.mock.calls).toEqual([["configs/automation/plan-1", undefined, signal]])
  finishSchedules([schedule])
  await expect(verification).resolves.toEqual({ plan, schedule })
  await refresh
  await nextTick()
  expect(target.textContent).toContain("workbench_schedule.next_run")
  expect(target.querySelector("h3 + p")).toBe(summary)
  expect(summary.className).toBe(summaryClass)
  expect(mocks.list).not.toHaveBeenCalled()
})

it("keeps a prepared list usable when its pending schedules fail and retries just the schedules", async () => {
  let failSchedules!: (cause: Error) => void
  const schedules = new Promise<never>((_, reject) => { failSchedules = reject })
  const target = mountPlans({ initialData: { plans: [plan], schedules } })
  expect(target.textContent).toContain("workbench_schedule.settings")
  failSchedules(new Error("offline"))
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_schedule.load_failed"))
  expect(target.textContent).toContain("workbench_schedule.settings")
  expect(target.textContent).not.toContain("workbench_mcp.no_plans")
  mocks.api.mockResolvedValueOnce([{ planID: plan.id, nextRunAt: Date.now() + 60_000 }])
  const retry = Array.from(target.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "action.retry"
  )!
  retry.click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_schedule.next_run"))
  expect(target.textContent).not.toContain("workbench_schedule.load_failed")
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith("automation/schedules", undefined, expect.any(AbortSignal))
  expect(mocks.list).not.toHaveBeenCalled()
})

it("shows preparation immediately until the server accepts the run", async () => {
  mocks.reports = ref([])
  const target = mountPlans()
  await mocks.refresh?.()
  await nextTick()
  let resolveRun!: (value: { id: string; status: string }) => void
  mocks.api.mockImplementation((path: string) =>
    path === "automation/runs"
      ? new Promise<{ id: string; status: string }>(
          (resolve) => (resolveRun = resolve)
        )
      : Promise.resolve([])
  )
  const run = [...target.querySelectorAll("button")].find(
    (item) => item.textContent === "test.run"
  )!
  run.click()
  await nextTick()
  expect(target.textContent).toContain("workbench.manual_run_preparing")
  expect(run.disabled).toBe(true)
  resolveRun({ id: "run-1", status: "queued" })
  await Promise.resolve()
  await nextTick()
  expect(target.textContent).toContain("workbench.manual_run_queued")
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
  expect(target.querySelector("h3")?.textContent).toContain(plan.name)
  expect(target.textContent).not.toContain("workbench_schedule.dimension_gateway")
  expect(target.textContent).toContain("network failed")
})

it("keeps an empty plan editable but disables running it", async () => {
  const empty = { ...plan, config: { ...plan.config, selectedRequestIDs: [] } }
  const target = mountPlans({ initialData: { plans: [empty], schedules: [] } })
  expect(target.textContent).toContain("workbench_schedule.needs_setup")
  const buttons = Array.from(target.querySelectorAll("button"))
  const run = buttons.find(item => item.textContent === "test.run")!
  expect(run.disabled).toBe(true)
  run.click()
  expect(mocks.api).not.toHaveBeenCalled()
  expect(buttons.find(item => item.textContent === "workbench_schedule.settings")?.disabled).toBe(false)
})
