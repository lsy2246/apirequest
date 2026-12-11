import { openBrowserTabStore } from "./browser-tab-store"
import { WORKSPACE_TABS_STATE_SCHEMA } from "./validation-schemas"
import type { BrowserTabsRestore } from "./workspace-tabs-restore"
import type { WorkspaceTabEntry } from "./workspace-tab-directory"

async function restore(options: { tab?: string; page?: string }): Promise<BrowserTabsRestore> {
  const store = await openBrowserTabStore()
  try {
    const tabID = options.tab
    const directory = await store.readDirectory()
    if (!directory) return { status: "empty" }
    const selected = tabID ?? directory.lastActiveTabID
    let active = directory.orderedDocs.find(({ tabID }) => tabID === selected)
    if (options.page === "request" && active?.doc.originalType === "test-runner")
      active = directory.orderedDocs.find(({ doc }) => doc.originalType !== "test-runner")
    const state = { lastActiveTabID: active?.tabID ?? "", orderedDocs: directory.orderedDocs }
    const selectedID = tabID ?? active?.tabID
    if (!selectedID) return { status: "ready", state, directory }
    const saved = await store.readTab(selectedID)
    const result = WORKSPACE_TABS_STATE_SCHEMA.shape.orderedDocs.element.safeParse(saved)
    if (!result.success) throw new Error("Saved tab contents could not be read")
    const hydrated = result.data as WorkspaceTabEntry
    if (hydrated.doc.type === "test-runner" && ["running", "pausing", "paused"].includes(hydrated.doc.status))
      hydrated.doc.status = "stopped"
    if (active && hydrated.doc.type !== "test-runner" && hydrated.doc.type !== "websocket") {
      hydrated.doc.saveContext = active.doc.saveContext
      hydrated.doc.isDirty = active.doc.isDirty
      if (Object.hasOwn(active.doc, "inheritedProperties"))
        hydrated.doc.inheritedProperties = active.doc.inheritedProperties
    }
    return {
      status: "ready",
      directory,
      state: {
        ...state,
        orderedDocs: active
          ? state.orderedDocs.map((entry) => entry.tabID === selectedID ? hydrated : entry)
          : [...state.orderedDocs, hydrated],
      },
    }
  } finally {
    store.close()
  }
}

self.onmessage = (event: MessageEvent<{ tab?: string; page?: string }>) => {
  void restore(event.data)
    .then((result) => self.postMessage(result))
    .catch((error) => self.postMessage({ status: "error", message: String(error) }))
}
