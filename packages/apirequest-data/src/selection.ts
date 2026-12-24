import type { AutomationConfig } from "./automation"
import type { PublicationFolder } from "./documentation-publication"

type CaseIndex = Readonly<Record<string, readonly { id: string }[]>>
type Follow = NonNullable<AutomationConfig["followSelection"]>

// Only real folders participate. The synthetic workspace root must never
// subscribe a plan or public document to unrelated new top-level folders.
export function resolveSelection(
  folders: PublicationFolder[],
  selectedRequestIDs: readonly string[],
  follow?: Follow,
  automation?: { cases: CaseIndex; selectedCaseIDs: readonly string[] }
) {
  const requests = new Set(selectedRequestIDs)
  const selected = new Set(automation?.selectedCaseIDs)
  const followedFolders = new Set(follow?.folderIDs)
  const followedRequests = new Set(follow?.requestIDs)
  const captured: Follow = { folderIDs: [], requestIDs: [] }

  function visit(folder: PublicationFolder, inherited: boolean) {
    const include = inherited || followedFolders.has(folder.id)
    let total = 0
    let checked = 0
    for (const child of folder.folders) {
      const counts = visit(child, include)
      total += counts.total
      checked += counts.checked
    }
    for (const { id } of folder.requests) {
      if (!automation) {
        if (include) requests.add(id)
        total++
        if (requests.has(id)) checked++
        continue
      }
      const cases = automation.cases[id] ?? []
      if (!cases.length) continue
      const all = include || followedRequests.has(id)
      if (all) requests.add(id)
      let count = 0
      for (const entry of cases) {
        if (all) selected.add(entry.id)
        if (requests.has(id) && selected.has(entry.id)) count++
      }
      if (count === cases.length) captured.requestIDs.push(id)
      total += cases.length
      checked += count
    }
    if (folder.id && total > 0 && checked === total)
      captured.folderIDs.push(folder.id)
    return { total, checked }
  }
  for (const folder of folders) visit(folder, false)
  return {
    selectedRequestIDs: [...requests],
    selectedCaseIDs: [...selected],
    // Recompute only on explicit edits. Refreshing a snapshot or running
    // a plan must not promote a partial parent after a sibling is removed.
    followSelection: follow ?? captured,
  }
}

export function resolvePlanSelection(
  config: Partial<AutomationConfig>,
  folders: PublicationFolder[],
  cases: CaseIndex,
  editing = false
) {
  if (!editing && !config.followSelection) return config
  if (!config.selectedRequestIDs?.length || !config.selectedCaseIDs?.length) return config
  return {
    ...config,
    ...resolveSelection(
      folders,
      config.selectedRequestIDs,
      editing ? undefined : config.followSelection,
      { cases, selectedCaseIDs: config.selectedCaseIDs }
    ),
  }
}
