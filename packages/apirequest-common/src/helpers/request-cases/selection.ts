import {
  isGQLRequest,
  publicationCatalog,
  resolvePlanSelection,
  type AutomationConfig,
  type CaseMap,
  type HoppCollection,
} from "@apirequest/data"

export function localPlanSelection(tree: HoppCollection[], cases: CaseMap) {
  // Synced requests can have a server ID but still store cases by local ref.
  const indexed = { ...cases }
  function visit(folder: HoppCollection) {
    for (const request of folder.requests) {
      if (isGQLRequest(request)) {
        delete indexed[request.id || request._ref_id || ""]
      } else if (request.id && request._ref_id && cases[request._ref_id]) {
        indexed[request.id] ??= cases[request._ref_id]
      }
    }
    folder.folders.forEach(visit)
  }
  tree.forEach(visit)
  const folders = tree.map(publicationCatalog)
  return (config: Partial<AutomationConfig>, editing = false) =>
    resolvePlanSelection(config, folders, indexed, editing)
}
