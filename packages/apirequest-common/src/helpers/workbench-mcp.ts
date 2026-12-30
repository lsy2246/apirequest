import { workbenchFetch } from "./workbench-update"
import type { AutomationConfig } from "@apirequest/data"
import type { RemoteCollectionIndex } from "./remote-collections"
import type { RequestCaseSummary } from "./request-cases/automation"
import { serviceLimitMessage } from "./service-limit-error"
import { platform } from "~/platform"

export type McpProposalSummary = {
  batchSize?: number
  id: string
  status: string
  createdAt: number
  expiresAt: number
  automatic?: boolean
  tokenName?: string
  tokenId?: string
  durationMs?: number
  change: {
    entity: string
    operation: string
    reason: string
  }
}

export type McpProposal = McpProposalSummary & {
  batch?: McpProposal[]
  change: McpProposalSummary["change"] & {
    id?: string
    data?: unknown
  }
  changedFields?: string[]
  before: unknown
  after: unknown
  result?: unknown
  error?: string
}

export type McpProposalPage = {
  items: McpProposalSummary[]
  nextCursor: string | null
}
export type SavedWorkbenchPlan = {
  id: string
  name: string
  collectionID?: string
  requestID?: string
  environmentID?: string
  config?: Partial<AutomationConfig> & {
    mode?: "requests" | "duration"
    concurrency?: number
    requests?: number
    durationSeconds?: number
    timeoutMs?: number
  }
  url?: string
  protocols?: string[]
}

export type AutomationScheduleRule =
  | { type: "interval"; minutes: number }
  | { type: "daily"; time: string; timezone: string }
  | { type: "weekly"; time: string; timezone: string; weekday: number }

export type AutomationSchedule = {
  planID: string
  environmentID: string | null
  rule: AutomationScheduleRule | null
  draftRule?: AutomationScheduleRule | null
  nextRunAt: number | null
}

export type AutomationCaseCatalog = {
  index: RemoteCollectionIndex
  cases: Record<string, RequestCaseSummary[]>
  revisions: Record<string, number>
  coverage?: { folderIDs: string[]; requestIDs: string[] }
}

export function automationCatalogSelection(plan?: SavedWorkbenchPlan) {
  const selectedRequestIDs =
    plan?.config?.selectedRequestIDs ?? Object.keys(plan?.config?.requestCases ?? {})
  const caseIDs = plan?.config?.selectedCaseIDs
  const scope = plan && !selectedRequestIDs.length && caseIDs === undefined
    ? undefined
    : { type: "selection" as const, caseIDs }
  return [selectedRequestIDs, scope] as const
}

export function loadAutomationCaseCatalog(plan: SavedWorkbenchPlan, signal: AbortSignal) {
  const [selectedRequestIDs, scope] = automationCatalogSelection(plan)
  return workbenchMcpAPI<AutomationCaseCatalog>("request-cases/catalog", { selectedRequestIDs, scope }, signal)
}

export const workbenchSchedulesAvailable = () =>
  !import.meta.env.VITE_WORKBENCH_NATIVE && !platform.localDesktop

export async function workbenchMcpAPI<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  if (import.meta.env.VITE_WORKBENCH_NATIVE || platform.localDesktop) {
    const { nativeMcpAPI } = await import("./native-workbench-mcp")
    return nativeMcpAPI<T>(path, body)
  }
  const base = import.meta.env.VITE_BACKEND_API_URL.replace(/\/$/, "")
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const response = await workbenchFetch(`${base}/workbench-mcp/${path}`, {
    credentials: "omit",
    cache: "no-store",
    signal,
    method: body === undefined ? "GET" : "POST",
    headers: {
      "X-Workbench-Local": "1",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: payload,
  })
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    if (data.code === "AUTOMATION_RUN_TOO_LARGE" && payload) {
      const size = new TextEncoder().encode(payload).byteLength / (1024 * 1024)
      const limit = data.limit / (1024 * 1024)
      throw new Error(`运行数据大小为 ${size.toFixed(2)} MiB，超过服务端 ${limit} MiB 上限。`)
    }
    throw new Error(
      serviceLimitMessage(response.status, data, response.headers?.get("Retry-After")) ??
        (typeof data.message === "string" ? data.message : `HTTP ${response.status}`)
    )
  }
  return response.json()
}

/** Continue only when the server advances the offset. */
export async function listWorkbenchConfigs<T>(
  kind: string,
  signal?: AbortSignal
): Promise<T[]> {
  const path = `configs/${encodeURIComponent(kind)}`
  const items: T[] = []
  let offset = 0
  for (;;) {
    const page = await workbenchMcpAPI<{ items: T[]; nextOffset?: number | null }>(
      offset === 0 ? path : `${path}?offset=${offset}`, undefined, signal
    )
    items.push(...page.items)
    if (page.nextOffset == null) return items
    if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset)
      throw new Error("配置列表未返回下一页，请重试")
    offset = page.nextOffset
  }
}
