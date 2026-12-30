import { afterEach, expect, it, vi } from "vitest"
import { effectScope, nextTick } from "vue"
import { TestContainer } from "dioc/testing"
import { getDefaultRESTRequest } from "~/helpers/rest/default"
import { WorkspaceTabsService } from "../../tab/workspace-tabs"
import { setupSplitWorkspaceTabs } from "../split-workspace-tabs"
import { workspaceTabDirectory } from "../workspace-tab-directory"
import type { BrowserTabStore } from "../browser-tab-store"
import type { WorkspaceTabEntry } from "../workspace-tab-directory"

vi.mock("../../persistence", () => ({ PersistenceService: class {}, STORE_KEYS: {} }))
const mocks = vi.hoisted(() => ({ restore: vi.fn() }))
vi.mock("../workspace-tabs-restore", () => ({ restoreBrowserTabs: mocks.restore }))
let scope = effectScope()
afterEach(() => { scope.stop(); scope = effectScope(); vi.useRealTimers(); vi.clearAllMocks() })
const entry = (tabID: string): WorkspaceTabEntry => ({ tabID, doc: {
  type: "request", request: { ...getDefaultRESTRequest(), name: tabID }, isDirty: true,
}, protocolDrafts: { rest: { request: { ...getDefaultRESTRequest(), name: "shadow" }, isDirty: true } } })
async function setup() {
  vi.useFakeTimers()
  const a = entry("a"), b = entry("b")
  const directory = workspaceTabDirectory({ lastActiveTabID: "a", orderedDocs: [a, b] })
  mocks.restore.mockResolvedValueOnce({ status: "ready", directory, state: { ...directory, orderedDocs: [a, directory.orderedDocs[1]] } })
  const tabs = scope.run(() => new TestContainer().bind(WorkspaceTabsService))!
  const writeTabs = vi.fn().mockResolvedValue(undefined)
  const failure = vi.fn()
  const setDirectoryBaseline = vi.fn()
  const flush = await scope.run(() => setupSplitWorkspaceTabs(tabs, { writeTabs, setDirectoryBaseline } as unknown as BrowserTabStore, failure))
  await nextTick()
  return { tabs, writeTabs, a, b, failure, setDirectoryBaseline, directory, flush: flush! }
}
it("uses the restored snapshot as its baseline without adopting unseen changes from another window", async () => {
  const { setDirectoryBaseline, directory } = await setup()
  expect(setDirectoryBaseline).toHaveBeenCalledExactlyOnceWith(directory)
})
it("writes an edited request without reading or overwriting unopened tab contents", async () => {
  const { tabs, writeTabs } = await setup()
  const tab = tabs.getTabRef("a").value
  if (tab.document.type !== "request") throw Error("request missing")
  tab.document.request.name = "draft changed"
  await vi.advanceTimersByTimeAsync(501)
  expect(mocks.restore).toHaveBeenCalledTimes(1)
  expect(writeTabs).toHaveBeenCalledTimes(1)
  expect(writeTabs.mock.calls[0][1]).toMatchObject([{ tabID: "a", doc: { request: { name: "draft changed" } }, protocolDrafts: { rest: { request: { name: "shadow" } } } }])
  expect(writeTabs.mock.calls[0][0].orderedDocs[1].doc.type).toBe("deferred")
})
it("submits edits in the same browser task before an immediate reload", async () => {
  const { tabs, writeTabs } = await setup()
  const tab = tabs.getTabRef("a").value
  if (tab.document.type !== "request") throw Error("request missing")
  tab.document.request.name = "immediately saved"
  tab.document.request.endpoint = "https://example.test/edited"
  await Promise.resolve()
  expect(writeTabs).toHaveBeenCalledOnce()
  expect(writeTabs.mock.calls[0][1][0].doc.request).toMatchObject({
    name: "immediately saved", endpoint: "https://example.test/edited",
  })
})
it("retains unread contents through close and reopen, then hydrates them once", async () => {
  const { tabs, writeTabs, b } = await setup()
  tabs.closeTab("b")
  await nextTick()
  expect(writeTabs.mock.calls.at(-1)![0].retainedTabIDs).toContain("b")
  expect(writeTabs.mock.calls.at(-1)![1]).toEqual([])
  mocks.restore.mockResolvedValue({ status: "ready", state: { lastActiveTabID: "b", orderedDocs: [b] } })
  tabs.reopenClosedTab()
  await nextTick()
  await tabs.ensureTabLoaded("b")
  expect(tabs.getTabRef("b").value.document).toEqual(b.doc)
  expect(tabs.getProtocolDraft("b")).toEqual(b.protocolDrafts)
  expect(mocks.restore).toHaveBeenCalledTimes(2)
})
it("flushes a pending edit immediately and retries failed writes with the latest document", async () => {
  const { tabs, writeTabs, failure } = await setup()
  writeTabs.mockRejectedValueOnce(Error("quota"))
  const tab = tabs.getTabRef("a").value
  if (tab.document.type !== "request") throw Error("request missing")
  tab.document.request.name = "first"
  window.dispatchEvent(new Event("pagehide"))
  expect(writeTabs).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(failure).toHaveBeenCalledOnce()
  tab.document.request.name = "latest"
  window.dispatchEvent(new Event("pagehide"))
  expect(writeTabs.mock.calls.at(-1)![1][0].doc.request.name).toBe("latest")
})
it("does not replace a tab edited while its read was in flight", async () => {
  const { tabs, b } = await setup()
  let finish!: (value: unknown) => void
  mocks.restore.mockReturnValue(new Promise(resolve => { finish = resolve }))
  tabs.setActiveTab("b")
  await nextTick()
  tabs.updateTab({ id: "b", document: entry("replacement").doc })
  finish({ status: "ready", state: { lastActiveTabID: "b", orderedDocs: [b] } })
  await tabs.ensureTabLoaded("b")
  await nextTick()
  expect(tabs.getTabRef("b").value.document).toEqual(entry("replacement").doc)
})

it("waits for the browser transaction before switching versions and keeps failed drafts", async () => {
  const { tabs, writeTabs, flush } = await setup()
  let commit!: () => void
  writeTabs.mockReturnValueOnce(new Promise<void>(resolve => { commit = resolve }))
  const doc = tabs.getTabRef("a").value.document
  if (doc.type !== "request") throw Error("request missing")
  doc.request.name = "wait for commit"
  await nextTick()
  const finished = vi.fn()
  const saving = flush().then(finished)
  await nextTick()
  expect(finished).not.toHaveBeenCalled()
  commit()
  await saving
  expect(finished).toHaveBeenCalledWith(true)
  writeTabs.mockRejectedValueOnce(Error("quota"))
  doc.request.name = "retain this draft"
  await expect(flush()).resolves.toBe(false)
  await expect(flush()).resolves.toBe(true)
  expect(writeTabs.mock.calls.at(-1)![1][0].doc.request.name).toBe("retain this draft")
})
