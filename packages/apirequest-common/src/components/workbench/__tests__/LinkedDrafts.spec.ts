import { afterEach, expect, it, vi } from "vitest"
import { createApp, nextTick, type App, type Component } from "vue"
import {
  getDefaultRESTRequest,
  HoppRESTResponseOriginalRequest,
} from "@apirequest/data"
import MockDraft from "../links/MockDraft.vue"
import { takeRules } from "~/helpers/mockServer/pending-rules"
import Plans from "../links/Plans.vue"

import AutomationReportStep from "../AutomationReportStep.vue"

const api = vi.hoisted(() => ({
  push: vi.fn(),
  open: vi.fn(),
  target: vi.fn(),
  cases: vi.fn(),
  mock: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  toast: vi.fn(),
}))
vi.mock("vue-router", () => ({ useRouter: () => ({ push: api.push }) }))
vi.mock("~/composables/workbenchReports", () => ({
  useWorkbenchReports: () => ({ reports: { value: [] } }),
}))
vi.mock("~/composables/workbenchRequestCases", () => ({
  useWorkbenchRequestCases: () => ({ loadRequest: api.cases }),
}))
vi.mock("~/modules/dioc", () => ({
  getService: () => ({ createNewTab: api.open }),
}))
vi.mock("~/services/tab/workspace-tabs", () => ({
  WorkspaceTabsService: class {},
}))
vi.mock("~/helpers/tab/saved-request", () => ({ savedRequest: api.target }))
vi.mock("~/newstore/collections", () => ({
  cascadeParentCollectionForProperties: () => ({}),
}))
vi.mock("~/components/lenses/StoredResponseBody.vue", () => ({
  default: { template: "<div/>" },
}))
vi.mock("~/helpers/test-runner/report", () => ({ collectAssertions: () => [] }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/toast", () => ({
  useToast: () => ({ success: api.toast }),
}))
vi.mock("~/helpers/mockServer/rules", () => ({ mockRuleAPI: api.mock }))
vi.mock("~/helpers/workbench-mcp", () => ({
  listWorkbenchConfigs: api.list,
  workbenchMcpAPI: api.get,
  workbenchSchedulesAvailable: () => true,
}))
let app: App
afterEach(() => {
  app?.unmount()
  document.body.replaceChildren()
  vi.resetAllMocks()
})
function mount(component: Component, props: Record<string, unknown>) {
  const el = document.createElement("div")
  app = createApp(component, props)
  app.component("HoppSmartModal", {
    template:
      '<div><button id="close" @click="$emit(\'close\')" /><slot name="body"/><slot name="footer"/></div>',
  })
  app.component("HoppButtonPrimary", {
    props: ["label"],
    template: '<button class="primary">{{label}}</button>',
  })
  document.body.appendChild(el)
  app.mount(el)
  return el
}
const base = {
  ...getDefaultRESTRequest(),
  id: "orders",
  endpoint: "https://api.test/orders",
}
const sample = {
  name: "ok",
  originalRequest: HoppRESTResponseOriginalRequest.parse(base),
  headers: [],
  body: '{"id":"value"}',
  status: "OK",
  code: 200,
}
const second = { ...sample, name: "busy", code: 429 }
const shared = {
  requestID: "orders",
  sample,
  example: "ok",
  responses: { ok: sample, busy: second },
}
const server = { id: "mock-1", name: "Demo", kind: "collection", rules: [] }

it("取消批量生成时只读服务列表", async () => {
  api.mock.mockResolvedValue([server])
  const close = vi.fn()
  const el = mount(MockDraft, { ...shared, onClose: close })
  await vi.waitFor(() => expect(el.querySelector("form")).toBeTruthy())
  el.querySelector<HTMLButtonElement>("#close")!.click()
  expect(close).toHaveBeenCalledOnce()
  expect(api.mock).toHaveBeenCalledTimes(1)
  expect(api.mock).toHaveBeenCalledWith()
})
it("批量生成只将停用草稿传给匹配服务的规则编辑器一次", async () => {
  api.mock.mockResolvedValue([server])
  const el = mount(MockDraft, shared)
  await vi.waitFor(() => expect(el.querySelectorAll("input")).toHaveLength(2))
  el.querySelectorAll("input")[1].click()
  await nextTick()
  el.querySelector("form")!.dispatchEvent(
    new Event("submit", { cancelable: true })
  )
  await vi.waitFor(() => expect(api.push).toHaveBeenCalledOnce())
  const { path, query } = api.push.mock.calls[0][0]
  expect(path).toBe("/mock")
  expect(query.server).toBe(server.id)
  expect(takeRules("other", query.token)).toBeUndefined()
  const rules = takeRules(server.id, query.token)!
  expect(rules.map((r) => [r.enabled, r.steps[0].statusCode])).toEqual([
    [false, 200],
    [false, 429],
  ])
  expect(takeRules(server.id, query.token)).toBeUndefined()
  expect(api.mock).toHaveBeenCalledTimes(1)
})
it("计划选择一次提交增删，调度参数留在服务端", async () => {
  api.list.mockResolvedValue(
    ["a", "b"].map((id) => ({
      id,
      name: id,
      config: { selectedRequestIDs: ["orders"], selectedCaseIDs: [id] },
    }))
  )
  const el = mount(Plans, {
    entry: { id: "b", name: "测试" },
    requestID: "orders",
  })
  await vi.waitFor(() => expect(el.querySelectorAll("input")).toHaveLength(2))
  for (const input of Array.from(el.querySelectorAll("input"))) {
    input.click()
    await nextTick()
  }
  await nextTick()
  el.querySelector<HTMLButtonElement>(".primary")!.click()
  expect(api.get).toHaveBeenCalledWith("automation/plan-cases", {
    requestID: "orders",
    caseID: "b",
    changes: [
      { id: "a", include: true },
      { id: "b", include: false },
    ],
  })
})

function click(el: HTMLElement, name: string) {
  const button = Array.from(el.querySelectorAll("button")).find(
    (x) => x.textContent?.trim() === name
  )
  expect(button).toBeDefined()
  button!.click()
}
it("报告失败可直接打开全新草稿，不会自动发送或覆盖源接口", async () => {
  const step = {
    name: "order",
    method: "POST",
    endpoint: "/order",
    passed: false,
    errors: ["failed"],
    sourceRequest: { id: "orders", caseID: "retry", name: "order" },
    requestSnapshot: {
      address: "https://example.test/order",
      method: "POST",
      headers: [],
      query: [{ key: "v", value: "42" }],
    },
  }
  const el = mount(AutomationReportStep, {
    tab: "result",
    failed: true,
    step,
    requestName: "Orders",
    caseName: "retry",
  })
  click(el, "draft.open")
  await vi.waitFor(() => expect(api.open).toHaveBeenCalledOnce())
  expect(api.open.mock.calls[0][0]).toMatchObject({
    requestModePreference: "debug",
    request: { endpoint: "" },
    debugRequest: {
      endpoint: step.requestSnapshot.address,
      params: [{ key: "v", value: "42" }],
    },
  })
  expect(api.target).not.toHaveBeenCalled()
  expect(api.get).not.toHaveBeenCalled()
})
