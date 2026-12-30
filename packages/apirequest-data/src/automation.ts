import { z } from "zod"
import { CaseMapSchema } from "./request-case"

/** Shared defaults and limits for saved automation plans and their runners. */
export const AutomationConfigSchema = z
  .object({
    dimension: z.enum(["model", "pricing", "gateway", "sichen"]).optional(),
    iterations: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
    delay: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    stopOnError: z.boolean().default(false),
    persistResponses: z.boolean().default(true),
    keepVariableValues: z.boolean().default(false),
    executeScripts: z.boolean().default(true),
    // Saved case definitions travel with the plan so background runs do not
    // depend on an open browser. Request-only plans omit this field.
    requestCases: CaseMapSchema.optional(),
    selectedCaseIDs: z.array(z.string()).optional(),
    selectedRequestIDs: z.array(z.string()).optional(),
    followSelection: z.object({
      folderIDs: z.array(z.string()),
      requestIDs: z.array(z.string()),
    }).optional(),
    casesOnly: z.boolean().optional(),
    webhook: z
      .object({
        enabled: z.boolean().default(false),
        includeErrorDetails: z.boolean().default(false),
        channelIDs: z.array(z.string().min(1).max(200)).optional(),
      })
      .strict()
      .refine(
        (value) =>
          !value.enabled ||
          value.channelIDs === undefined ||
          value.channelIDs.length > 0,
        "Select at least one notification channel"
      )
      .optional(),
  })
  .strict()

export type AutomationConfig = z.infer<typeof AutomationConfigSchema>

export function getAutomationConfig(
  config: Partial<AutomationConfig> = {}
): AutomationConfig {
  return AutomationConfigSchema.parse(config)
}

export type AutomationDeletionTarget =
  | { kind: "collection" | "request"; id: string }
  | { kind: "case"; id: string; requestID: string }

export type AutomationDeletionImpact = {
  cases: number
  plans: number
  schedules: number
}

export type AutomationDeletion = {
  collections: Set<string>
  // A missing remaining list means the request itself is being deleted.
  requests: Map<string, { removed: string[]; remaining?: string[] }>
}

export type AutomationTarget = {
  requestID?: string
  collectionID?: string
  config?: Partial<AutomationConfig>
}

export function emptyAutomationPlan(plan: AutomationTarget) {
  return plan.config?.selectedRequestIDs?.length === 0
}

// Only change references touched by this deletion. A collection-only plan
// continues to run the live contents of its collection until that root is deleted.
export function removeAutomationReferences(
  plan: AutomationTarget,
  deletion: AutomationDeletion
): AutomationTarget | undefined {
  const config = plan.config ?? {}
  const ids =
    config.selectedRequestIDs ?? (plan.requestID ? [plan.requestID] : [])
  const selected = new Set(config.selectedCaseIDs)
  const removed = new Set<string>()
  const dropped = new Set<string>()
  const rootDeleted =
    !!plan.collectionID && deletion.collections.has(plan.collectionID)
  const snapshots = config.requestCases && { ...config.requestCases }
  let changed = rootDeleted
  for (const id of ids) {
    const change = deletion.requests.get(id)
    if (!change) continue
    const affected = new Set(change.removed)
    for (const caseID of change.removed) {
      if (selected.has(caseID)) removed.add(caseID)
    }
    if (
      !change.remaining ||
      (change.removed.some((key) => selected.has(key)) &&
        !change.remaining.some((key) => selected.has(key)))
    ) {
      dropped.add(id)
      if (snapshots) delete snapshots[id]
    } else if (snapshots?.[id]?.some((entry) => affected.has(entry.id))) {
      snapshots[id] = snapshots[id].filter((entry) => !affected.has(entry.id))
      changed = true
    }
  }
  if (!changed && !removed.size && !dropped.size) return
  const kept = ids.filter((id) => !dropped.has(id))
  const next = { ...config }
  if (snapshots) next.requestCases = snapshots
  if (config.selectedCaseIDs)
    next.selectedCaseIDs = config.selectedCaseIDs.filter(
      (id) => !removed.has(id)
    )
  if (!kept.length || (next.casesOnly !== false && next.selectedCaseIDs?.length === 0)) {
    delete next.requestCases
    delete next.followSelection
    return {
      ...plan,
      requestID: undefined,
      collectionID: undefined,
      config: { ...next, selectedRequestIDs: [], selectedCaseIDs: [] },
    }
  }
  // 删除最后一个用例时保留独立选中的原始请求，清除已移除接口的跟随关系。
  if (next.followSelection && dropped.size) {
    next.followSelection = {
      ...next.followSelection,
      requestIDs: next.followSelection.requestIDs.filter((id) => !dropped.has(id)),
    }
  }
  if (config.selectedRequestIDs) next.selectedRequestIDs = kept
  return {
    ...plan,
    collectionID: rootDeleted ? undefined : plan.collectionID,
    requestID: kept.length === 1 ? kept[0] : undefined,
    config: next,
  }
}
