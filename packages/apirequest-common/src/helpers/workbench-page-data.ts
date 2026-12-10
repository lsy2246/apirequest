import type { McpTokenSummary } from "@apirequest/data"
import type { AutomationSchedule, McpProposalPage, SavedWorkbenchPlan } from "./workbench-mcp"
import type { RuleServer } from "./mockServer/rules"
import type { queryWebHistory } from "./workbench-history-results"
import type { CaptureFirstPageData } from "./workbench-capture"
import type { WorkbenchReport } from "~/composables/workbenchReports"

export type AutomationOverview = {
  plans: SavedWorkbenchPlan[]
  schedules: AutomationSchedule[] | Promise<AutomationSchedule[]>
}
export type AIAccessState = {
  enabled: boolean
  tokens?: McpTokenSummary[]
  approvalRequired: boolean
  pendingCount: number
  nextPendingExpiry: number | null
  guide: { entities?: string[] }
}
export type AIAccessPageData = AIAccessState & {
  proposals?: { view: "pending" | "changes"; page: McpProposalPage }
  plans?: AutomationOverview
}
type FirstPageData = {
  "/capture": CaptureFirstPageData
  "/ai-access": AIAccessPageData
  "/automation": AutomationOverview
  "/mock": RuleServer[]
  "/history": Awaited<ReturnType<typeof queryWebHistory>>
}
type Page = keyof FirstPageData
const prepared: Partial<FirstPageData> = {}
const visited = new Set<Page>()
const pending = new Map<Page, Promise<void>>()

// Prepare the destination's visible data. Automation can consume the in-flight
// snapshot after its page has mounted.
export function prepareWorkbenchPage(path: string, query: { tab?: unknown } = {}): Promise<void> | undefined {
  if (path !== "/automation" && path !== "/mock" && path !== "/history" && path !== "/ai-access" && path !== "/capture") return
  if (visited.has(path) || prepared[path]) return
  const existing = pending.get(path)
  if (existing) return existing
  const load = async () => {
    if (path === "/automation") {
      const { listWorkbenchConfigs, workbenchMcpAPI } = await import("./workbench-mcp")
      const schedules = workbenchMcpAPI<AutomationSchedule[]>("automation/schedules")
      // The panel handles failures even if the schedule request settles before it mounts.
      void schedules.catch(() => {})
      const plans = await listWorkbenchConfigs<SavedWorkbenchPlan>("automation")
      prepared[path] = { plans, schedules }
    } else if (path === "/ai-access") {
      const { workbenchMcpAPI, listWorkbenchConfigs } = await import("./workbench-mcp")
      const view = query.tab
      const [state, proposals, plans] = await Promise.all([
        workbenchMcpAPI<AIAccessState>("state"),
        view === "pending" || view === "changes"
          ? workbenchMcpAPI<McpProposalPage>(`proposals?view=${view}`).then((page) => ({ view, page } as const))
          : undefined,
        view === "configs"
          ? Promise.all([
              listWorkbenchConfigs<SavedWorkbenchPlan>("automation"),
              workbenchMcpAPI<AutomationSchedule[]>("automation/schedules"),
              import("~/components/workbench/SavedPlans.vue"),
            ]).then(([plans, schedules]) => ({ plans, schedules }))
          : undefined,
      ])
      prepared[path] = { ...state, proposals, plans }
    } else if (path === "/capture") {
      const { loadCaptureFirstPage } = await import("./workbench-capture")
      prepared[path] = await loadCaptureFirstPage()
    } else if (path === "/mock") {
      const { mockRuleAPI } = await import("./mockServer/rules")
      prepared[path] = await mockRuleAPI<RuleServer[]>()
    } else {
      const [{ queryWebHistory }, { refreshWebHistory }] = await Promise.all([
        import("./workbench-history-results"), import("./refresh-history"),
      ])
      const [page] = await Promise.all([
        queryWebHistory({ search: "", starred: false }),
        refreshWebHistory?.(false),
      ])
      prepared[path] = page
    }
  }
  const loading = load().finally(() => pending.delete(path))
  pending.set(path, loading)
  return loading
}

export function takeWorkbenchPageData<P extends Page>(path: P): FirstPageData[P] | undefined {
  const data = prepared[path]
  delete prepared[path]
  if (data) visited.add(path)
  return data
}

export async function loadAutomationOverview() {
  await prepareWorkbenchPage("/automation")
  return takeWorkbenchPageData("/automation")
}

export async function loadAIAccessPageData(query: { tab?: unknown } = {}) {
  await prepareWorkbenchPage("/ai-access", query)
  return takeWorkbenchPageData("/ai-access")
}

const reportSnapshots = new WeakMap<Promise<WorkbenchReport[]>, WorkbenchReport[]>()
let preparedReports: { request: Promise<WorkbenchReport[]>; controller: AbortController } | undefined

function requestAutomationReports(signal?: AbortSignal) {
  const request = import("./workbench-mcp").then(({ workbenchMcpAPI }) =>
    signal
      ? workbenchMcpAPI<WorkbenchReport[]>("automation/reports", undefined, signal)
      : workbenchMcpAPI<WorkbenchReport[]>("automation/reports")
  )
  void request.then((reports) => reportSnapshots.set(request, reports), () => {})
  return request
}

export function prefetchAutomationReports() {
  if (visited.has("/automation") || preparedReports) return
  const controller = new AbortController()
  preparedReports = { request: requestAutomationReports(controller.signal), controller }
}

export function clearPreparedAutomationReports() {
  preparedReports?.controller.abort()
  preparedReports = undefined
}

export function prepareAutomationReports() {
  const request = preparedReports?.request ?? requestAutomationReports()
  preparedReports = undefined
  return request
}

export function getPreparedAutomationReports(request?: Promise<WorkbenchReport[]>) {
  return request ? reportSnapshots.get(request) : undefined
}
