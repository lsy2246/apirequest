import { createApp, nextTick, type App } from "vue"
import { afterEach, expect, it, vi } from "vitest"
import ProtocolSwitcher from "../ProtocolSwitcher.vue"

const state = vi.hoisted(() => ({
  active: {
    id: "tab",
    document: {
      type: "request",
      request: { name: "订单", id: "x" },
      saveContext: { folderPath: "0", requestIndex: 1 },
    },
  },
  detail: vi.fn(async (request) => request),
  load: vi.fn(),
  search: vi.fn(
    async () =>
      [] as {
        id: string
        title: string
        collectionID: string
        method: string
      }[]
  ),
  createNewTab: vi.fn(),
  setActiveTab: vi.fn(),
  getTabRefWithSaveContext: vi.fn(),
  invoke: vi.fn(),
}))
vi.mock("dioc/vue", () => ({
  useService: () => ({ ...state, currentActiveTab: { value: state.active } }),
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/toast", () => ({ useToast: () => state }))
vi.mock("~/platform", () => ({ isLocalWorkbench: () => true }))
vi.mock("~/services/tab/workspace-tabs", () => ({
  WorkspaceTabsService: class {},
}))
vi.mock("~/services/gql-tab-connection.service", () => ({
  GQLTabConnectionService: class {},
}))
vi.mock("~/services/scroll.service", () => ({ ScrollService: class {} }))
vi.mock("~/helpers/actions", () => ({
  defineActionHandler: vi.fn(),
  invokeAction: state.invoke,
}))
vi.mock("~/helpers/tab/protocol-switch", () => ({}))
vi.mock("~/newstore/collections", () => ({
  cascadeParentCollectionForProperties: () => ({}),
  isRootRequestCollection: () => false,
  restCollections$: {},
}))
vi.mock("~/composables/stream", () => ({
  useReadonlyStream: () => ({
    value: [
      {
        name: "订单管理",
        id: "src",
        folders: [],
        requests: [
          { name: "查找", method: "GET", id: "same1" },
          { name: "订单", method: "GET", id: "x" },
          { name: "查找", method: "POST", id: "same2" },
        ],
      },
      {
        name: "财务",
        id: "other",
        requests: [],
        folders: [
          {
            name: "支付",
            id: "dest",
            folders: [],
            requests: [
              { name: "流水", id: "y", _ref_id: "refY", method: "POST" },
              { name: "详情", id: "z", query: "", url: "" },
            ],
          },
        ],
      },
    ],
  }),
}))
vi.mock("~/helpers/remote-collections", () => ({
  usesLazyRemoteCollections: () => true,
  isRemoteFolderLoaded: (id: string) => id !== "dest",
  remoteFolderHasMore: () => false,
  ensureRemoteFolder: state.load,
  ensureRemoteRequest: state.detail,
  rememberRemoteRequestFolder: vi.fn(),
  searchRemoteRequests: state.search,
}))
let app: App
afterEach(() => {
  app.unmount()
  vi.clearAllMocks()
})

async function edit() {
  app = createApp(ProtocolSwitcher)
  app.component("WorkbenchSelect", () => null)
  app.component("HoppSmartInput", () => null)
  const el = document.createElement("div")
  app.mount(el)
  el.querySelector("button")!.click()
  await nextTick()
  const input = el.querySelector("input")!
  const type = (text: string) => {
    input.value = text
    input.dispatchEvent(new Event("input"))
  }
  const key = (key: string) =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
  const pick = (path: string) =>
    Array.from(el.querySelectorAll("button"))
      .find((item) => item.textContent?.trim().endsWith(path))!
      .click()
  const choices = () =>
    Array.from(el.querySelectorAll<HTMLButtonElement>("button[title]"))
      .filter((item) => !item.hasAttribute("aria-label"))
      .map((item) => item.title)
  return { el, input, type, key, pick, choices }
}

it("keeps suggestions closed until editing or requesting the current directory by keyboard", async () => {
  const { input, el, type, key, choices } = await edit()
  expect(choices()).toEqual([])
  expect(el.textContent).not.toContain("state.nothing_found")
  key("ArrowDown")
  await nextTick()
  expect(choices()).toEqual(["订单管理/订单", "订单管理/查找", "订单管理/查找"])
  expect(el.textContent).not.toContain("订单管理/")
  type("订单管理/查")
  await nextTick()
  expect(choices()).toEqual(["订单管理/查找", "订单管理/查找"])
  type("订单管理/订单")
  await nextTick()
  expect(input.value).toBe("订单管理/订单")
  expect(choices()).toEqual([])
})

it("scopes typed paths to one level and ignores remote matches in other folders", async () => {
  const { type, choices } = await edit()
  type("财务/")
  await nextTick()
  expect(choices()).toEqual(["财务/支付"])
  state.search.mockResolvedValueOnce([
    { id: "remote1", title: "流水明细", collectionID: "dest", method: "POST" },
    { id: "remote2", title: "流水明细", collectionID: "src", method: "GET" },
  ])
  type("财务\\支付\\流")
  await vi.waitFor(() =>
    expect(choices()).toEqual(["财务/支付/流水", "财务/支付/流水明细"])
  )
})

it("edits a complete address without renaming or moving the active request", async () => {
  const { input, el, type, key } = await edit()
  expect(input.value).toBe("订单管理/订单")
  type("财务\\支付\\流水")
  key("Enter")
  await vi.waitFor(() =>
    expect(state.createNewTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "request",
        request: expect.objectContaining({ id: "y" }),
        saveContext: {
          originLocation: "user-collection",
          folderPath: "1/0",
          requestIndex: 0,
          requestRefID: "refY",
        },
      })
    )
  )
  expect(state.load).toHaveBeenCalledWith("dest", true)
  expect(state.active.document.request.name).toBe("订单")
  expect(state.active.document.saveContext).toEqual({
    folderPath: "0",
    requestIndex: 1,
  })
  expect(el.querySelector("input")).toBeNull()
})

it("drills into directories and reveals a folder without switching requests", async () => {
  const { input, el, pick, type, choices } = await edit()
  type("")
  await nextTick()
  expect(choices()).toEqual(["订单管理", "财务"])
  pick("财务")
  await nextTick()
  expect(input.value).toBe("财务/")
  pick("支付")
  await nextTick()
  expect(input.value).toBe("财务/支付/")
  expect(choices()).toEqual(["财务/支付/流水", "财务/支付/详情"])
  el.querySelector<HTMLButtonElement>(
    'button[aria-label="workbench.go_to_path"]'
  )!.click()
  expect(state.invoke).toHaveBeenCalledWith("collection.reveal-folder", {
    path: "1/0",
  })
  expect(state.setActiveTab).not.toHaveBeenCalled()
  expect(state.createNewTab).not.toHaveBeenCalled()
})

it("preserves the invalid input and restores the breadcrumb on Escape", async () => {
  const { input, el, type, key } = await edit()
  type("财务/支付/流")
  key("Enter")
  await vi.waitFor(() =>
    expect(el.querySelector('[role="alert"]')?.textContent).toBe(
      "workbench.path_not_found"
    )
  )
  expect(input.value).toBe("财务/支付/流")
  expect(state.invoke).not.toHaveBeenCalled()
  expect(state.createNewTab).not.toHaveBeenCalled()
  key("Escape")
  await nextTick()
  expect(el.querySelector("input")).toBeNull()
  expect(el.querySelector("button")?.title).toBe("订单管理/订单")
})

it("uses the saved identity to switch to an open tab", async () => {
  const { type, key } = await edit()
  state.getTabRefWithSaveContext.mockReturnValueOnce({
    value: { id: "existing" },
  })
  type("财务/支付/流水")
  key("Enter")
  await vi.waitFor(() =>
    expect(state.setActiveTab).toHaveBeenCalledWith("existing")
  )
  expect(state.getTabRefWithSaveContext).toHaveBeenCalledWith(
    expect.objectContaining({ requestRefID: "refY" })
  )
  expect(state.createNewTab).not.toHaveBeenCalled()
})

it("rejects ambiguous names and allows an explicit keyboard selection", async () => {
  const { el, type, key } = await edit()
  type("订单管理/查找")
  key("Enter")
  await nextTick()
  expect(el.querySelector('[role="alert"]')?.textContent).toBe(
    "workbench.path_ambiguous"
  )
  expect(state.createNewTab).not.toHaveBeenCalled()
  key("ArrowDown")
  key("ArrowDown")
  key("Enter")
  await vi.waitFor(() =>
    expect(state.createNewTab).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({ id: "same2" }),
      })
    )
  )
})

it("opens a GraphQL request selected from suggestions", async () => {
  const { type, pick } = await edit()
  type("财务/支付/详")
  await nextTick()
  pick("详情")
  await vi.waitFor(() =>
    expect(state.createNewTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "gql-request",
        request: expect.objectContaining({ id: "z" }),
      })
    )
  )
})

it("does not switch after Escape during an async lookup", async () => {
  const { type, key } = await edit()
  type("财务/支付/流水")
  key("Enter")
  key("Escape")
  await nextTick()
  expect(state.createNewTab).not.toHaveBeenCalled()
  expect(state.detail).not.toHaveBeenCalled()
})
