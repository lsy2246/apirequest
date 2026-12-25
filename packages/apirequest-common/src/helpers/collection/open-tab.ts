import {
  isGQLRequest,
  type HoppRESTRequest,
  type HoppGQLRequest,
} from "@apirequest/data"
import { cloneDeep } from "lodash-es"
import { cascadeParentCollectionForProperties } from "~/newstore/collections"
import type { WorkspaceTabsService } from "~/services/tab/workspace-tabs"

export type CollectionSelection = {
  request: HoppRESTRequest | HoppGQLRequest
  folderPath: string
  requestIndex: string
}

// The tree and address bar must reuse the same tab, including unsaved edits.
export function openCollectionTab(
  tabs: WorkspaceTabsService,
  { request, folderPath, requestIndex }: CollectionSelection
) {
  const saveContext = {
    originLocation: "user-collection" as const,
    folderPath,
    requestIndex: Number(requestIndex),
    requestRefID: request._ref_id || request.id,
  }
  const existing = tabs.getTabRefWithSaveContext(saveContext)
  if (existing) {
    if (tabs.currentActiveTab.value?.id === existing.value.id)
      tabs.refreshSavedRequest?.()
    tabs.setActiveTab(existing.value.id)
    return
  }
  const common = {
    saveContext,
    isDirty: false,
    inheritedProperties: cascadeParentCollectionForProperties(
      folderPath,
      "rest"
    ),
  }
  if (isGQLRequest(request)) {
    tabs.createNewTab({
      ...common,
      type: "gql-request",
      request: cloneDeep(request),
      cursorPosition: 0,
    })
  } else {
    tabs.createNewTab({
      ...common,
      type: "request",
      request: cloneDeep(request),
    })
  }
}
