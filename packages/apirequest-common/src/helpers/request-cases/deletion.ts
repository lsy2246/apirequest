import { localPlanSelection } from "./selection"
import {
  removeAutomationReferences,
  type AutomationDeletion,
  type AutomationDeletionImpact,
  type AutomationDeletionTarget,
  type AutomationTarget,
  type CaseMap,
  type HoppCollection,
} from "@apirequest/data"
import { platform } from "~/platform"
import { workbenchMcpAPI } from "../workbench-mcp"

export async function deletionImpact(target: AutomationDeletionTarget) {
  if (platform.localDesktop) {
    const { useWorkbenchRequestCases } =
      await import("~/composables/workbenchRequestCases")
    return useWorkbenchRequestCases().previewDeletion(target)
  }
  return workbenchMcpAPI<AutomationDeletionImpact>(
    "request-cases/deletion-impact",
    target
  )
}

export function localDeletion(
  tree: HoppCollection[],
  cases: CaseMap,
  plans: AutomationTarget[],
  target: AutomationDeletionTarget,
  replacement?: CaseMap[string]
) {
  const deletion: AutomationDeletion = {
    collections: new Set(),
    requests: new Map(),
  }
  const parents = new Map<string, string>()
  const selectedIDs = new Map<string, string>()
  const nextCases = { ...cases }
  const impact = { cases: 0, plans: 0, schedules: 0 }
  const key = (item: { id?: string; _ref_id?: string }) =>
    item.id || item._ref_id
  const visit = (nodes: HoppCollection[], deleting = false): HoppCollection[] =>
    nodes.flatMap((node) => {
      const folder = key(node)
      const drop =
        deleting || (target.kind === "collection" && folder === target.id)
      if (drop && folder) deletion.collections.add(folder)
      const folders = visit(node.folders, drop)
      const requests = node.requests.filter((request) => {
        const id = key(request)
        if (!id) return true
        // Desktop editors key cases by _ref_id. A synced plan can still select
        // the same request by its server id.
        const localID = request._ref_id || id
        selectedIDs.set(localID, id)
        if (folder) {
          parents.set(id, folder)
          parents.set(localID, folder)
        }
        if (!drop && !(target.kind === "request" && target.id === id))
          return true
        const removed = new Set<string>()
        for (const key of new Set([id, localID])) {
          for (const entry of cases[key] ?? []) removed.add(entry.id)
          delete nextCases[key]
        }
        const change = { removed: [...removed] }
        deletion.requests.set(id, change)
        deletion.requests.set(localID, change)
        impact.cases += removed.size
        return false
      })
      return drop ? [] : [{ ...node, folders, requests }]
    })
  const nextTree = visit(tree)
  if (target.kind === "case") {
    const before = cases[target.requestID] ?? []
    const after =
      replacement ?? before.filter((entry) => entry.id !== target.id)
    const remaining = after.map((entry) => entry.id)
    const keep = new Set(remaining)
    const removed = before
      .map((entry) => entry.id)
      .filter((id) => !keep.has(id))
    deletion.requests.set(target.requestID, { removed, remaining })
    const selectedID = selectedIDs.get(target.requestID)
    if (selectedID) deletion.requests.set(selectedID, { removed, remaining })
    nextCases[target.requestID] = after
    impact.cases = removed.length
  } else if (!deletion.collections.size && !deletion.requests.size) {
    throw new Error("Deletion target no longer exists")
  }
  const resolve = localPlanSelection(tree, cases)
  const nextPlans = plans.map((plan) => {
    const current = plan.config?.followSelection ? { ...plan, config: resolve(plan.config) } : plan
    const next = removeAutomationReferences(current, deletion)
    if (!next) return plan
    impact.plans++
    const first = next.config?.selectedRequestIDs?.[0] ?? next.requestID
    if (first) next.collectionID = parents.get(first) ?? next.collectionID
    return next
  })
  return { impact, nextTree, nextCases, nextPlans }
}
