import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, type App } from "vue"
import { BehaviorSubject } from "rxjs"
import { getDefaultRESTRequest } from "@apirequest/data"
import Personal from "../Personal.vue"
import { isFetchingHistoryStoreStatus, isHistoryStoreEnabled, hasErrorFetchingHistoryStoreStatus } from "~/lib/sync/history/status"

const mocks = vi.hoisted(() => ({
  query: vi.fn(), detail: vi.fn(), remove: vi.fn(), star: vi.fn(), clear: vi.fn(),
  ensureTabs: vi.fn(), ensureCollections: vi.fn(), createTab: vi.fn(), push: vi.fn(),
  action: vi.fn(), error: vi.fn(), refresh: vi.fn(),
}))
vi.mock("~/platform", () => ({ platform: { auth: { localSessionState: { value: "ready" } } } }))
vi.mock("~/newstore/history", () => ({
  restHistory$: new BehaviorSubject([]), graphqlHistory$: new BehaviorSubject([]),
}))
vi.mock("~/helpers/refresh-history", () => ({ refreshWebHistory: mocks.refresh }))
vi.mock("~/lib/sync/history/status", async () => {
  const { ref } = await import("vue")
  return { isHistoryStoreEnabled: ref(true), isFetchingHistoryStoreStatus: ref(false), hasErrorFetchingHistoryStoreStatus: ref(false) }
})
vi.mock("~/lib/sync/history/native", async () => ({ nativeHistoryRevision: (await import("vue")).ref(0), queryNativeHistory: vi.fn() }))
vi.mock("~/helpers/workbench-history-results", () => ({ queryWebHistory: mocks.query, readWebHistoryEntry: mocks.detail }))
vi.mock("~/lib/sync/history/api", () => ({
  removeRequestFromHistory: mocks.remove, toggleHistoryStarStatus: mocks.star, deleteAllUserHistory: mocks.clear,
}))
vi.mock("~/services/tab/workspace-tabs", () => ({ WorkspaceTabsService: class {} }))
vi.mock("~/services/initialization.service", () => ({ InitializationService: class {} }))
vi.mock("dioc/vue", () => ({ useService: () => ({
  ensureWorkspaceTabs: mocks.ensureTabs, ensureWorkspaceCollections: mocks.ensureCollections,
  getTabs: () => [], createNewTab: mocks.createTab,
}) }))
vi.mock("vue-router", () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key, useFullI18n: () => ({ locale: { value: "en" } }) }))
vi.mock("~/composables/toast", () => ({ useToast: () => ({ error: mocks.error, success: vi.fn() }) }))
vi.mock("~/helpers/actions", () => ({ defineActionHandler: vi.fn(), invokeAction: mocks.action }))
vi.mock("../ResultDialog.vue", () => ({
  default: defineComponent({
    props: ["historyId"],
    setup: (props) => () => h("div", { "data-result": props.historyId }),
  }),
}))
vi.mock("~/components/workbench/State.vue", () => ({ default: { props: ["title"], template: '<div>{{ title }}<slot /></div>' } }))
vi.mock("../rest/Card.vue", () => ({ default: defineComponent({
  props: ["entry"], emits: ["use-entry", "delete-entry", "toggle-star", "add-to-collection"],
  setup(props, { emit }) {
    return () => h("div", { "data-row": props.entry.id }, [
      h("span", props.entry.request.endpoint),
      ...["use-entry", "delete-entry", "toggle-star", "add-to-collection"].map((event) => h("button", {
        "data-action": event, onClick: () => emit(event as "use-entry"),
      }, event)),
    ])
  },
}) }))

let app: App
let root: HTMLDivElement
function entry(id: string) {
  return { v: 1, id, star: false, updatedOn: new Date(), request: { ...getDefaultRESTRequest(), endpoint: `https://${id}.test` }, responseMeta: { statusCode: 200, duration: 1 } }
}
async function settle() {
  await vi.dynamicImportSettled()
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
}
async function mount() {
  root = document.createElement("div")
  app = createApp(Personal)
  app.directive("tippy", {})
  app.component("tippy", { template: '<div><slot /><slot name="content" :hide="() => {}" /></div>' })
  app.component("HoppButtonSecondary", { props: ["label", "disabled"], template: '<button :disabled="disabled">{{ label }}<slot /></button>' })
  app.component("HoppSmartRadioGroup", { props: ["modelValue", "radios"], emits: ["update:modelValue"], template: '<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in radios" :value="item.value">{{ item.label }}</option></select>' })
  app.component("HoppSmartConfirmModal", { props: ["show"], emits: ["resolve"], template: '<button v-if="show" data-confirm @click="$emit(\'resolve\')">confirm</button>' })
  app.component("icon-lucide-chevron-right", { render: () => null })
  app.mount(root)
  await settle()
}
async function click(selector: string) {
  const button = root.querySelector<HTMLButtonElement>(selector)
  expect(button).not.toBeNull()
  button!.click()
  await settle()
}
beforeEach(() => {
  vi.clearAllMocks()
  isFetchingHistoryStoreStatus.value = false
  isHistoryStoreEnabled.value = true
  hasErrorFetchingHistoryStoreStatus.value = false
  mocks.query.mockResolvedValue({ entries: [entry("first")], next: { id: "first", executedAt: 1000 } })
  mocks.detail.mockResolvedValue(entry("full"))
  for (const mutation of [mocks.star, mocks.remove, mocks.clear]) mutation.mockResolvedValue({ _tag: "Right", right: {} })
})
afterEach(() => app?.unmount())

it("shows loaded records while the recording setting is still loading", async () => {
  isFetchingHistoryStoreStatus.value = true
  isHistoryStoreEnabled.value = false
  await mount()
  expect(root.textContent).toContain("https://first.test")
  expect(root.textContent).not.toContain("state.loading")
  expect(root.textContent).not.toContain("history.disabled")
  await click('[data-action="use-entry"]')
  expect(root.querySelector('[data-result="first"]')).not.toBeNull()
  expect(mocks.detail).not.toHaveBeenCalled()
  expect(mocks.createTab).not.toHaveBeenCalled()
  expect(mocks.push).not.toHaveBeenCalled()
})

it("loads summaries only, pages with a cursor, and restores full details via Open request", async () => {
  await mount()
  expect(root.textContent).toContain("https://first.test")
  expect(mocks.detail).not.toHaveBeenCalled()
  expect(mocks.refresh).not.toHaveBeenCalled()
  mocks.query.mockResolvedValueOnce({ entries: [entry("second")], next: null })
  await click('[data-testid="history-next-page"]')
  expect(mocks.query.mock.calls.at(-1)![0].before).toEqual({ id: "first", executedAt: 1000 })
  const openRequest = root.querySelector('[data-testid="history-open-request"]')
  expect(openRequest?.textContent).toBe("history_results.open_request")
  await click('[data-testid="history-open-request"]')
  expect(mocks.detail).toHaveBeenCalledWith("second")
  expect(mocks.createTab).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ endpoint: "https://full.test" }) }))
  expect(mocks.push).toHaveBeenCalledWith("/")
})

it("loads full headers and body before saving a history entry to a collection", async () => {
  await mount()
  const full = entry("first")
  full.request.headers = [{ key: "x-test", value: "complete", active: true, description: "" }]
  mocks.detail.mockResolvedValue(full)
  await click('[data-action="add-to-collection"]')
  expect(mocks.action).toHaveBeenCalledWith("request.save-as", { requestType: "rest", request: full.request })
  expect(mocks.ensureCollections).toHaveBeenCalledOnce()
})

it("searches the server and applies the starred filter before paging", async () => {
  await mount()
  const input = root.querySelector("input")!
  input.value = "body-only-value"
  input.dispatchEvent(new Event("input"))
  await new Promise((resolve) => setTimeout(resolve, 220))
  expect(mocks.query.mock.calls.at(-1)![0]).toMatchObject({ search: "body-only-value", before: undefined })
  const select = root.querySelector("select")!
  select.value = "STARRED"
  select.dispatchEvent(new Event("change"))
  await settle()
  expect(mocks.query.mock.calls.at(-1)![0]).toMatchObject({ starred: true, before: undefined })
})

it("uses server mutations for summary rows and reports failures without dropping the row", async () => {
  await mount()
  await click('[data-action="toggle-star"]')
  expect(mocks.star).toHaveBeenCalledWith("first")
  mocks.remove.mockResolvedValueOnce({ _tag: "Left", left: "failed" })
  await click('[data-action="delete-entry"]')
  expect(mocks.error).toHaveBeenCalled()
  expect(root.textContent).toContain("https://first.test")
  await click('[data-testid="clear_history"]')
  await click('[data-confirm]')
  expect(mocks.clear).toHaveBeenCalledTimes(2)
})

it("shows an explicit error on list and detail failures and allows retry", async () => {
  mocks.query.mockRejectedValueOnce(new Error("offline"))
  await mount()
  expect(root.textContent).toContain("history.load_failed")
  const retry = Array.from(root.querySelectorAll("button")).find((button) => button.textContent === "action.retry")!
  retry.click()
  await settle()
  expect(root.textContent).toContain("https://first.test")
  mocks.detail.mockRejectedValueOnce(new Error("deleted"))
  await click('[data-testid="history-open-request"]')
  expect(mocks.error).toHaveBeenCalledWith("history.load_failed")
  expect(mocks.createTab).not.toHaveBeenCalled()
})

it("keeps a newer search result when an older page resolves late", async () => {
  let finish: (page: unknown) => void
  mocks.query.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await mount()
  mocks.query.mockResolvedValueOnce({ entries: [{ ...entry("first"), star: true }], next: null })
  const select = root.querySelector("select")!
  select.value = "STARRED"
  select.dispatchEvent(new Event("change"))
  await settle()
  finish!({ entries: [{ ...entry("stale"), star: true }], next: null })
  await settle()
  expect(root.textContent).toContain("https://first.test")
  expect(root.textContent).not.toContain("https://stale.test")
})
