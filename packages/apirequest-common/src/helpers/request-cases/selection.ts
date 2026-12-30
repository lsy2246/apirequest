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
  const gql = new Set<string>()
  function visit(folder: HoppCollection) {
    for (const request of folder.requests) {
      if (isGQLRequest(request)) {
        gql.add(request.id || request._ref_id || "")
      } else if (request.id && request._ref_id && cases[request._ref_id]) {
        indexed[request.id] ??= cases[request._ref_id]
      }
    }
    folder.folders.forEach(visit)
  }
  tree.forEach(visit)
  const folders = tree.map(publicationCatalog)
  // 混合计划只允许 REST 接口，不把没有用例的 GraphQL 节点当作原始请求。
  function filterREST(folder: ReturnType<typeof publicationCatalog>) {
    folder.requests = folder.requests.filter(({ id }) => !gql.has(id))
    folder.folders.forEach(filterREST)
  }
  folders.forEach(filterREST)
  return (config: Partial<AutomationConfig>, editing = false) =>
    resolvePlanSelection(config, folders, indexed, editing)
}
