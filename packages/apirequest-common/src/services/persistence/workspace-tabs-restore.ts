import type { HoppTabDocument } from "~/helpers/tab/document"
import type { PersistableTabState } from "../tab"
import type { WorkspaceTabDirectory } from "./workspace-tab-directory"

export type BrowserTabsRestore =
  | { status: "ready"; state: PersistableTabState<HoppTabDocument>; directory: WorkspaceTabDirectory }
  | { status: "empty" }
  | { status: "error"; message: string }

declare global {
  interface Window {
    __WORKBENCH_TAB_RESTORE__?: Promise<BrowserTabsRestore | undefined>
  }
}

export function restoreBrowserTabs(tabID?: string) {
  if (!tabID && window.__WORKBENCH_TAB_RESTORE__) {
    const prefetched = window.__WORKBENCH_TAB_RESTORE__
    delete window.__WORKBENCH_TAB_RESTORE__
    return prefetched
  }
  return new Promise<BrowserTabsRestore | undefined>((resolve) => {
    try {
      const worker = new Worker(
        new URL("./workspace-tabs-restore.worker.ts", import.meta.url),
        { type: "module" }
      )
      const finish = (result?: BrowserTabsRestore) => {
        worker.terminate()
        resolve(result)
      }
      worker.onmessage = (event: MessageEvent<BrowserTabsRestore>) => finish(event.data)
      worker.onerror = worker.onmessageerror = () => finish()
      const run = new URLSearchParams(location.search).get("run")
      worker.postMessage({
        tab: tabID ?? (location.pathname === "/automation" ? run : undefined),
        page: tabID ? undefined : location.pathname === "/automation" ? undefined : "request",
      })
    } catch {
      resolve(undefined)
    }
  })
}
