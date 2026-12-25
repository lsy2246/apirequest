import { getDefaultGQLRequest, getDefaultRESTRequest } from "@apirequest/data"
import { TestContainer } from "dioc/testing"
import { afterEach, expect, it, vi } from "vitest"
import { nextTick } from "vue"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { WORKSPACE_TABS_STATE_SCHEMA } from "~/services/persistence/validation-schemas"
import { debugDraft } from "../debug-draft"
import { openCollectionTab } from "~/helpers/collection/open-tab"
import { syncSavedTabs } from "../saved-request-sync"

vi.mock("~/newstore/collections", () => ({
  cascadeParentCollectionForProperties: vi.fn(),
}))
vi.mock("~/services/persistence", () => ({
  PersistenceService: class {},
  STORE_KEYS: {},
}))

const context = {
  originLocation: "user-collection" as const,
  folderPath: "0",
  requestIndex: 0,
  requestRefID: "r1",
}
const initial = {
  ...getDefaultRESTRequest(),
  id: "one",
  _ref_id: "r1",
  endpoint: "/old",
}
const remote = { ...initial, endpoint: "/new", name: "最新设计" }
const latest = { request: remote, revision: "v2" }
const clean = () => ({
  type: "request" as const,
  request: structuredClone(initial),
  isDirty: false,
  saveContext: { ...context },
  savedRevision: "v1",
  requestModePreference: "design" as const,
})
const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})
function setup() {
  const tabs = new TestContainer().bind(WorkspaceTabsService)
  const read = vi.fn().mockResolvedValue(latest)
  const install = vi.fn()
  const notify = vi.fn()
  const start = () => {
    const sync = syncSavedTabs(tabs, read, install, notify)
    stops.push(sync.stop)
    return sync
  }
  return { tabs, read, install, notify, start }
}

it("恢复活动标签时按 ID 更新并保留设计模式和手改的调试输入", async () => {
  const { tabs, start, install } = setup()
  const draft = debugDraft(initial)
  draft.endpoint = "/custom"
  tabs.createNewTab({ ...clean(), debugRequest: draft })
  start()
  await nextTick()
  expect(install).toHaveBeenCalledWith(remote)
  const saved = WORKSPACE_TABS_STATE_SCHEMA.parse(
    JSON.parse(JSON.stringify(tabs.persistableTabState.value))
  )
  expect(saved.orderedDocs.at(-1)?.doc).toMatchObject({
    request: remote,
    savedRevision: "v2",
    isDirty: false,
    requestModePreference: "design",
    debugRequest: { endpoint: "/custom" },
  })
})

it("重选时核对后台，内容一致不替换编辑器", async () => {
  const { tabs, start, read } = setup()
  tabs.createNewTab(clean())
  start()
  await nextTick()
  const doc = tabs.getActiveTab()!.document
  openCollectionTab(tabs, {
    request: initial,
    folderPath: "0",
    requestIndex: "0",
  })
  await nextTick()
  expect(read).toHaveBeenCalledTimes(2)
  expect(tabs.getActiveTab()!.document).toBe(doc)
})

it("同一接口的已保存标签一起更新，未保存草稿只提醒一次", async () => {
  const { tabs, start, notify } = setup()
  const other = tabs.createNewTab(clean())
  tabs.createNewTab({ ...clean(), isDirty: true })
  const sync = start()
  await nextTick()
  await sync.changed("one")
  expect(
    tabs.getTabs().find((tab) => tab.id === other.id)?.document
  ).toMatchObject({ request: remote })
  expect(tabs.getActiveTab()!.document).toMatchObject({
    isDirty: true,
    request: initial,
  })
  expect(notify).toHaveBeenCalledTimes(1)
})

it("版本相同的本地编辑不误报冲突", async () => {
  const { tabs, start, notify } = setup()
  tabs.createNewTab({ ...clean(), isDirty: true, savedRevision: "v2" })
  start()
  await nextTick()
  expect(notify).not.toHaveBeenCalled()
  expect(tabs.getActiveTab()!.document).toMatchObject({ request: initial })
})

it("读取过程中发生编辑不能覆盖，关闭后不再回填", async () => {
  const { tabs, start, read, install } = setup()
  tabs.createNewTab(clean())
  const tab = tabs.getActiveTab()!
  start()
  tab.document.isDirty = true
  await nextTick()
  expect(tab.document).toMatchObject({ request: initial, isDirty: true })
  install.mockClear()
  tabs.refreshSavedRequest!()
  tabs.closeTab(tab.id)
  await nextTick()
  expect(read).toHaveBeenCalledTimes(2)
  expect(install).not.toHaveBeenCalled()
})

it("晚返回的读取不能覆盖较新的订阅，释放后不再响应窗口聚焦", async () => {
  const { tabs, start, read } = setup()
  tabs.createNewTab(clean())
  let release!: (result: typeof latest) => void
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve
    })
  )
  const sync = start()
  await sync.changed("one")
  expect(read.mock.calls[0][1].aborted).toBe(true)
  release({ request: initial, revision: "v1" })
  await nextTick()
  expect(tabs.getActiveTab()!.document).toMatchObject({ request: remote })
  sync.stop()
  window.dispatchEvent(new Event("focus"))
  expect(read).toHaveBeenCalledTimes(2)
})

it("不读取普通草稿和未载入标签，切到已保存的 GraphQL 接口时才更新", async () => {
  const { tabs, start, read } = setup()
  const sync = start()
  await sync.changed("other")
  expect(read).not.toHaveBeenCalled()
  const request = {
    ...getDefaultGQLRequest(),
    id: "gql",
    query: "query { old }",
  }
  read.mockResolvedValue({
    request: { ...request, query: "query { new }" },
    revision: "v3",
  })
  tabs.createNewTab({
    type: "gql-request",
    request,
    saveContext: { ...context },
    isDirty: false,
  })
  await nextTick()
  await nextTick()
  expect(tabs.getActiveTab()!.document).toMatchObject({
    request: { query: "query { new }" },
    isDirty: false,
  })
})

it("读取失败保留原内容，下一次点击可重试", async () => {
  const { tabs, start, read, notify } = setup()
  tabs.createNewTab(clean())
  read.mockRejectedValueOnce(new Error("offline"))
  start()
  await nextTick()
  expect(notify).toHaveBeenCalledTimes(1)
  expect(tabs.getActiveTab()!.document).toMatchObject({ request: initial })
  tabs.refreshSavedRequest!()
  await nextTick()
  expect(tabs.getActiveTab()!.document).toMatchObject({ request: remote })
})
