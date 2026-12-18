import { describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick } from "vue"
import { getDefaultRESTRequest, LoadTestRunner } from "@apirequest/data"
import LoadTestPanel from "../LoadTestPanel.vue"
import { executeNativeRun } from "~/helpers/native-workbench-run"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  prepare: vi.fn(),
  list: vi.fn(),
  add: vi.fn(),
  configurations: vi.fn(),
  reports: [] as any[],
}))
vi.mock("~/helpers/workbench-mcp", () => ({
  workbenchMcpAPI: mocks.api,
  listWorkbenchConfigs: mocks.list,
}))
vi.mock("~/helpers/service-capacity", () => ({
  readServiceCapacity: async () => {
    throw Error()
  },
}))
vi.mock("~/helpers/workbench-update", () => ({
  useWorkbenchUpdateBlocker: vi.fn(),
}))
vi.mock("~/helpers/load-test/prepare", () => ({
  prepareLoadTest: mocks.prepare,
}))
vi.mock("~/helpers/native-workbench-config", () => ({
  configurations: mocks.configurations,
}))
vi.mock("~/helpers/remote-collections", () => ({
  remoteCollectionLocation: () => ({ path: "0" }),
}))
vi.mock("~/helpers/test-runner/recorded-run", () => ({}))
vi.mock("~/helpers/RequestRunner", () => ({}))
vi.mock("~/services/test-runner/test-runner.service", () => ({}))
vi.mock("~/composables/workbenchRequestCases", () => ({}))
vi.mock("~/newstore/collections", () => ({
  cascadeParentCollectionForProperties: () => ({ headers: [] }),
}))
vi.mock("~/newstore/environments", () => ({
  getCurrentEnvironment: () => ({ id: "test-env" }),
}))
vi.mock("~/services/kernel-interceptor.service", () => ({
  KernelInterceptorService: class {},
}))
vi.mock("dioc/vue", () => ({ useService: () => ({}) }))
vi.mock("~/modules/dioc", () => ({ getService: () => ({}) }))
vi.mock("~/composables/workbenchReports", () => ({
  useWorkbenchReports: () => ({
    add: mocks.add,
    reports: { value: mocks.reports },
    ready: Promise.resolve(),
  }),
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))

const config = {
  mode: "requests",
  concurrency: 1,
  requests: 2,
  timeoutMs: 1000,
  durationSeconds: 10,
}
const plan = {
  id: "test-plan",
  name: "Test plan",
  requestID: "order",
  environmentID: "saved-env",
  config,
}
const saved = {
  ...getDefaultRESTRequest(),
  name: "Saved",
  endpoint: "https://example.test/saved",
}

describe("saved load plans", () => {
  it("saves current settings and uses the selected plan's request and environment for confirmation", async () => {
    mocks.list.mockResolvedValue([
      plan,
      { ...plan, id: "hidden", requestID: "other" },
    ])
    mocks.api.mockImplementation(async (path, body) =>
      path === "configs/load_test"
        ? { id: "new-plan", ...body }
        : { request: saved }
    )
    mocks.prepare.mockResolvedValue({ target: "https://example.test" })
    const app = createApp(LoadTestPanel, {
      requestId: "order",
      request: {
        ...saved,
        name: "New plan",
        endpoint: "https://example.test/dirty",
      },
    })
    const button = defineComponent({
      props: ["label"],
      setup: (props) => () => h("button", props.label),
    })
    app.component("HoppButtonSecondary", button)
    app.component("HoppButtonPrimary", button)
    app.component(
      "HoppSmartConfirmModal",
      defineComponent({ render: () => null })
    )
    const target = document.createElement("div")
    const click = (label: string) =>
      Array.from(target.querySelectorAll("button"))
        .find((b) => b.textContent === label)!
        .click()
    try {
      app.mount(target)
      const select = target.querySelector("select")!
      await vi.waitFor(() => expect(select.options.length).toBe(2))
      click("workbench.save_load_plan")
      await vi.waitFor(() => expect(select.value).toBe("new-plan"))
      expect(mocks.api).toHaveBeenCalledWith(
        "configs/load_test",
        expect.objectContaining({
          name: "New plan",
          environmentID: "test-env",
          requestID: "order",
        }),
        expect.anything()
      )
      select.value = plan.id
      select.dispatchEvent(new Event("change"))
      await nextTick()
      click("workbench.start_load_test")
      await vi.waitFor(() =>
        expect(mocks.prepare).toHaveBeenCalledWith(
          saved,
          undefined,
          expect.anything(),
          "saved-env"
        )
      )
    } finally {
      app.unmount()
    }
  })

  it("runs the selected plan through the native runner and records two attempts", async () => {
    mocks.configurations.mockImplementation(async (kind) =>
      kind === "load_test"
        ? [{ id: plan.id, data: plan }]
        : [
            {
              id: "order",
              data: { ...saved, collectionID: "root", protocol: "rest" },
            },
          ]
    )
    const execute = vi.fn(() => ({
      cancel: vi.fn(),
      response: Promise.resolve({ status: 200, durationMs: 10, bytes: 10 }),
    }))
    mocks.prepare.mockResolvedValue({ runner: new LoadTestRunner(execute) })
    const receipt = await executeNativeRun({
      action: "load_test.run",
      params: { planId: plan.id },
    })
    expect(receipt).toMatchObject({ taskId: expect.stringMatching(/^load:/) })
    await vi.waitFor(() =>
      expect(mocks.add).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "load",
          name: plan.name,
          summary: expect.objectContaining({ completed: 2, failed: 0 }),
        })
      )
    )
    expect(execute).toHaveBeenCalledTimes(2)
    expect(mocks.prepare).toHaveBeenLastCalledWith(
      saved,
      { headers: [] },
      expect.anything(),
      "saved-env"
    )
  })

  it("compares and exports the native report history", async () => {
    const run = {
      kind: "automation",
      id: "first",
      summary: { completed: 1, failed: 0, elapsedMs: 5 },
      steps: [{ name: "Read", passed: true }],
      recovery: { token: "hidden" },
    }
    mocks.reports.push(run, {
      ...run,
      id: "second",
      steps: [{ name: "Read", passed: false }],
    })
    expect(
      await executeNativeRun({
        action: "automation_report.compare",
        params: { baseId: "first", id: "second" },
      })
    ).toMatchObject({ changes: [{ kind: "regressed" }] })
    const file = await executeNativeRun({
      action: "automation_report.export",
      params: { id: "second" },
    })
    expect(file).toMatchObject({ fileName: "report-second.json" })
    expect(JSON.stringify(file)).not.toContain("hidden")
  })
})
