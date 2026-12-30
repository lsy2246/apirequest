import { workbenchLimit } from "./service-capacity"
import { readCaptureBody } from "./capture-body"
import { z } from "zod"
import { AssertionSchema, CaseSchema, CaseStreamSchema } from "./request-case"

const name = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))
const id = z.string().min(1).max(256)
const flag = z.boolean().optional()
// 下次运行时间必须能表示为有效日期。
export function validScheduleInterval(minutes: number) {
  return Number.isSafeInteger(minutes) && minutes > 0 &&
    Number.isFinite(new Date(Date.now() + minutes * 60_000).getTime())
}

const scheduleRule = z
  .discriminatedUnion("type", [
    z
      .object({
        type: z.literal("interval"),
        minutes: z.number().int().positive().refine(validScheduleInterval),
      })
      .strict(),
    z
      .object({
        type: z.literal("daily"),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        timezone: z.string().min(1).max(100),
      })
      .strict(),
    z
      .object({
        type: z.literal("weekly"),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        timezone: z.string().min(1).max(100),
        weekday: z.number().int().min(0).max(6),
      })
      .strict(),
  ])
  .nullable()

// The external MCP contract is deliberately narrower than the browser/IPC APIs.
export const mcpResourceSchemas = {
  mock: z
    .object({
      name: name.optional(),
      kind: z.enum(["single", "collection"]).optional(),
      isActive: flag,
      rules: z.array(z.unknown()).optional(),
    })
    .strict(),
  capture_settings: z
    .object({
      mode: z.enum(["system", "local"]).optional(),
      systemProxy: flag,
      service: z.string().max(120).optional(),
    })
    .strict(),
  capture_rules: z
    .object({
      rules: z
        .array(
          z
            .object({
              name: z.string().optional(),
              enabled: flag,
              match: z.string().min(1).max(1024),
              method: z
                .string()
                .regex(/^([A-Za-z-]{1,16})?$/)
                .optional(),
              action: z.enum(["pause_request", "pause_response"]),
            })
            .strict()
        ),
    })
    .strict(),
  request_cases: z
    .object({
      cases: CaseSchema.array().optional(),
      changes: z
        .array(
          z.discriminatedUnion("operation", [
            z
              .object({
                operation: z.literal("upsert"),
                id,
                data: z
                  .object({
                    name: name.optional(),
                    environmentID: id.nullable().optional(),
                    timeoutMs: z.number().int().positive().optional(),
                    stream: CaseStreamSchema.optional(),
                    assertions: AssertionSchema.array().min(1).optional(),
                  })
                  .strict(),
              })
              .strict(),
            z.object({ operation: z.literal("delete"), id }).strict(),
          ])
        )
        .min(1)
        .optional(),
    })
    .strict()
    .refine(
      (value) => Boolean(value.cases) !== Boolean(value.changes),
      "Supply cases or changes"
    ),
  automation_schedule: z.object({ draftRule: scheduleRule }).strict(),
  history_settings: z
    .object({
      enabled: flag,
      autoCleanup: flag,
      retentionDays: z.number().int().min(1).refine((n) => n <= workbenchLimit("historyRetentionDays")).optional(),
      excludedRequestIds: id.array().optional(),
    })
    .strict(),
  notification_channel: z
    .object({ name: name.optional(), enabled: flag })
    .strict(),
  history: z.object({ starred: z.boolean() }).strict(),
  capture_session: z.object({ name }).strict(),
  site_settings: z
    .object({
      siteURL: z.union([
        z.literal(""),
        z
          .string()
          .url()
          .max(2048)
          .regex(/^https?:\/\//i),
      ]),
    })
    .strict(),
  service_capacity: z
    .object({
      values: z.record(
        z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
      ),
    })
    .strict(),
  workspace_settings: z
    .object({
      SIDEBAR_ON_LEFT: flag,
      COLUMN_LAYOUT: flag,
      EXPAND_NAVIGATION: flag,
      TELEMETRY_ENABLED: flag,
      RECORD_HISTORY: flag,
    })
    .strict(),
}

const writable = [
  "mock",
  "capture_settings",
  "capture_rules",
  "request_cases",
  "automation_schedule",
  "history_settings",
  "notification_channel",
  "site_settings",
  "workspace_settings",
  "service_capacity",
  "history",
  "capture_session",
] as const
const readOnly = [
  "capture_record",
  "mock_log",
  "automation_report",
  "load_report",
  "data_catalog",
] as const
export const mcpResourceNames = [...writable, ...readOnly] as const
export type McpResource = (typeof mcpResourceNames)[number]
export type McpResourceOperation = "create" | "update" | "delete"
export type McpResourceChange = {
  entity: McpResource
  operation: McpResourceOperation
  id?: string
  data?: Record<string, unknown>
}
const createDelete = new Set<McpResource>(["mock"])
export const mcpResourceOperations = Object.fromEntries(
  mcpResourceNames.map((kind) => [
    kind,
    createDelete.has(kind)
      ? ["create", "update", "delete"]
      : Object.hasOwn(mcpResourceSchemas, kind)
        ? ["update"]
        : [],
  ])
) as Record<McpResource, McpResourceOperation[]>
export const isMcpResource = (value: unknown): value is McpResource =>
  mcpResourceNames.includes(value as McpResource)

export function parseMcpResourceChange(
  change: McpResourceChange
): Record<string, unknown> | undefined {
  if (!mcpResourceOperations[change.entity].includes(change.operation))
    throw new Error("This resource does not support that MCP operation")
  if (change.operation === "delete") return undefined
  const schema =
    mcpResourceSchemas[change.entity as keyof typeof mcpResourceSchemas]
  const data = schema.parse(change.data)
  if (!Object.keys(data).length) throw new Error("No settings were supplied")
  if (change.entity === "mock") validateMcpMockChange(change.operation, data)
  if (change.entity === "request_cases" && "cases" in data && data.cases) {
    if (new Set(data.cases.map((entry) => entry.id)).size !== data.cases.length)
      throw new Error("Duplicate case ID")
  }
  return data
}

const safeMockActions = new Set(["http", "sse", "disconnect", "file"])
const mockRuleInput = z
  .object({
    steps: z.array(
      z
        .object({
          action: z.string().optional(),
          template: z.literal(false).optional(),
        })
        .passthrough()
    ),
  })
  .passthrough()

function validateMcpMockChange(
  operation: McpResourceOperation,
  data: Record<string, unknown>
) {
  if (operation === "create" && (!data.name || data.isActive !== undefined))
    throw new Error(
      "Creating a Mock requires a name. Status is changed separately."
    )
  if (operation === "update" && data.kind !== undefined)
    throw new Error("Mock type can only be specified on creation")
  if (!Array.isArray(data.rules)) return
  for (const rule of mockRuleInput.array().parse(data.rules)) {
    if (
      rule.steps.some(
        (step) =>
          !safeMockActions.has(step.action ?? "http") ||
          ["forward", "script", "callback", "websocket"].some((key) =>
            Object.hasOwn(step, key)
          )
      )
    )
      throw new Error("Only static Mock responses can be changed through MCP")
  }
}

export const mcpRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
export function mcpFields(row: unknown, keys: readonly string[]) {
  return Object.fromEntries(
    Object.entries(mcpRecord(row)).filter(([key]) => keys.includes(key))
  )
}

export function mcpReport(value: unknown) {
  const row = mcpRecord(value)
  return Array.isArray(row.steps)
    ? { ...row, totalSteps: row.steps.length }
    : row
}

// Archive entries reference separately paged bodies and WebSocket frames.
export async function mcpCaptureRecord(
  session: string,
  id: string,
  read: <T>(
    action: "archive_entry" | "archive_body" | "archive_frames",
    input: Record<string, unknown>
  ) => Promise<T>
) {
  const entry = await read<Record<string, unknown>>("archive_entry", {
    session,
    id,
    live: true,
  })
  const result: Record<string, unknown> = { ...entry, session, id }
  await Promise.all(
    (["requestBody", "responseBody"] as const).map(async (side) => {
      const body = mcpRecord(entry[side])
      if (!body.size) return
      const headers =
        entry[side === "requestBody" ? "requestHeaders" : "responseHeaders"]
      result[side] = {
        ...body,
        ...(await readCaptureBody(
          (offset) => read("archive_body", { session, id, side, offset }),
          Array.isArray(headers) ? headers : undefined
        )),
      }
    })
  )
  if (
    Number(entry.frameCount) >
    (Array.isArray(entry.frames) ? entry.frames.length : 0)
  ) {
    const frames: unknown[] = []
    let offset = 0
    while (true) {
      const page = await read<{ entries: unknown[]; next: number | null }>(
        "archive_frames",
        { session, id, offset }
      )
      frames.push(...page.entries)
      if (page.next === null) break
      if (!Number.isSafeInteger(page.next) || page.next <= offset)
        throw new Error("Invalid capture frame offset")
      offset = page.next
    }
    result.frames = frames
  }
  return result
}

export const mcpWebResources: readonly McpResource[] = mcpResourceNames.filter(
  (kind) => kind !== "workspace_settings"
)
export const mcpDesktopResources: readonly McpResource[] =
  mcpResourceNames.filter(
    (kind) =>
      ![
        "automation_schedule",
        "site_settings",
        "service_capacity",
      ].includes(kind)
  )

// Field descriptions are for reads. Write schemas remain deliberately narrower.
const readGuide: Record<McpResource, string> = {
  mock: "Service settings, options, states, hits, complete rules, conditions and response steps.",
  mock_log:
    "Full request, response and match details. Supply the mock ID as scope.",
  request_cases:
    "Request ID, cases, variables, overrides, scripts, assertions and optional stream. SSE stops at {type: sse, event, occurrence}. WebSocket uses {type: websocket, protocols, steps: [{action: send, text}, {action: receive}]}, status 101 and a JSON array of received messages.",
  capture_settings:
    "Capture service status, connection settings, archive and capabilities.",
  capture_rules:
    "Session configuration and full rules including match and value.",
  capture_session:
    "Stored capture session metadata. Read entries with capture_record.",
  capture_record:
    "Entry with headers, bodies (text and base64), timings and frames.",
  automation_report:
    "Stored run details, all recorded steps, responses, tests, errors and delivery status.",
  load_report:
    "Summary and load metrics including config, statuses and series.",
  history:
    "Saved request, response metadata, retained body and attachments (base64).",
  history_settings: "Retention, exclusions and last cleanup details.",
  automation_schedule:
    "Plan, active and draft rules, variable overrides and next run.",
  notification_channel:
    "Channel configuration including delivery URL and signing secret.",
  workspace_settings: "All saved workspace preferences.",
  site_settings: "Configured and default site URLs.",
  service_capacity: "Capacity values, defaults and revision.",
  data_catalog: "Workspace counts by resource group.",
}

export function mcpResourceGuide(kinds: readonly McpResource[]) {
  return Object.fromEntries(
    kinds.map((kind) => [
      kind,
      {
        operations: ["list", "get", ...mcpResourceOperations[kind]],
        returns: readGuide[kind],
        fields:
          kind === "request_cases"
            ? ["cases", "changes"]
            : Object.keys(
                (
                  mcpResourceSchemas[
                    kind as keyof typeof mcpResourceSchemas
                  ] as z.AnyZodObject | undefined
                )?.shape ?? {}
              ),
        ...(
          {
            mock: {
              notes:
                "Edit static rule sets or service name/status in separate proposals. Use mock.configure with execute and write access for dynamic rules.",
            },
            request_cases: {
              notes:
                "Use the REST request ID. Prefer changes [{operation: upsert, id, data: {name, assertions}}] to preserve other cases; cases explicitly replaces the list.",
            },
            automation_schedule: {
              notes:
                "Update draftRule only. Use automation_schedule.save to activate or disable a schedule.",
            },
            capture_rules: {
              notes:
                "MCP accepts pause_request and pause_response rules. Use capture.configure for all rule types.",
            },
            notification_channel: {
              notes:
                "Edit channel name and enabled status. Use notification_channel.save for URLs and signing secrets.",
            },
          } as Partial<Record<McpResource, { notes: string }>>
        )[kind],
        ...(["capture_record", "mock_log"].includes(kind) && {
          scope:
            kind === "capture_record"
              ? "capture_session ID (defaults to the current session)"
              : "mock ID",
        }),
      },
    ])
  )
}

export type McpPermission = { resource: string; access: "read" | "write" | "execute" | "full" }
export type McpTokenSummary = {
  id: string
  name: string
  permissions: McpPermission[]
  copyable?: boolean
}

const permissionList = (available: readonly string[]) =>
  z.array(z.object({
    resource: z.string(),
    access: z.enum(["read", "write", "execute", "full"]),
  }).strict()).min(1).max(available.length)

function validatePermissions(permissions: McpPermission[], available: readonly string[]) {
  const selected = new Set<string>()
  for (const { resource, access } of permissions) {
    if (
      !available.includes(resource) ||
      selected.has(resource) ||
      (access !== "read" &&
        isMcpResource(resource) &&
        !mcpResourceOperations[resource].length)
    )
      throw new Error("Invalid resource permission")
    selected.add(resource)
  }
}

export function parseMcpToken(input: unknown, available: readonly string[]) {
  const token = z.object({ name, permissions: permissionList(available) }).strict().parse(input)
  validatePermissions(token.permissions, available)
  return token
}

export function parseMcpPermissions(input: unknown, available: readonly string[]) {
  const { permissions } = z.object({ permissions: permissionList(available) }).strict().parse(input)
  validatePermissions(permissions, available)
  return permissions
}

export function mcpHasPermission(
  permissions: readonly McpPermission[],
  resource: unknown,
  access: "read" | "write" | "execute"
) {
  return permissions.some(
    (grant) =>
      grant.resource === resource &&
      (access === "read" || grant.access === access || grant.access === "full")
  )
}

export function mcpScopedGuide(
  guide: Record<string, unknown>,
  permissions: readonly McpPermission[]
) {
  const pick = (value: unknown) =>
    Object.fromEntries(
      Object.entries(mcpRecord(value)).filter(([resource]) =>
        mcpHasPermission(permissions, resource, "read")
      )
    )
  return {
    ...guide,
    entities: permissions.map(({ resource }) => resource),
    permissions,
    resources: Object.fromEntries(
      Object.entries(pick(guide.resources)).map(([resource, value]) => [
        resource,
        mcpHasPermission(permissions, resource, "write")
          ? value
          : {
              ...mcpFields(value, ["scope", "returns"]),
              operations: ["list", "get"],
            },
      ])
    ),
    ...("fields" in guide && { fields: pick(guide.fields) }),
    ...("schemas" in guide && { schemas: pick(guide.schemas) }),
    ...("fieldGuide" in guide && {
      fieldGuide: {
        ...pick(guide.fieldGuide),
        ...(mcpHasPermission(permissions, "request", "read")
          ? mcpFields(guide.fieldGuide, ["body", "auth", "keyValueRows"])
          : {}),
      },
    }),
    examples: Array.isArray(guide.examples)
      ? guide.examples.filter((item) =>
          mcpHasPermission(permissions, mcpRecord(item).entity, "write")
        ).map(item => ({ items: [item] }))
      : Object.fromEntries(
          Object.entries(pick(guide.examples))
            .filter(([resource]) => mcpHasPermission(permissions, resource, "write"))
            .map(([entity, data]) => [entity, { items: [{ entity, operation: "create", data }] }])
        ),
  }
}

export function prepareMcpCases(before: unknown, patch: unknown) {
  const input = mcpResourceSchemas.request_cases.parse(patch)
  if (input.cases) return input.cases
  const existing = CaseSchema.array().parse(before ?? [])
  const cases = new Map(existing.map((entry) => [entry.id, entry]))
  for (const change of input.changes ?? []) {
    if (change.operation === "delete") {
      if (!cases.delete(change.id)) throw new Error("Case not found")
    } else {
      const saved = cases.get(change.id)
      if (!saved && !change.data.name)
        throw new Error("New cases require a name")
      cases.set(
        change.id,
        CaseSchema.parse({
          variables: {},
          ...saved,
          ...change.data,
          id: change.id,
        })
      )
    }
  }
  return [...cases.values()]
}
