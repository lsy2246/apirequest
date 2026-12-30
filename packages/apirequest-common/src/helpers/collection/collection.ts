import { HoppCollection } from "@apirequest/data"
import { getService } from "~/modules/dioc"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { cascadeParentCollectionForProperties } from "~/newstore/collections"
import { stripClientLocalValuesForWire } from "../clientLocalVariables"
import { CollectionDataProps } from "../backend/helpers"
import { CollectionFolder } from "../backend/queries/PublishedDocs"

function inFolder(path: string | undefined, folder: string) {
  return path === folder || path?.startsWith(folder + "/") === true
}

// Compute every destination from the original path. A sibling can occupy the
// moved folder's former index, so a second pass would move that sibling too.
function rebindFolders(resolve: (path: string) => string | null) {
  const tabs = getService(WorkspaceTabsService).getTabsRefTo(
    (tab) => tab.document.saveContext?.originLocation === "user-collection"
  )
  for (const tab of tabs) {
    const doc = tab.value.document
    const ctx = doc.saveContext
    if (!ctx) continue
    const next = resolve(ctx.folderPath)
    if (next === ctx.folderPath) continue
    if (next !== null) {
      ctx.folderPath = next
      continue
    }
    doc.saveContext = null
    doc.isDirty = true
    if (doc.type === "request") doc.request.responses = {}
    if (doc.type === "request" || doc.type === "gql-request") {
      doc.inheritedProperties = undefined
    }
  }
}

function shiftSibling(path: string, parent: string, from: number, to: number) {
  const prefix = parent ? parent + "/" : ""
  if (!path.startsWith(prefix)) return path
  const [segment, ...rest] = path.slice(prefix.length).split("/")
  const index = Number(segment)
  if (!segment || !Number.isInteger(index)) return path
  const offset =
    from < index && index <= to ? -1 : to <= index && index < from ? 1 : 0
  return prefix + [index + offset, ...rest].join("/")
}

export function resolveSaveContextOnCollectionReorder({
  lastIndex,
  newIndex,
  folderPath,
}: {
  lastIndex: number
  newIndex: number
  folderPath: string
}) {
  const source = folderPath ? folderPath + "/" + lastIndex : String(lastIndex)
  const target =
    newIndex === -1 ? Infinity : newIndex > lastIndex ? newIndex - 1 : newIndex
  if (target === lastIndex) return
  rebindFolders((path) => {
    if (!inFolder(path, source))
      return shiftSibling(path, folderPath, lastIndex, target)
    if (newIndex === -1) return null
    return (
      (folderPath ? folderPath + "/" : "") + target + path.slice(source.length)
    )
  })
}

export function moveFolderSaveContexts(
  source: string,
  destination: string,
  index: number
) {
  const segments = source.split("/")
  const from = Number(segments.pop())
  const parent = segments.join("/")
  const shift = (path: string) => shiftSibling(path, parent, from, Infinity)
  const target = destination ? shift(destination) + "/" + index : String(index)
  rebindFolders((path) =>
    inFolder(path, source) ? target + path.slice(source.length) : shift(path)
  )
  return target
}

export function updateInheritedPropertiesForAffectedRequests(
  path: string,
  type: "rest" | "graphql"
) {
  const tabService = getService(WorkspaceTabsService)
  const effectedTabs = tabService.getTabsRefTo((tab) => {
    if ("type" in tab.document && tab.document.type === "test-runner")
      return false
    return inFolder(tab.document.saveContext?.folderPath, path)
  })
  effectedTabs.forEach((tab) => {
    if (
      "type" in tab.value.document &&
      tab.value.document.type === "test-runner"
    )
      return
    if (!("inheritedProperties" in tab.value.document)) return
    if (
      tab.value.document.saveContext?.originLocation === "user-collection" &&
      tab.value.document.inheritedProperties
    ) {
      tab.value.document.inheritedProperties =
        cascadeParentCollectionForProperties(
          tab.value.document.saveContext.folderPath,
          type
        )
    }
  })
}
export function getFoldersByPath(
  collections: HoppCollection[],
  path: string
): HoppCollection[] {
  if (!path) return collections
  // path will be like this "0/0/1" these are the indexes of the folders
  const pathArray = path.split("/").map((index) => parseInt(index))
  let currentCollection = collections[pathArray[0]]
  if (pathArray.length === 1) {
    return currentCollection.folders
  }
  for (let i = 1; i < pathArray.length; i++) {
    const folder = currentCollection.folders[pathArray[i]]
    if (folder) currentCollection = folder
  }
  return currentCollection.folders
}
/**
 * Transforms a collection to the format expected by team or personal collections.
 * BE expects CollectionFolder format with a data field containing auth, headers, variables, and description.
 *
 * @param collection The collection to transform
 * @returns The transformed collection
 */
export function transformCollectionForImport(
  collection: HoppCollection
): CollectionFolder {
  const folders = (collection.folders ?? []).map(transformCollectionForImport)
  const data: CollectionDataProps = {
    auth: collection.auth,
    headers: collection.headers,
    variables: stripClientLocalValuesForWire(collection.variables ?? []),
    // Round-trip the local-store key so the team-collection-added handler
    // (`TeamCollectionsService.addCollection`) can migrate the importer's
    // secret entries from this `_ref_id` to the backend-assigned `id`.
    _ref_id: collection._ref_id,
    description: collection.description,
    preRequestScript: collection.preRequestScript ?? "",
    testScript: collection.testScript ?? "",
  }
  const obj: CollectionFolder = {
    name: collection.name,
    folders: folders,
    requests: collection.requests,
    data: JSON.stringify(data),
  }
  if (collection.id) obj.id = collection.id
  return obj
}
