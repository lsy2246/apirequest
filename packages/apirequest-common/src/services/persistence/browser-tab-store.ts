import superjson from "superjson"
import type { PersistableTabState } from "../tab"
import type { HoppTabDocument } from "~/helpers/tab/document"
import {
  workspaceTabDirectory,
  type WorkspaceTabDirectory,
  type WorkspaceTabEntry,
} from "./workspace-tab-directory"

declare global {
  interface Window {
    __WORKBENCH_TAB_DATABASE__?: Promise<IDBDatabase | undefined>
  }
}

const decode = (value: unknown): unknown =>
  typeof value === "string" ? superjson.parse(value) : value
const contentKey = (id: string) => `tab:${id}`

type DirectoryChange = {
  entries: WorkspaceTabDirectory["orderedDocs"]
  removed: string[]
  order?: string[]
  active?: string
  retain: string[]
  release: string[]
}

function drainDirectoryChanges(store: IDBObjectStore, done: (directory?: WorkspaceTabDirectory) => void) {
  const current = store.get("directory")
  current.onsuccess = () => {
    let directory = decode(current.result) as WorkspaceTabDirectory | undefined
    const changes = store.openCursor(IDBKeyRange.bound("change:", "change:\uffff"))
    const appliedKeys: IDBValidKey[] = []
    changes.onsuccess = () => {
      const cursor = changes.result
      if (!cursor) {
        if (appliedKeys.length && directory) {
          store.put(superjson.stringify(directory), "directory")
          // Queue deletions only after the consolidated directory is queued.
          // Unloading during cursor iteration must leave the journal intact.
          for (const key of appliedKeys) store.delete(key)
          const retained = new Set([
            ...directory.orderedDocs.map(({ tabID }) => contentKey(tabID)),
            ...directory.retainedTabIDs.map(contentKey),
          ])
          const keys = store.getAllKeys(IDBKeyRange.bound("tab:", "tab:\uffff"))
          keys.onsuccess = () => {
            for (const key of keys.result) if (!retained.has(String(key))) store.delete(key)
          }
        }
        done(directory)
        return
      }
      const change = decode(cursor.value) as DirectoryChange
      const entries = new Map(directory?.orderedDocs.map((entry) => [entry.tabID, entry]))
      for (const id of change.removed) entries.delete(id)
      for (const entry of change.entries) entries.set(entry.tabID, entry)
      const order = change.order ?? directory?.orderedDocs.map(({ tabID }) => tabID) ?? []
      const ordered = order.map((id) => entries.get(id)).filter((entry) => entry !== undefined)
      const orderedIDs = new Set(ordered.map(({ tabID }) => tabID))
      ordered.push(...[...entries.values()].filter(({ tabID }) => !orderedIDs.has(tabID)))
      directory = {
        version: 1,
        lastActiveTabID: change.active ?? directory?.lastActiveTabID ?? "",
        orderedDocs: ordered,
        retainedTabIDs: [...new Set([
          ...(directory?.retainedTabIDs ?? []).filter((id) => !change.release.includes(id)),
          ...change.retain,
        ])],
      }
      appliedKeys.push(cursor.primaryKey)
      cursor.continue()
    }
  }
}

// Keep a live connection so pagehide starts its final write synchronously.
export async function openBrowserTabStore() {
  const prefetched = typeof window !== "undefined"
    ? window.__WORKBENCH_TAB_DATABASE__
    : undefined
  if (prefetched) delete window.__WORKBENCH_TAB_DATABASE__
  const db = await prefetched ?? await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("apirequest-workspace-tabs", 2)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("tabs"))
        request.result.createObjectStore("tabs")
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  db.onversionchange = () => db.close()
  let baseline: WorkspaceTabDirectory | undefined
  const writerID = crypto.randomUUID()
  let changeSequence = 0

  const read = (key: string): Promise<unknown> => new Promise((resolve, reject) => {
    const request = db.transaction("tabs").objectStore("tabs").get(key)
    request.onsuccess = () => resolve(decode(request.result))
    request.onerror = () => reject(request.error)
  })
  return {
    close() { db.close() },
    read: () => read("current"),
    readTab: (id: string) => read(contentKey(id)),
    setDirectoryBaseline(directory: WorkspaceTabDirectory | undefined) {
      baseline = decode(superjson.stringify(directory)) as WorkspaceTabDirectory | undefined
    },
    readDirectory(): Promise<WorkspaceTabDirectory | undefined> {
      return new Promise((resolve, reject) => {
        const tx = db.transaction("tabs", "readwrite")
        drainDirectoryChanges(tx.objectStore("tabs"), (directory) => { baseline = directory })
        tx.oncomplete = () => resolve(baseline)
        tx.onerror = tx.onabort = () => reject(tx.error)
      })
    },
    write(value: unknown, key = "current"): Promise<void> {
      const serialized = superjson.stringify(value)
      return new Promise((resolve, reject) => {
        const tx = db.transaction("tabs", "readwrite")
        tx.objectStore("tabs").put(serialized, key)
        tx.oncomplete = () => resolve()
        tx.onerror = tx.onabort = () => reject(tx.error)
      })
    },
    // Called in the restore worker. All contents and the directory commit
    // together. A failed or interrupted conversion leaves the old data intact.
    initialize(initial?: PersistableTabState<HoppTabDocument>): Promise<WorkspaceTabDirectory | undefined> {
      return new Promise((resolve, reject) => {
        const tx = db.transaction("tabs", "readwrite")
        const store = tx.objectStore("tabs")
        let directory: WorkspaceTabDirectory | undefined
        let failure: unknown
        drainDirectoryChanges(store, (value) => {
          if (value) {
            directory = value
            return
          }
          const legacy = store.get("current")
          legacy.onsuccess = () => {
            try {
              const state = decode(legacy.result) ?? initial
              if (state == null) return
              if (typeof state !== "object" || !("orderedDocs" in state) ||
                  !Array.isArray(state.orderedDocs) || !("lastActiveTabID" in state))
                throw new Error("Invalid saved tab directory")
              const saved = state as PersistableTabState<HoppTabDocument>
              const ids = new Set<string>()
              for (const entry of saved.orderedDocs) {
                if (!entry.tabID || ids.has(entry.tabID) || entry.doc.type === "deferred")
                  throw new Error("Invalid saved tab entry")
                ids.add(entry.tabID)
                store.put(superjson.stringify(entry), contentKey(entry.tabID))
              }
              directory = workspaceTabDirectory(saved)
              store.put(superjson.stringify(directory), "directory")
              store.delete("current")
            } catch (error) {
              failure = error
              tx.abort()
            }
          }
        })
        tx.oncomplete = () => resolve(directory)
        tx.onerror = tx.onabort = () => reject(failure ?? tx.error)
      })
    },
    async writeTabs(directory: WorkspaceTabDirectory, entries: WorkspaceTabEntry[]): Promise<void> {
      const contents = entries.map((entry) => {
        if (entry.doc.type === "deferred") throw new Error("Cannot save an unread tab")
        return [contentKey(entry.tabID), superjson.stringify(entry)] as const
      })
      directory = decode(superjson.stringify(directory)) as WorkspaceTabDirectory
      const previous = baseline
      const previousEntries = new Map(previous?.orderedDocs.map((entry) => [entry.tabID, entry]))
      const nextIDs = directory.orderedDocs.map(({ tabID }) => tabID)
      const change: DirectoryChange = {
        entries: directory.orderedDocs.filter((entry) =>
          JSON.stringify(previousEntries.get(entry.tabID)) !== JSON.stringify(entry)),
        removed: [...previousEntries.keys()].filter((id) => !nextIDs.includes(id)),
        order: JSON.stringify(previous?.orderedDocs.map(({ tabID }) => tabID)) !== JSON.stringify(nextIDs)
          ? nextIDs : undefined,
        active: previous?.lastActiveTabID !== directory.lastActiveTabID ? directory.lastActiveTabID : undefined,
        retain: directory.retainedTabIDs.filter((id) => !previous?.retainedTabIDs.includes(id)),
        release: (previous?.retainedTabIDs ?? []).filter((id) => !directory.retainedTabIDs.includes(id)),
      }
      baseline = directory
      return new Promise((resolve, reject) => {
        const tx = db.transaction("tabs", "readwrite")
        const store = tx.objectStore("tabs")
        // Contents and this small directory change are queued synchronously.
        // If pagehide discards callbacks, the next reader applies the change.
        // Each writer changes only its own entries, so an idle window cannot
        // erase another window's new tabs or edits.
        for (const [key, value] of contents) store.put(value, key)
        store.put(superjson.stringify(change), `change:${Date.now().toString().padStart(16, "0")}:${String(changeSequence++).padStart(12, "0")}:${writerID}`)
        drainDirectoryChanges(store, () => {})
        tx.oncomplete = () => resolve()
        tx.onerror = tx.onabort = () => {
          if (baseline === directory) baseline = previous
          reject(tx.error)
        }
      })
    },
  }
}
export type BrowserTabStore = Awaited<ReturnType<typeof openBrowserTabStore>>
