import { workbenchFetch } from "./workbench-update"
import type { RelayResponse } from "@apirequest/kernel"
import { getDefaultGQLRequest, getDefaultRESTRequest, parseGQLRequest, parseRESTRequest } from "@apirequest/data"
import type { GQLHistoryEntry, RESTHistoryEntry } from "~/newstore/history"
import { platform } from "~/platform"
import {
  archiveNativeHistory,
  nativeHistoryAPI,
  nativeHistoryURL,
} from "./native-workbench-history"

export type HistoryResultKind = "json" | "text" | "image" | "video" | "file"
export type HistoryCleanupReport = { count: number; bytes: string }

export type HistoryResultPolicy = {
  autoCleanup: boolean
  retentionDays: number
  excludedRequestIds: string[]
  lastCleanupAt: string | null
  lastCleanup: HistoryCleanupReport | null
}

type HistoryResultMetadata = {
  requestId?: string
  statusCode?: number
  statusText?: string
  duration?: number
  headers: { key: string; value: string }[]
  contentType: string
}

export type HistoryResultDetail =
  | {
      state: "missing" | "cleaned"
      summary?: { statusCode?: number | null; duration?: number | null }
    }
  | {
      state: "saved"
      kind: HistoryResultKind
      size: string
      previewLimitKiB: number
      metadata: HistoryResultMetadata
      bodyCleared?: boolean
      canAttach: boolean
      attachments: {
        id: string
        name: string
        contentType: string
        size: string
      }[]
    }

export type HistoryResultSnapshot = {
  requestId?: string
  statusCode: number
  statusText: string
  duration: number
  headers: { key: string; value: string }[]
  body: ArrayBuffer | Uint8Array
}

// 正文只在当次同步任务中持有，不进入浏览器的历史列表缓存。
export const historyResultSnapshots = new WeakMap<
  object,
  HistoryResultSnapshot
>()

export function captureHistoryResult<T extends object>(
  entry: T,
  snapshot?: HistoryResultSnapshot
): T {
  if (
    snapshot &&
    (import.meta.env.VITE_WORKBENCH_NATIVE ||
      window.__APIREQUEST_NATIVE__ ||
      platform.auth.localSessionState?.value === "ready")
  ) {
    historyResultSnapshots.set(entry, snapshot)
  }
  return entry
}

export function captureGraphqlHistoryResult(
  entry: GQLHistoryEntry,
  requestId: string | undefined,
  text: string,
  response?: RelayResponse
): GQLHistoryEntry {
  if (!response && !text) return entry
  return captureHistoryResult(entry, {
    requestId,
    statusCode: response?.status ?? 0,
    statusText: response?.statusText ?? "",
    duration: entry.responseMeta.duration ?? 0,
    headers: response
      ? Object.entries(response.headers ?? {}).map(([key, value]) => ({ key, value: String(value) }))
      : [{ key: "Content-Type", value: "application/json" }],
    body: response?.body.body ?? new TextEncoder().encode(text),
  })
}

export function historyResultURL(path: string) {
  if (import.meta.env.VITE_WORKBENCH_NATIVE || window.__APIREQUEST_NATIVE__)
    return nativeHistoryURL(path)
  return `${import.meta.env.VITE_BACKEND_API_URL}/workbench-history-results/${path}`
}

export async function historyResultAPI<T>(path: string, options?: RequestInit) {
  if (import.meta.env.VITE_WORKBENCH_NATIVE || window.__APIREQUEST_NATIVE__)
    return nativeHistoryAPI<T>(path, options)
  const response = await workbenchFetch(historyResultURL(path), {
    credentials: "omit",
    ...options,
  })
  if (!response.ok)
    throw new Error(`History results request failed (${response.status})`)
  return (await response.json()) as T
}

export type HistoryEntry = RESTHistoryEntry | GQLHistoryEntry
export type HistoryPageCursor = { id: string; executedAt: number }
export type HistorySummary = {
  id: string
  reqType: "REST" | "GQL"
  executedOn: string
  isStarred: boolean
  endpoint: string
  method: string
  queryPreview: string
  statusCode: string | null
  duration: string | null
}

function summaryEntry(row: HistorySummary): HistoryEntry {
  const common = { id: row.id, star: row.isStarred, updatedOn: new Date(row.executedOn) }
  if (row.reqType === "GQL") {
    return {
      ...common,
      responseMeta: {
        statusCode: row.statusCode === null ? null : Number(row.statusCode),
        duration: row.duration === null ? null : Number(row.duration),
      },
      request: { ...getDefaultGQLRequest(), url: row.endpoint, query: row.queryPreview },
    }
  }
  return {
    ...common,
    responseMeta: {
      statusCode: row.statusCode === null ? null : Number(row.statusCode),
      duration: row.duration === null ? null : Number(row.duration),
    },
    request: { ...getDefaultRESTRequest(), endpoint: row.endpoint, method: row.method || "GET" },
  }
}

export async function queryWebHistory(query: {
  before?: HistoryPageCursor
  search: string
  starred: boolean
}, signal?: AbortSignal) {
  const params = new URLSearchParams({ search: query.search, starred: query.starred ? "1" : "0" })
  if (query.before) {
    params.set("beforeID", query.before.id)
    params.set("beforeTime", new Date(query.before.executedAt).toISOString())
  }
  const page = await historyResultAPI<{ entries: HistorySummary[]; next: HistoryPageCursor | null }>(
    `entries?${params}`, { signal }
  )
  return { entries: page.entries.map(summaryEntry), next: page.next }
}

export async function readWebHistoryEntry(id: string): Promise<HistoryEntry> {
  const row = await historyResultAPI<{
    id: string
    reqType: "REST" | "GQL"
    request: unknown
    responseMetadata: unknown
    executedOn: string
    isStarred: boolean
  }>(`entries/${encodeURIComponent(id)}`)
  const common = { id: row.id, star: row.isStarred, updatedOn: new Date(row.executedOn) }
  if (row.reqType === "GQL") {
    return {
      ...common,
      responseMeta: parseHistoryResponseMeta(row.responseMetadata),
      request: parseGQLRequest(row.request),
    }
  }
  return {
    ...common,
    responseMeta: parseHistoryResponseMeta(row.responseMetadata),
    request: parseRESTRequest(row.request),
  }
}

export function parseHistoryResponseMeta(value: unknown): RESTHistoryEntry["responseMeta"] {
  if (!value || typeof value !== "object") return { statusCode: null, duration: null }
  return {
    statusCode: "statusCode" in value && typeof value.statusCode === "number" ? value.statusCode : null,
    duration: "duration" in value && typeof value.duration === "number" ? value.duration : null,
  }
}

export const pendingHistoryResults = new Map<string, Promise<void>>()

export function uploadHistoryResult(
  historyId: string,
  snapshot: HistoryResultSnapshot
) {
  const pending = persistHistoryResult(historyId, snapshot).finally(() => {
    pendingHistoryResults.delete(historyId)
  })
  pendingHistoryResults.set(historyId, pending)
  return pending
}

async function persistHistoryResult(
  historyId: string,
  snapshot: HistoryResultSnapshot
) {
  try {
    if (import.meta.env.VITE_WORKBENCH_NATIVE || window.__APIREQUEST_NATIVE__) {
      await archiveNativeHistory(historyId, snapshot)
      return
    }
    const { body, ...metadata } = snapshot
    const contentType =
      metadata.headers.find(({ key }) => key.toLowerCase() === "content-type")
        ?.value ?? "application/octet-stream"
    await historyResultAPI(encodeURIComponent(historyId), {
      method: "PUT",
      body: new Blob(
        [
          JSON.stringify({ ...metadata, contentType }) + "\n",
          body instanceof ArrayBuffer ? body : new Uint8Array(body),
        ],
        {
          type: "application/octet-stream",
        }
      ),
    })
  } catch {
    // 保存结果和接口执行独立，写盘失败不重试原请求。
    console.warn("Could not save the history result")
  }
}

export function formatBytes(value: string) {
  const bytes = Number(value)
  for (const [scale, unit] of [
    [2 ** 30, "GiB"],
    [2 ** 20, "MiB"],
    [2 ** 10, "KiB"],
  ] as const) {
    if (bytes >= scale) return `${(bytes / scale).toFixed(1)} ${unit}`
  }
  return `${value} B`
}
