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
  automation?: { cases: CaseIndex; selectedCaseIDs: readonly string[]; includeRequests?: boolean }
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
      // 旧计划继续只跟随用例。混合计划把无用例接口计为一项，新增首条用例后改为跟随用例。
      if (!cases.length && !automation.includeRequests) continue
      const all = include || followedRequests.has(id)
      if (all) requests.add(id)
      if (!cases.length) {
        total++
        if (requests.has(id)) {
          checked++
          captured.requestIDs.push(id)
        }
        continue
      }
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
  if (!config.selectedRequestIDs?.length || !config.selectedCaseIDs) return config
  if (!config.selectedCaseIDs.length && config.casesOnly !== false) return config
  return {
    ...config,
    ...resolveSelection(
      folders,
      config.selectedRequestIDs,
      editing ? undefined : config.followSelection,
      { cases, selectedCaseIDs: config.selectedCaseIDs, includeRequests: config.casesOnly === false }
    ),
  }
}
