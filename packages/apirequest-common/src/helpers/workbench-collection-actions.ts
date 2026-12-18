import { cloneDeep } from "lodash-es"
import { generateUniqueRefId, type ActionCall } from "@apirequest/data"
import {
  moveRESTFolder,
  moveRESTRequest,
  updateRESTRequestOrder,
  updateRESTCollectionOrder,
  sortRESTFolder,
  sortRESTCollection,
  duplicateRESTCollection,
  saveRESTRequestAs,
} from "~/newstore/collections"
import {
  ensureAllRemoteCollections,
  remoteCollectionLocation,
  remoteRequestLocation,
} from "./remote-collections"

function collection(id: string) {
  const row = remoteCollectionLocation({ id, _ref_id: id })
  if (!row) throw new Error("Collection not found")
  return row
}
function locate(id: string) {
  const row = remoteRequestLocation({ id }) ?? remoteRequestLocation({ _ref_id: id })
  if (!row) throw new Error("Request not found")
  return row
}
export async function editCollectionTree({ action, params: p }: ActionCall) {
  const tree = await ensureAllRemoteCollections(
    action === "request.duplicate" || action === "collection.duplicate"
  )
  if (action === "collection.search") {
    const results: unknown[] = []
    const match = (s: string) => s.toLowerCase().includes(p.query.toLowerCase())
    function visit(folders: typeof tree) {
      for (const folder of folders) {
        const id = folder.id ?? folder._ref_id
        if (match(folder.name)) results.push({ type: "folder", id, name: folder.name })
        for (const request of folder.requests) {
          const url = "endpoint" in request ? request.endpoint : request.url
          if (match(request.name) || match(url ?? ""))
            results.push({
              type: "request",
              id: request.id ?? request._ref_id,
              name: request.name,
              collectionId: id,
              url,
            })
        }
        visit(folder.folders)
      }
    }
    visit(tree)
    return { results }
  }
  if (["collection.expand", "collection.collapse", "collection.reveal"].includes(action)) {
    const { invokeAction, activeActions$ } = await import("./actions")
    if (!activeActions$.value.includes("collection.tree-expansion"))
      throw new Error("Open the collections page first")
    const path = p.id ? collection(p.id).path : undefined
    if (action === "collection.reveal") invokeAction("collection.reveal-folder", { path: path! })
    else
      await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error("Collection tree unavailable")), 3000)
        invokeAction("collection.tree-expansion", {
          path,
          open: action === "collection.expand",
          complete: () => {
            clearTimeout(deadline)
            resolve()
          },
        })
      })
    return { path, action }
  }
  if (action === "collection.sort") {
    if (!p.id) sortRESTCollection(null, p.order)
    else sortRESTFolder(collection(p.id).path, p.order)
  } else if (action === "collection.duplicate") {
    duplicateRESTCollection(collection(p.id).path)
  } else if (action === "collection.move") {
    const path = collection(p.id).path
    const target = p.parentId ? collection(p.parentId).path : null
    if (path === target || target?.startsWith(path + "/")) throw new Error("Cannot move a folder into itself")
    moveRESTFolder(path, target)
  } else if (action === "collection.reorder") {
    const path = collection(p.id).path
    const before = p.beforeId ? collection(p.beforeId).path : null
    if (before && before.split("/").slice(0, -1).join("/") !== path.split("/").slice(0, -1).join("/"))
      throw new Error("Reordering requires the same parent")
    updateRESTCollectionOrder(path, before)
  } else {
    const { folderPath, requestIndex } = locate(p.id)
    if (action === "request.move") moveRESTRequest(folderPath, requestIndex, collection(p.collectionId).path)
    else if (action === "request.reorder") {
      const before = p.beforeId ? locate(p.beforeId) : undefined
      if (before && before.folderPath !== folderPath) throw new Error("Reordering requires the same folder")
      updateRESTRequestOrder(requestIndex, before?.requestIndex ?? null, folderPath)
    } else if (action === "request.duplicate") {
      const { navigateToFolderWithIndexPath, restCollectionStore } = await import("~/newstore/collections")
      const folder = navigateToFolderWithIndexPath(
        restCollectionStore.value.state,
        folderPath.split("/").map(Number)
      )
      const draft = cloneDeep(folder?.requests[requestIndex])
      if (!draft || (draft.id !== p.id && draft._ref_id !== p.id)) throw new Error("Request moved")
      delete draft.id
      draft._ref_id = generateUniqueRefId("req")
      saveRESTRequestAs(p.collectionId ? collection(p.collectionId).path : folderPath, draft)
      return { refId: draft._ref_id }
    } else throw new Error("Unknown tree action")
  }
  return { id: p.id, action, dispatched: true }
}
