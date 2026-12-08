import { watch, type WatchStopHandle } from "vue"
import { useEventListener } from "@vueuse/core"
import type { WorkspaceTabsService } from "../tab/workspace-tabs"
import type { BrowserTabStore } from "./browser-tab-store"
import { restoreBrowserTabs } from "./workspace-tabs-restore"
import { workspaceTabDirectory } from "./workspace-tab-directory"
import type { WorkspaceTabEntry } from "./workspace-tab-directory"
import type { HoppTabDocument } from "~/helpers/tab/document"
import type { HoppTab, PersistableTabState } from "../tab"
import { cloneDeep } from "lodash-es"

export async function setupSplitWorkspaceTabs(
  tabs: WorkspaceTabsService,
  store: BrowserTabStore,
  readLegacy: () => Promise<unknown>,
  saveFailed: () => void
) {
  let restored = await restoreBrowserTabs()
  if (restored?.status === "error") throw new Error(restored.message)
  if (!restored) throw new Error("Workspace tab restore worker is unavailable")
  if (restored.status === "empty") {
    const legacy = await readLegacy()
    if (legacy != null) {
      // Conversion keeps the original values; validation happens when each
      // document is opened. Never replace an unread document with a summary.
      await store.initialize(legacy as PersistableTabState<HoppTabDocument>)
      restored = await restoreBrowserTabs()
    }
  }
  if (restored?.status === "error" || !restored)
    throw new Error("Unable to restore saved tabs")
  // Only the restored snapshot belongs to this window. Reading a newer
  // baseline could make another window's newly opened tabs look locally closed.
  store.setDirectoryBaseline(restored.status === "ready" ? restored.directory : undefined)
  const savedIDs = new Set(restored.status === "ready"
    ? restored.state.orderedDocs.map(({ tabID }) => tabID)
    : [])
  tabs.setTabLoader(async (id) => {
    const result = await restoreBrowserTabs(id)
    if (result?.status !== "ready") throw new Error("读取标签失败，请重试")
    const entry = result.state.orderedDocs.find(({ tabID }) => tabID === id)
    if (!entry || entry.doc.type === "deferred") throw new Error("标签内容不可用")
    const descriptor = tabs.getTabs().find((tab) => tab.id === id)?.document
    if (descriptor?.type === "deferred" && !descriptor.isDirty && descriptor.saveContext &&
        (entry.doc.type === "request" || entry.doc.type === "gql-request")) {
      const { restCollectionStore, navigateToFolderWithIndexPath } = await import("~/newstore/collections")
      const { indexSyncedRequests } = await import("~/helpers/local-workspace/collections")
      const location = indexSyncedRequests(restCollectionStore.value.state)(entry.doc.request, descriptor.requestRefID)
      const current = location && navigateToFolderWithIndexPath(
        restCollectionStore.value.state, location.folderPath.split("/").map(Number)
      )?.requests[location.requestIndex]
      if (current) {
        const { ensureRemoteRequest } = await import("~/helpers/remote-collections")
        const latest = await ensureRemoteRequest(current).catch(() => undefined)
        if (latest) entry.doc.request = cloneDeep(latest)
      }
    }
    return entry
  })
  performance.mark("workbench-tabs-data-ready")
  const merged = restored.status === "ready" && tabs.loadTabsFromPersistedState(restored.state, true)
  performance.mark("workbench-tabs-state-applied")

  const dirty = new Map<string, HoppTab<HoppTabDocument>>()
  const watched = new Map<string, { tab: HoppTab<HoppTabDocument>; stop: WatchStopHandle }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingDirectory = false
  let errorShown = false
  let saveQueued = false
  const persist = () => {
    clearTimeout(timer)
    timer = undefined
    if (!dirty.size && !pendingDirectory) return
    const changed = new Map(dirty)
    dirty.clear()
    pendingDirectory = false
    const entries: WorkspaceTabEntry[] = []
    for (const tab of changed.values())
      if (tab.document.type !== "deferred") entries.push(tabs.persistableTab(tab))
    const directory = workspaceTabDirectory(
      tabs.persistableTabState.value,
      tabs.getRetainedTabs().map(({ id }) => id)
    )
    // writeTabs creates its transaction before returning, including pagehide.
    void store.writeTabs(directory, entries).then(() => {
      errorShown = false
    }).catch((error) => {
      for (const [id, tab] of changed) if (!dirty.has(id)) dirty.set(id, tab)
      pendingDirectory = true
      console.error("Unable to save workspace tabs", error)
      if (!errorShown) saveFailed()
      errorShown = true
    })
  }
  const activeTabs = tabs.getActiveTabs()
  const attach = () => {
    const retained = [...activeTabs.value, ...tabs.getRetainedTabs()]
    const ids = new Set(retained.map(({ id }) => id))
    for (const [id, entry] of watched) {
      if (!ids.has(id)) {
        entry.stop()
        watched.delete(id)
        dirty.delete(id)
      }
    }
    for (const tab of retained) {
      if (tab.document.type === "deferred") continue
      if (watched.get(tab.id)?.tab === tab) continue
      const replaced = watched.get(tab.id)
      replaced?.stop()
      const stop = watch(() => tabs.persistableTab(tab), () => {
        dirty.set(tab.id, tab)
        if (tab.document.type === "test-runner") {
          clearTimeout(timer)
          timer = setTimeout(persist, 500)
        } else if (!saveQueued) {
          // Submit user edits before the next browser task. A transaction
          // started only during pagehide can be aborted by navigation.
          saveQueued = true
          queueMicrotask(() => {
            saveQueued = false
            persist()
          })
        }
      }, { deep: true, flush: "sync" })
      watched.set(tab.id, { tab, stop })
      if (replaced || !savedIDs.has(tab.id)) dirty.set(tab.id, tab)
      savedIDs.add(tab.id)
    }
  }
  watch(() => activeTabs.value.map((tab) => [tab, tab.document.type]), attach, { flush: "sync" })
  attach()
  watch(() => ({ id: tabs.currentTabID.value, ids: activeTabs.value.map(({ id }) => id) }), () => {
    attach()
    pendingDirectory = true
    persist()
  }, { flush: "post" })
  watch(() => activeTabs.value.filter(({ document }) => document.type === "deferred")
    .map(({ document }) => document), () => {
    pendingDirectory = true
    clearTimeout(timer)
    timer = setTimeout(persist, 500)
  }, { deep: true, flush: "sync" })
  useEventListener(window, "pagehide", () => {
    attach()
    persist()
  })
  if (merged || restored.status === "empty") {
    // User edits made while the worker was restoring take priority.
    if (merged) for (const tab of activeTabs.value)
      if (tab.document.type !== "deferred") dirty.set(tab.id, tab)
    pendingDirectory = true
    persist()
  }
}
