import { isEqual } from "lodash-es"
import {
  mcpCaptureRecord,
  mcpDesktopResources,
  mcpFields,
  mcpMetadata,
  mcpRecord,
  mcpReportSummary,
  parseMcpResourceChange,
  prepareMcpCases,
  type McpResource,
  type McpResourceChange,
  type RequestCase,
} from "@apirequest/data"
import { useWorkbenchReports } from "~/composables/workbenchReports"
import { useWorkbenchRequestCases } from "~/composables/workbenchRequestCases"
import { bulkApplySettings, settingsStore } from "~/newstore/settings"
import { notifyWorkbenchChange } from "~/services/workbench-realtime.service"
import { mockRuleAPI } from "./mockServer/rules"
import { configurations } from "./native-workbench-config"
import { nativeHistory } from "./native-workbench-history"
import { captureWorkbenchAPI } from "./workbench-capture"

type Row = Record<string, unknown>
type Config = Row & { id: string }
type Page = { items: Row[]; nextOffset: number | null }
const mockFields = ["id", "name", "isActive", "kind", "revision", "rules"]
const captureSettings = [
  "revision",
  "mode",
  "systemProxy",
  "service",
  "recording",
  "state",
]
const sessionFields = [
  "id",
  "name",
  "date",
  "count",
  "bytes",
  "dropped",
  "active",
]
const logFields = [
  "id",
  "requestMethod",
  "responseStatus",
  "responseTime",
  "executedAt",
]
const historySettings = [
  "enabled",
  "autoCleanup",
  "retentionDays",
  "excludedRequestIds",
]
const workspaceSettings = [
  "SIDEBAR_ON_LEFT",
  "COLUMN_LAYOUT",
  "EXPAND_NAVIGATION",
  "TELEMETRY_ENABLED",
  "RECORD_HISTORY",
]

function assertAvailable(kind: McpResource) {
  if (!mcpDesktopResources.includes(kind))
    throw new Error("Resource not available on this platform")
}

function pathID(id?: string) {
  if (!id || !/^[\w-]{1,256}$/.test(id)) throw new Error("Invalid resource ID")
  return id
}

const capture = <T>(action: string, input?: object) =>
  captureWorkbenchAPI<T>(`/${action}`, input)
const sessions = () => capture<Config[]>("archive_list")
const captureSession = async (scope?: string) =>
  scope ?? (await capture<{ archiveID?: string }>("status")).archiveID
const mockServers = () => mockRuleAPI<Config[]>()

async function reports() {
  const local = useWorkbenchReports()
  await local.ready
  return local.reports.value
}

async function readCases(id: string) {
  const request = (await configurations("request")).find(
    (item) => item.id === id && "endpoint" in item.data
  )
  if (!request) throw new Error("REST request not found")
  const key =
    typeof request.data._ref_id === "string" ? request.data._ref_id : id
  const cases = await useWorkbenchRequestCases().loadRequest(key)
  return { id, requestID: key, cases }
}

export async function getNativeMcpResource(
  kind: McpResource,
  id: string,
  scope?: string
): Promise<Config> {
  assertAvailable(kind)
  switch (kind) {
    case "mock": {
      const server = (await mockServers()).find((entry) => entry.id === id)
      if (server)
        return {
          ...mcpFields(
            { ...server, ...(await mockRuleAPI<Row>(pathID(id))) },
            mockFields
          ),
          id,
        }
      break
    }
    case "mock_log":
      return {
        ...mcpMetadata(
          await mockRuleAPI(`${pathID(scope)}/logs/${pathID(id)}`),
          logFields
        ),
        id,
      }
    case "request_cases":
      return readCases(id)
    case "capture_session": {
      const session = (await sessions()).find((entry) => entry.id === id)
      if (session) return { ...mcpMetadata(session, sessionFields), id }
      break
    }
    case "capture_record": {
      const session = await captureSession(scope)
      if (session)
        return {
          ...mcpCaptureRecord(
            await capture("archive_entry", { session, id }),
            session
          ),
          id,
        }
      break
    }
    case "history": {
      const { items } = await nativeHistory<Page>({
        type: "mcp_summary",
        id,
        limit: 1,
        offset: 0,
      })
      if (items[0]) return { ...items[0], id }
      break
    }
    case "automation_report":
    case "load_report": {
      const report = (await reports()).find(
        (entry) =>
          entry.id === id &&
          entry.kind === (kind === "load_report" ? "load" : "automation")
      )
      if (report) return { ...mcpReportSummary(report, true), id }
      break
    }
    default: {
      if (id !== "workspace") break
      switch (kind) {
        case "capture_settings":
          return { ...mcpFields(await capture("status"), captureSettings), id }
        case "capture_rules":
          return {
            ...mcpFields(await capture("session_status"), [
              "revision",
              "rules",
            ]),
            id,
          }
        case "history_settings":
          return {
            ...mcpFields(
              await nativeHistory({ type: "policy" }),
              historySettings
            ),
            id,
          }
        case "workspace_settings":
          return { ...mcpFields(settingsStore.value, workspaceSettings), id }
        case "data_catalog": {
          const [collections, requests, environments, automation, mock] =
            await Promise.all([
              configurations("collection"),
              configurations("request"),
              configurations("environment"),
              configurations("automation"),
              mockServers(),
            ])
          return {
            id,
            collections: collections.length,
            requests: requests.length,
            environments: environments.length,
            automation: automation.length,
            mock: mock.length,
          }
        }
      }
    }
  }
  throw new Error("MCP resource not found")
}

export async function listNativeMcpResources(
  kind: McpResource,
  limit: number,
  offset: number,
  scope?: string
): Promise<Page> {
  assertAvailable(kind)
  let rows: Row[]
  switch (kind) {
    case "history":
      return nativeHistory({ type: "mcp_summary", limit, offset })
    case "mock":
      rows = (await mockServers()).map((row) =>
        mcpFields(row, ["id", "name", "kind", "isActive"])
      )
      break
    case "mock_log": {
      const results = await mockRuleAPI<Row[]>(
        `${pathID(scope)}/logs?skip=${offset}`
      )
      return {
        items: results.slice(0, limit).map((row) => mcpMetadata(row, logFields)),
        nextOffset: results.length >= limit ? offset + limit : null,
      }
    }
    case "request_cases":
      rows = scope
        ? [await readCases(scope)]
        : (await configurations("request"))
            .filter(({ data }) => "endpoint" in data)
            .map(({ id, data }) => ({ id, name: data.name }))
      break
    case "capture_session":
      rows = (await sessions()).map((row) => mcpMetadata(row, sessionFields))
      break
    case "capture_record": {
      const session = await captureSession(scope)
      if (!session) return { items: [], nextOffset: null }
      const result = await capture<{ entries: Row[]; total: number }>(
        "archive_page",
        {
          session,
          offset,
          limit,
          sort: { field: "sequence", descending: true },
        }
      )
      return {
        items: result.entries.map((row) => mcpCaptureRecord(row, session)),
        nextOffset: limit + offset < result.total ? limit + offset : null,
      }
    }
    case "automation_report":
    case "load_report":
      rows = (await reports())
        .filter(
          (row) => row.kind === (kind === "load_report" ? "load" : "automation")
        )
        .map((row) => mcpReportSummary(row))
      break
    default:
      rows = [await getNativeMcpResource(kind, "workspace")]
  }
  return {
    items: rows.slice(offset, offset + limit),
    nextOffset: offset + limit < rows.length ? offset + limit : null,
  }
}

export function prepareNativeMcpResource(
  change: McpResourceChange & { id: string },
  before?: Config
): Config | undefined {
  assertAvailable(change.entity)
  const patch = parseMcpResourceChange(change)
  if (!patch) return undefined
  if (
    change.entity === "mock" &&
    change.operation === "update" &&
    patch.rules !== undefined &&
    Object.keys(patch).length > 1
  )
    throw new Error("Submit Mock rule and service setting changes separately")
  if (
    change.entity === "capture_rules" &&
    Array.isArray(before?.rules) &&
    before.rules.some(
      (rule) =>
        !["pause_request", "pause_response"].includes(
          String(mcpRecord(rule).action)
        )
    )
  )
    throw new Error(
      "This rule set contains traffic-changing rules managed in the capture UI"
    )
  if (change.entity === "request_cases")
    return {
      ...before,
      id: change.id,
      cases: prepareMcpCases(before?.cases, patch),
    }
  return { ...before, ...patch, id: change.id }
}

export async function applyNativeMcpResource(
  change: McpResourceChange & { id: string },
  before?: Config,
  after?: Config
) {
  const { entity, id, operation } = change
  const data = after ?? { id }
  switch (entity) {
    case "mock":
      if (operation === "create")
        return mockRuleAPI<{ id: string }>("", change.data)
      if (operation === "delete") await mockRuleAPI(`${pathID(id)}/delete`, {})
      else if (change.data?.rules !== undefined)
        await mockRuleAPI(pathID(id), mcpFields(data, ["rules", "revision"]))
      else
        await mockRuleAPI(`${pathID(id)}/settings`, {
          ...mcpFields(data, ["name", "isActive", "revision"]),
          expectedName: before?.name,
          expectedActive: before?.isActive,
        })
      break
    case "request_cases":
      await useWorkbenchRequestCases().update(
        String(data.requestID ?? id),
        (current) => {
          if (!isEqual(current, before?.cases))
            throw new Error("Cases changed after preview")
          return data.cases as RequestCase[]
        }
      )
      notifyWorkbenchChange("request-cases")
      break
    case "capture_session":
      await capture("archive_rename", { session: id, name: data.name })
      break
    case "history":
      await nativeHistory({ type: "star", id, starred: data.starred })
      const { nativeHistoryRevision } =
        await import("~/lib/sync/history/native")
      nativeHistoryRevision.value++
      break
    case "capture_settings":
      await capture(
        "capture_settings",
        mcpFields(data, ["revision", "mode", "systemProxy", "service"])
      )
      break
    case "capture_rules":
      await capture("configure", mcpFields(data, ["revision", "rules"]))
      break
    case "history_settings":
      await nativeHistory({ type: "set_policy", policy: change.data })
      break
    case "workspace_settings":
      bulkApplySettings(change.data ?? {})
      break
    default:
      throw new Error("This resource is read-only")
  }
  return { id }
}
