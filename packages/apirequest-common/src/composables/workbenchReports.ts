import { eligibleReport, sameRetentionItem, type RetentionItem } from "@apirequest/data"
import { ref } from "vue"
import { platform } from "~/platform"
import { invoke } from "@tauri-apps/api/core"
import { NATIVE_STORE_SCOPE } from "~/kernel/store"
import type { LoadTestReport } from "~/helpers/load-test/runner"
import { redactReportEnvironmentValues } from "~/helpers/test-runner/redact-report"

export type WorkbenchReportStep = {
  name: string
  requestName?: string
  folderPath?: string[]
  sourceRequest?: { id?: string; name: string; caseID?: string; caseName?: string }
  method?: string
  endpoint?: string
  iteration?: number
  passed: boolean
  elapsedMs?: number
  requestSnapshot?: import("@apirequest/data").RequestSnapshot
  statusCode?: number
  passedTests?: number
  failedTests?: number
  errors: string[]
  detailsRecorded?: boolean
  errorDetails?: { code: string; data: unknown }[]
  response?: {
    statusCode: number
    statusText: string
    headers: { key: string; value: string }[]
    body: string
    bodyEncoding?: "base64"
    bodyTruncated?: boolean
  }
  testResults?: import("~/helpers/types/HoppTestResult").HoppTestResult
  responseOmitted?: boolean
  assertions?: {
    descriptor: string
    passed: number
    failed: number
    expectResults: { status: string; message: string }[]
  }[]
}

export type WorkbenchReport = {
  id: string
  kind: "load" | "automation"
  name: string
  environmentID?: string | null
  environmentName?: string
  source?: {
    collectionID: string
    config: import("~/helpers/tab/document").TestRunnerConfig
    planID?: string
  }
  events?: { at: string; action: string; details?: unknown }[]
  recovery?: import("~/services/test-runner/test-runner.service").ManualRunRecovery
  canResume?: boolean
  uncertainRequest?: { name: string; iteration: number }
  runTabID?: string
  updatedAt?: string
  notification?: import("~/helpers/notification-channels").NotificationDelivery
  backendStored?: boolean
  errorDetails?: { code: string; data: unknown }[]
  trigger?: "schedule" | "manual"
  planID?: string
  createdAt: string
  summary: { completed: number; failed: number; elapsedMs: number }
  automation?: {
    totalRequests?: number
    status: string
    passedTests: number
    failedTests: number
    totalTests: number
  }
  steps?: WorkbenchReportStep[]
  status?: "running" | "completed" | "stopped" | "interrupted"
  load?: LoadTestReport
}
export type WorkbenchLoadReportPage = {
  items: WorkbenchReport[]
  nextCursor: string | null
}

const reports = ref<WorkbenchReport[]>([])
const storageError = ref("")
let ready: Promise<void> | undefined
let pendingWrite = Promise.resolve()
const reportScope = `${NATIVE_STORE_SCOPE}.reports`
const deletedIDs = new Set<string>()
let database: Promise<IDBDatabase> | undefined

function browserDB() {
  database ??= new Promise((resolve, reject) => {
    const open = indexedDB.open("apirequest-reports")
    open.onupgradeneeded = () =>
      open.result.createObjectStore("reports", { keyPath: "id" })
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => {
      database = undefined
      reject(open.error)
    }
  })
  return database
}
async function browserReports(action?: { put: WorkbenchReport } | { remove: string }): Promise<unknown[]> {
  const db = await browserDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction("reports", action ? "readwrite" : "readonly")
    const store = tx.objectStore("reports")
    if (action) {
      if ("put" in action) store.put(action.put)
      else store.delete(action.remove)
      tx.oncomplete = () => resolve([])
    } else {
      const request = store.getAll()
      tx.oncomplete = () => resolve(request.result)
    }
    tx.onerror = tx.onabort = () =>
      reject(tx.error ?? new Error("Report storage failed"))
  })
}
async function write(report: WorkbenchReport) {
  if (!platform.localDesktop) {
    await browserReports({ put: report })
    return
  }
  await invoke("workbench_store", {
    action: { type: "put", scope: reportScope, key: report.id, value: report },
  })
}
function validate(values: unknown): WorkbenchReport[] {
  return Array.isArray(values)
    ? values.filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          ["load", "automation"].includes(item.kind) &&
          typeof item.name === "string" &&
          typeof item.summary?.completed === "number"
      )
    : []
}
const inProgress = (report: WorkbenchReport) =>
  ["running", "pausing", "paused"].includes(report.automation?.status ?? "")
async function load() {
  let values: unknown[]
  if (platform.localDesktop) {
    values = []
    for (let skip = 0; ; skip += 100) {
      const page = await invoke<unknown[]>("workbench_store", {
        action: { type: "page", scope: reportScope, skip, take: 100 },
      })
      values.push(...page)
      if (page.length < 100) break
    }
  } else values = await browserReports()
  const byID = new Map(validate(values).map((report) => [report.id, report]))
  // A restarted process cannot resume an old in-memory execution. Keep all recorded results.
  for (const report of byID.values())
    if (inProgress(report)) {
      report.automation = { ...report.automation!, status: "interrupted" }
      report.canResume = !!report.recovery
      report.uncertainRequest = report.recovery?.inFlight
      await write(report)
    }
  reports.value = [...byID.values()].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  )
}
export function useWorkbenchReports() {
  ready ??= load().catch((error) => {
    storageError.value = String(error instanceof Error ? error.message : error)
    ready = undefined
    throw error
  })
  // Consumers can show the shared error without an unhandled rejection on mount.
  void ready.catch(() => {})
  const currentReady = ready
  const add = async (report: WorkbenchReport) => {
    const snapshot: WorkbenchReport = JSON.parse(JSON.stringify(report))
    try {
      await currentReady
    } catch (error) {
      // Keep this execution exportable even when existing history cannot be read.
      reports.value = [
        snapshot,
        ...reports.value.filter((item) => item.id !== report.id),
      ]
      throw error
    }
    if (deletedIDs.has(report.id)) return
    reports.value = [
      snapshot,
      ...reports.value.filter((item) => item.id !== report.id),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const operation = pendingWrite
      .catch(() => {})
      .then(async () => {
        if (!deletedIDs.has(report.id)) await write(snapshot)
      })
    pendingWrite = operation
    try {
      await operation
      storageError.value = ""
    } catch (error) {
      storageError.value = String(
        error instanceof Error ? error.message : error
      )
      throw error
    }
  }
  const remove = async (id: string) => {
    await currentReady
    const operation = pendingWrite
      .catch(() => {})
      .then(async () => {
        const report = reports.value.find((item) => item.id === id)
        if (
          report &&
          ["running", "pausing"].includes(report.automation?.status ?? "")
        )
          throw new Error("Cannot delete an active report")
        if (platform.localDesktop) {
          await invoke("workbench_store", {
            action: { type: "remove", scope: reportScope, key: id },
          })
        } else await browserReports({ remove: id })
        deletedIDs.add(id)
        reports.value = reports.value.filter((item) => item.id !== id)
      })
    pendingWrite = operation
    await operation
  }
  return { reports, ready: currentReady, add, remove, storageError }
}

function reportItem(r: WorkbenchReport): RetentionItem {
  return {
    id: r.id,
    time: Date.parse(r.updatedAt ?? r.createdAt),
    bytes: new TextEncoder().encode(JSON.stringify(r)).length,
    status: r.automation?.status ?? r.status ?? r.load?.state,
    group:
      r.kind === "automation"
        ? (r.planID ?? r.source?.planID ?? "")
        : undefined,
    name: r.name,
    type: r.trigger ?? "manual",
    version: JSON.stringify([r.summary, r.notification, r.updatedAt]),
    protected:
      !eligibleReport(r) ||
      (r.notification?.status === "pending" && !r.backendStored),
  }
}

export async function linkedReportKeys() {
  const db = await browserDB()
  return new Promise<string[]>((resolve, reject) => {
    const query = db.transaction("reports").objectStore("reports").getAllKeys()
    query.onsuccess = () =>
      resolve(query.result.filter((k): k is string => typeof k === "string"))
    query.onerror = () => reject(query.error)
  })
}

// A maintenance read must not run the normal startup recovery in another tab.
export async function reportRetention(
  kind: "load" | "automation",
  batch?: RetentionItem[],
  mirrors?: string[]
) {
  if (ready) await ready
  await pendingWrite.catch(() => {})
  const items: RetentionItem[] = []
  const selected = new Map(batch?.map((item) => [item.id, item]))
  const collect = (r: WorkbenchReport) => {
    if (r.kind !== kind) return false
    const item = reportItem(r)
    if (r.backendStored && !platform.localDesktop) {
      if (!mirrors?.includes(r.id) || item.protected) return false
    } else if (batch) {
      const old = selected.get(r.id)
      if (!old || !sameRetentionItem(old, item)) return false
    }
    items.push(item)
    return true
  }
  if (platform.localDesktop) {
    const store = useWorkbenchReports()
    await store.ready
    for (const report of store.reports.value) {
      if (collect(report) && batch) await store.remove(report.id)
    }
  } else {
    const db = await browserDB()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("reports", batch ? "readwrite" : "readonly")
      const store = tx.objectStore("reports")
      tx.oncomplete = () => resolve()
      tx.onerror = tx.onabort = () =>
        reject(tx.error ?? new Error("Report storage failed"))
      if (batch) {
        for (const id of new Set([...selected.keys(), ...(mirrors ?? [])])) {
          const query = store.get(id)
          query.onsuccess = () => {
            if (query.result && collect(query.result)) store.delete(id)
          }
        }
      } else {
        const query = store.openCursor()
        query.onsuccess = () => {
          const cursor = query.result
          if (cursor) {
            collect(cursor.value)
            cursor.continue()
          }
        }
      }
    })
    if (batch) {
      const ids = new Set(items.map((r) => r.id))
      for (const id of ids) deletedIDs.add(id)
      reports.value = reports.value.filter((r) => !ids.has(r.id))
    }
  }
  return items
}

export function downloadWorkbenchReport(
  report: WorkbenchReport | LoadTestReport
) {
  const safeReport =
    "kind" in report && report.kind === "automation"
      ? redactReportEnvironmentValues(report)
      : report
  const url = URL.createObjectURL(
    new Blob(
      [JSON.stringify({ ...safeReport, recovery: undefined }, null, 2)],
      {
        type: "application/json",
      }
    )
  )
  const link = document.createElement("a")
  link.href = url
  link.download = `report-${report.id}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
