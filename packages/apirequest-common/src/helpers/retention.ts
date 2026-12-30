import {
  captureItem,
  planRetention,
  retentionBatches,
  retentionCriteria,
  retentionDue,
  retentionKinds,
  retentionPolicy,
  retentionStats,
  sameRetentionItem,
  type RetentionCriteria,
  type RetentionItem,
  type RetentionKind,
  type RetentionPolicy,
  type RetentionRule,
  type RetentionStats,
} from "@apirequest/data"
import { workbenchMcpAPI, workbenchSchedulesAvailable } from "./workbench-mcp"
import { notifyWorkbenchChange } from "~/services/workbench-realtime.service"

export type RetentionSettings = {
  historyConflict?: boolean
  rules: RetentionPolicy
  revision: number
  capture: boolean
}
type Summary = RetentionStats & {
  skipped: number
  remaining: number
  samples: { name?: string; time: number }[]
}
type Preview = Summary & { token: string }
type Step = {
  processed: number
  removed: number
  remaining: number
  reportIds: string[]
}
const policyKey = "workbench-retention-policy"
const remote = <T>(body: unknown) => workbenchMcpAPI<T>("retention", body)
const server = (kind: RetentionKind, s: RetentionSettings) =>
  workbenchSchedulesAvailable() && (kind !== "capture" || s.capture)
const local = (kind: RetentionKind, s: RetentionSettings) =>
  !server(kind, s) || kind === "automation" || kind === "load"

export async function retentionSettings(): Promise<RetentionSettings> {
  if (workbenchSchedulesAvailable()) return remote({ action: "settings" })
  const { invoke } = await import("@tauri-apps/api/core")
  const { NATIVE_STORE_SCOPE: scope } = await import("~/kernel/store")
  const saved = await invoke<RetentionSettings | null>("workbench_store", {
    action: { type: "get", scope, key: policyKey },
  })
  return {
    rules: retentionPolicy.parse(saved?.rules ?? {}),
    revision: saved?.revision ?? 0,
    capture: true,
  }
}
export async function saveRetention(
  kind: RetentionKind,
  rule: RetentionRule,
  revision: number
): Promise<RetentionSettings> {
  retentionCriteria.parse({ kind, rule })
  if (workbenchSchedulesAvailable())
    return remote({ action: "save", kind, rule, revision })
  const { invoke } = await import("@tauri-apps/api/core")
  const { NATIVE_STORE_SCOPE: scope } = await import("~/kernel/store")
  const state = await retentionSettings()
  if (state.revision !== revision) throw new Error("Reload settings")
  const next = {
    ...state,
    revision: revision + 1,
    rules: { ...state.rules, [kind]: rule },
  }
  await invoke("workbench_store", {
    action: { type: "put", scope, key: policyKey, value: next },
  })
  return next
}

async function localItems(kind: RetentionKind): Promise<RetentionItem[]> {
  if (kind === "automation" || kind === "load") {
    const { reportRetention } = await import("~/composables/workbenchReports")
    return reportRetention(kind)
  }
  if (kind === "capture") {
    const { captureWorkbenchAPI } = await import("./workbench-capture")
    return (
      await captureWorkbenchAPI<Parameters<typeof captureItem>[0][]>(
        "archive_list",
        {}
      )
    ).map(captureItem)
  }
  if (kind === "ai")
    return (await import("./native-workbench-mcp")).proposalRetention()
  return (await import("./native-workbench-history")).nativeHistory({
    type: "retention_items",
    kind,
  })
}
async function localRemove(kind: RetentionKind, items: RetentionItem[]) {
  if (kind === "automation" || kind === "load") {
    const { reportRetention } = await import("~/composables/workbenchReports")
    return (await reportRetention(kind, items)).length
  }
  if (kind === "capture") {
    const current = (await localItems(kind)).find((r) =>
      sameRetentionItem(items[0], r)
    )
    if (!current) return 0
    const { captureWorkbenchAPI } = await import("./workbench-capture")
    await captureWorkbenchAPI("archive_delete", {
      session: current.id,
      expected: current.version,
    })
    return 1
  }
  if (kind === "ai") {
    const removed = await (
      await import("./native-workbench-mcp")
    ).proposalRetention(items)
    notifyWorkbenchChange("ai")
    return removed.length
  }
  const { nativeHistory } = await import("./native-workbench-history")
  const removed = await nativeHistory<number>({
    type: "retention_remove",
    kind,
    items,
  })
  if (kind === "mock") notifyWorkbenchChange("mock")
  else (await import("~/lib/sync/history/native")).nativeHistoryRevision.value++
  return removed
}
export async function categoryStats(
  kind: RetentionKind,
  state: RetentionSettings
) {
  if (
    !workbenchSchedulesAvailable() &&
    ["history", "mock", "automation", "load"].includes(kind)
  ) {
    const { nativeHistory } = await import("./native-workbench-history")
    return nativeHistory<RetentionStats>({ type: "retention_stats", kind })
  }
  const stats = server(kind, state)
    ? await remote<RetentionStats>({ action: "stats", kind })
    : { count: 0, bytes: 0 }
  if (local(kind, state)) {
    const more = retentionStats(await localItems(kind))
    stats.count += more.count
    stats.bytes += more.bytes
  }
  return stats
}

export async function prepareRetention(
  criteria: RetentionCriteria,
  state: RetentionSettings,
  automatic = false,
  trial = false
) {
  const { kind } = retentionCriteria.parse(criteria)
  const plan = planRetention(
    local(kind, state) ? await localItems(kind) : [],
    criteria,
    Date.now(),
    automatic || trial
  )
  const web =
    !automatic && server(kind, state)
      ? await remote<Preview>({ action: "preview", criteria, trial })
      : undefined
  let remaining = web?.count ?? 0
  const summary: Summary = {
    count: plan.count + remaining,
    bytes: plan.bytes + (web?.bytes ?? 0),
    skipped: plan.skipped + (web?.skipped ?? 0),
    remaining: plan.remaining + (web?.remaining ?? 0),
    samples: [...plan.samples, ...(web?.samples ?? [])],
  }
  return {
    kind,
    ...summary,
    async cancel() {
      if (remaining && web?.token)
        await remote({ action: "cancel", token: web.token }).catch(() => {})
      plan.picked.length = 0
      remaining = 0
    },
    previewToken: web?.count ? web.token : undefined,
    async step(waiting?: string[]) {
      if (trial) throw new Error("Preview only")
      if (web && remaining) {
        const result = await remote<Step>({ action: "step", token: web.token, waiting })
        remaining = result.remaining
        if (
          result.reportIds.length &&
          (kind === "automation" || kind === "load")
        ) {
          const { reportRetention } =
            await import("~/composables/workbenchReports")
          await reportRetention(kind, [], result.reportIds)
        }
        return { ...result, remaining: remaining + plan.picked.length }
      }
      if ((await retentionSettings()).revision !== state.revision)
        throw new Error("Reload settings")
      const batch = plan.picked.slice(-retentionBatches(kind))
      const removed = batch.length ? await localRemove(kind, batch) : 0
      plan.picked.splice(-batch.length)
      return { processed: batch.length, removed, remaining: plan.picked.length }
    },
  }
}
export type CleanupJob = Awaited<ReturnType<typeof prepareRetention>>

// The web server owns shared records. Browser reports and desktop data live with the client.
async function reconcileMirrors() {
  const { linkedReportKeys, reportRetention } =
    await import("~/composables/workbenchReports")
  const ids = await linkedReportKeys()
  for (let start = 0; start < ids.length; start += 500) {
    const removed = await remote<string[]>({
      action: "mirrors",
      ids: ids.slice(start, start + 500),
    })
    if (removed.length) await reportRetention("automation", [], removed)
  }
}

export function startRetention() {
  let busy = false,
    closed = false
  async function tick() {
    if (busy || closed) return
    busy = true
    try {
      const state = await retentionSettings()
      if (workbenchSchedulesAvailable())
        await reconcileMirrors().catch(() => {})
      for (const kind of retentionKinds) {
        const rule = state.rules[kind]
        if (closed || !rule?.enabled || !local(kind, state)) continue
        const key = policyKey + "-clock-" + kind
        const now = Date.now()
        try {
          if (!retentionDue(kind, rule, Number(localStorage.getItem(key)), now))
            continue
          const job = await prepareRetention({ kind, rule }, state, true)
          let remaining = job.count
          while (!closed && remaining) {
            remaining = (await job.step()).remaining
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          if (!closed) localStorage.setItem(key, String(now))
        } catch {
          console.warn("Automatic cleanup deferred", kind)
        }
      }
    } catch {
      /* wait for the local service to reconnect */
    } finally {
      busy = false
    }
  }
  const run = () =>
    navigator.locks
      ? navigator.locks.request(policyKey, { ifAvailable: true }, (lock) =>
          lock ? tick() : undefined
        )
      : tick()
  const timer = window.setInterval(
    run,
    workbenchSchedulesAvailable() ? 300000 : 60000
  )
  void run()
  return () => {
    closed = true
    window.clearInterval(timer)
  }
}
