import { afterEach, expect, it, vi } from "vitest"
import { openBrowserTabStore } from "../browser-tab-store"

afterEach(() => {
  delete window.__WORKBENCH_TAB_DATABASE__
  vi.unstubAllGlobals()
})

it("consumes the connection opened during HTML loading and starts a save synchronously", async () => {
  const put = vi.fn()
  const transaction = { objectStore: () => ({ put }), oncomplete: undefined as undefined | (() => void) }
  const database = { transaction: vi.fn(() => transaction), close: vi.fn() }
  const open = vi.fn()
  vi.stubGlobal("indexedDB", { open })
  window.__WORKBENCH_TAB_DATABASE__ = Promise.resolve(database as unknown as IDBDatabase)
  const store = await openBrowserTabStore()
  expect(open).not.toHaveBeenCalled()
  expect(window.__WORKBENCH_TAB_DATABASE__).toBeUndefined()

  const pending = store.write({ lastActiveTabID: "draft", orderedDocs: [] })
  expect(database.transaction).toHaveBeenCalledWith("tabs", "readwrite")
  expect(put).toHaveBeenCalledWith(expect.stringContaining('"draft"'), "current")
  transaction.oncomplete?.()
  await pending
  store.close()
  expect(database.close).toHaveBeenCalledOnce()
})

it("retries opening storage when the early connection is unavailable", async () => {
  const database = { close: vi.fn() }
  const request = { result: database, onsuccess: undefined as undefined | (() => void) }
  const open = vi.fn(() => {
    queueMicrotask(() => request.onsuccess?.())
    return request
  })
  vi.stubGlobal("indexedDB", { open })
  window.__WORKBENCH_TAB_DATABASE__ = Promise.resolve(undefined)
  await openBrowserTabStore()
  expect(open).toHaveBeenCalledWith("apirequest-workspace-tabs", 2)
})

it("queues changed contents and the directory before pagehide can discard read callbacks", async () => {
  const put = vi.fn()
  const transaction = {
    objectStore: () => ({ put, get: vi.fn(() => ({})) }),
    oncomplete: undefined as undefined | (() => void),
  }
  window.__WORKBENCH_TAB_DATABASE__ = Promise.resolve({ transaction: () => transaction, close: vi.fn() } as unknown as IDBDatabase)
  const store = await openBrowserTabStore()
  const pending = store.writeTabs({ version: 1, lastActiveTabID: "draft", orderedDocs: [], retainedTabIDs: [] }, [])
  expect(put).toHaveBeenCalledWith(expect.stringContaining('"draft"'), expect.stringMatching(/^change:/))
  transaction.oncomplete?.()
  await pending
})

it("keeps journal records until their consolidated directory has been queued", async () => {
  const operations: string[] = []
  const current = { result: undefined, onsuccess: undefined as undefined | (() => void) }
  const change = {
    primaryKey: "change:1",
    value: { entries: [], removed: [], active: "draft", retain: [], release: [] },
    continue: vi.fn(),
  }
  const cursor = { result: change as typeof change | null, onsuccess: undefined as undefined | (() => void) }
  const objectStore = {
    get: () => current,
    openCursor: () => cursor,
    put: (_value: unknown, key: string) => operations.push(`put ${key}`),
    delete: (key: string) => operations.push(`delete ${key}`),
    getAllKeys: () => ({}),
  }
  const transaction = { objectStore: () => objectStore, oncomplete: undefined as undefined | (() => void) }
  vi.stubGlobal("IDBKeyRange", { bound: vi.fn() })
  window.__WORKBENCH_TAB_DATABASE__ = Promise.resolve({ transaction: () => transaction, close: vi.fn() } as unknown as IDBDatabase)
  const store = await openBrowserTabStore()
  const pending = store.readDirectory()
  current.onsuccess?.()
  cursor.onsuccess?.()
  expect(operations).toEqual([])
  cursor.result = null
  cursor.onsuccess?.()
  expect(operations).toEqual(["put directory", "delete change:1"])
  transaction.oncomplete?.()
  expect((await pending)?.lastActiveTabID).toBe("draft")
})
