import type { HoppDeferredDocument, HoppTabDocument } from "~/helpers/tab/document"
import type { PersistableTabState } from "../tab"

export type WorkspaceTabEntry = PersistableTabState<HoppTabDocument>["orderedDocs"][number]
export type WorkspaceTabDirectory = {
  version: 1
  lastActiveTabID: string
  orderedDocs: Array<{ tabID: string; doc: HoppDeferredDocument }>
  retainedTabIDs: string[]
}

export function describeWorkspaceTab({ tabID, doc }: WorkspaceTabEntry) {
  if (doc.type === "deferred") return { tabID, doc }
  const summary: HoppDeferredDocument = {
    type: "deferred",
    originalType: doc.type,
    name: "Untitled",
    isDirty: doc.isDirty,
  }
  if (doc.type === "test-runner") summary.name = doc.collection.name
  else {
    summary.saveContext = doc.saveContext
    if (doc.type === "websocket") summary.name = doc.name
    else if (doc.type === "request" || doc.type === "gql-request") {
      summary.name = doc.request.name
      summary.requestRefID = doc.request._ref_id ?? doc.request.id
      if (doc.type === "request") summary.method = doc.request.method
    } else summary.name = doc.response.name
  }
  return { tabID, doc: summary }
}

export function workspaceTabDirectory(
  state: PersistableTabState<HoppTabDocument>,
  retainedTabIDs: string[] = []
): WorkspaceTabDirectory {
  return {
    version: 1,
    lastActiveTabID: state.lastActiveTabID,
    orderedDocs: state.orderedDocs.map(describeWorkspaceTab),
    retainedTabIDs,
  }
}
