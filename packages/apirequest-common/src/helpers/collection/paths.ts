import type { HoppCollection } from "@apirequest/data"

export type FolderEntry = {
  folder: HoppCollection
  path: string
  label: string
}

// Keep the original tree indices, including when a search hides earlier siblings.
export function listFolderPaths(folders: HoppCollection[]) {
  const entries: FolderEntry[] = []
  function visit(items: HoppCollection[], path: string, prefix: string) {
    items.forEach((folder, index) => {
      const entry = { folder, path: path + index, label: prefix + folder.name }
      entries.push(entry)
      visit(folder.folders, entry.path + "/", entry.label + "/")
    })
  }
  visit(folders, "", "")
  return entries
}

export function normalizeFolderPath(text: string) {
  return text
    .trim()
    .replace(/[\\/]+/g, "/")
    .replace(/^\/|\/$/g, "")
    .toLowerCase()
}

export function searchFolders(entries: FolderEntry[], text: string) {
  const query = normalizeFolderPath(text)
  if (!query) return entries
  return entries.filter(({ folder, label }) =>
    normalizeFolderPath(query.includes("/") ? label : folder.name).includes(
      query
    )
  )
}

export function exactFolder(entries: FolderEntry[], text: string) {
  const query = normalizeFolderPath(text)
  const matches = entries.filter(
    ({ label }) => normalizeFolderPath(label) === query
  )
  return matches.length === 1 ? matches[0] : undefined
}

export type AddressEntry = {
  key: string
  label: string
  directory: FolderEntry
  method?: string
  requestIndex?: number
}

export function listAddresses(folders: FolderEntry[]): AddressEntry[] {
  const entries: AddressEntry[] = []
  for (const directory of folders) {
    const { folder, label, path } = directory
    const key = folder.id || folder._ref_id || path
    entries.push({ key: "folder:" + key, directory, label })
    folder.requests.forEach((request, requestIndex) => {
      entries.push({
        key:
          "request:" +
          (request.id || request._ref_id || path + "/" + requestIndex),
        label: label + "/" + request.name,
        directory,
        requestIndex,
        method: "method" in request ? request.method : "GQL",
      })
    })
  }
  return entries
}

// A trailing separator explicitly selects a folder, even if a request shares its name.
export function matchingAddresses(entries: AddressEntry[], text: string) {
  const query = normalizeFolderPath(text)
  const folderOnly = /[\\/]$/.test(text.trim())
  return entries.filter(
    (entry) =>
      (!folderOnly || !entry.method) &&
      normalizeFolderPath(entry.label) === query
  )
}
