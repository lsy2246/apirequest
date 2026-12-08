import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from "vue"
import { getDefaultRESTRequest, makeCollection } from "@apirequest/data"
import Documentation from "~/components/collections/documentation/index.vue"
import Preview from "~/components/collections/documentation/Preview.vue"
import { summaryAsNavigationRequest } from "~/helpers/collection-summary"

const mocks = vi.hoisted(() => ({
  hydrate: vi.fn(),
  request: vi.fn(),
  location: vi.fn(),
  clear: vi.fn(),
  process: vi.fn(),
  change: vi.fn(),
  editCollection: vi.fn(),
}))
vi.mock("~/helpers/remote-collections", () => ({
  ensureRemoteCollection: mocks.hydrate,
  ensureRemoteRequest: mocks.request,
  remoteCollectionLocation: mocks.location,
  remoteRequestLocation: () => ({ folderPath: "0", requestIndex: 0 }),
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/toast", () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }))
vi.mock("~/composables/clipboard", () => ({ useClipboard: () => ({ copy: vi.fn() }) }))
vi.mock("~/composables/useDocumentationWorker", () => ({
  useDocumentationWorker: () => ({ isProcessing: ref(false), progress: ref(0), processDocumentation: mocks.process }),
}))
vi.mock("~/platform", () => ({ platform: { localDesktop: false } }))
vi.mock("~/platform/web-backend", () => ({ getWebBackend: vi.fn() }))
vi.mock("~/helpers/workbench-mcp", () => ({ workbenchMcpAPI: vi.fn() }))
vi.mock("~/newstore/collections", () => ({
  editRESTCollection: mocks.editCollection,
  editRESTFolder: vi.fn(),
  editRESTRequest: vi.fn(),
  navigateToFolderWithIndexPath: vi.fn(),
  restCollectionStore: ref({ state: [] }),
}))
vi.mock("~/services/documentation.service", () => ({ DocumentationService: class {}, isLiveVersion: vi.fn() }))
vi.mock("~/services/tab/workspace-tabs", () => ({ WorkspaceTabsService: class {} }))
vi.mock("dioc/vue", () => ({
  useService: () => ({
    clearAll: mocks.clear,
    getPublishedDocStatus: () => [],
    getDocumentation: () => undefined,
    getChangedItems: mocks.change,
    removeItem: vi.fn(),
  }),
}))
vi.mock("~/components/workbench/State.vue", () => ({
  default: { props: ["title"], template: '<div role="status">{{ title }}<slot /></div>' },
}))

let app: App
let root: HTMLDivElement
const summary = summaryAsNavigationRequest({
  __workbenchSummary: true, __revision: "r1", __hasResponses: false, id: "request", _ref_id: "ref-request",
  name: "Request", method: "GET", endpoint: "https://full-doc.test", responses: {},
})
const collection = makeCollection({
  name: "Selected", id: "selected", folders: [], requests: [summary],
  description: "collection overview", preRequestScript: "", testScript: "",
  headers: [{ key: "x-example", value: "keep", active: true, description: "" }],
  variables: [], auth: { authType: "none", authActive: false },
})
const detail = { ...getDefaultRESTRequest(), id: "request", _ref_id: "ref-request", description: "complete documentation" }
const full = { ...collection, requests: [detail] }

const button = (label: string) =>
  Array.from(root.querySelectorAll("button")).find((item) => item.textContent === label)!

function mount(component: Component = Documentation) {
  root = document.createElement("div")
  app = createApp(component, { show: true, collection, pathOrID: "0" })
  app.component("HoppSmartModal", { template: '<div><slot name="body" /><slot name="footer" /></div>' })
  app.component("HoppButtonPrimary", { props: ["label", "disabled"], template: '<button :disabled="disabled">{{ label }}</button>' })
  app.component("HoppButtonSecondary", { props: ["label", "disabled"], template: '<button :disabled="disabled">{{ label }}</button>' })
  app.component("CollectionsDocumentationPreview", defineComponent({
    props: ["collection", "showAllDocumentation"],
    setup: (props) => () => h("output", props.showAllDocumentation
      ? props.collection.requests[0]?.description
      : props.collection.description),
  }))
  app.component("CollectionsDocumentationCollectionPreview", defineComponent({
    props: ["collection"], setup: (props) => () => h("output", props.collection.description),
  }))
  app.component("CollectionsDocumentationCollectionStructure", defineComponent({
    emits: ["request-select"],
    setup: (_, { emit }) => () => h("button", { onClick: () => emit("request-select", summary) }, "Select request"),
  }))
  app.component("CollectionsDocumentationRequestPreview", defineComponent({
    props: ["request", "folderPath", "requestIndex"],
    setup: (props) => () => h("output", `${props.request.description} ${props.folderPath}:${props.requestIndex}`),
  }))
  app.directive("tippy", {})
  app.mount(root)
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.location.mockReturnValue({ path: "0", collection })
  mocks.change.mockReturnValue([])
  mocks.process.mockResolvedValue([])
})
afterEach(() => app?.unmount())

it("shows the collection overview and hydrates only when viewing all documentation", async () => {
  let resolve!: (value: unknown) => void
  mocks.hydrate.mockReturnValueOnce(new Promise((finish) => { resolve = finish }))
  mount()
  expect(root.querySelector("output")?.textContent).toBe("collection overview")
  expect(mocks.hydrate).not.toHaveBeenCalled()
  button("documentation.show_all_documentation").click()
  await nextTick()
  expect(root.querySelector("output")?.textContent).toBe("collection overview")
  expect(mocks.hydrate).toHaveBeenCalledWith(collection)
  resolve(full)
  await vi.waitFor(() => expect(root.querySelector("output")?.textContent).toBe("complete documentation"))
})

it("can retry a full documentation read without closing the overview", async () => {
  mocks.hydrate.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(full)
  mount()
  button("documentation.show_all_documentation").click()
  await vi.waitFor(() => expect(root.textContent).toContain("workbench.load_failed"))
  expect(root.querySelector("output")?.textContent).toBe("collection overview")
  button("action.retry").click()
  await vi.waitFor(() => expect(root.querySelector("output")?.textContent).toBe("complete documentation"))
})

it("reads only the selected request and gives its editor the current store location", async () => {
  mocks.request.mockResolvedValueOnce(detail)
  mount(Preview)
  expect(mocks.request).not.toHaveBeenCalled()
  button("Select request").click()
  await vi.waitFor(() => expect(root.querySelector("output")?.textContent).toBe("complete documentation 0:0"))
  expect(mocks.request).toHaveBeenCalledExactlyOnceWith(summary)
  expect(mocks.hydrate).not.toHaveBeenCalled()
})

it("saves the current collection metadata without passing child folders or requests", async () => {
  mocks.change.mockReturnValueOnce([{
    type: "collection", id: "selected", documentation: "edited description",
    collectionData: { ...collection, headers: [], requests: [] }, pathOrID: "2",
  }])
  mount()
  button("action.save").click()
  await vi.waitFor(() => expect(mocks.editCollection).toHaveBeenCalledOnce())
  const [path, patch] = mocks.editCollection.mock.calls[0]
  expect(path).toBe(0)
  expect(patch).toMatchObject({ headers: collection.headers, description: "edited description" })
  expect(patch).not.toHaveProperty("requests")
  expect(patch).not.toHaveProperty("folders")
})
