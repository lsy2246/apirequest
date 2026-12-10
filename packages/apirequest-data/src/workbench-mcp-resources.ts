import { z } from "zod"
import { AssertionSchema, CaseSchema } from "./request-case"

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))
const id = z.string().min(1).max(256)
const flag = z.boolean().optional()
const scheduleRule = z
  .discriminatedUnion("type", [
    z
      .object({
        type: z.literal("interval"),
        minutes: z.number().int().positive().max(10080),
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
      rules: z.array(z.unknown()).max(200).optional(),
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
              name: z.string().max(120).optional(),
              enabled: flag,
              match: z.string().min(1).max(1024),
              method: z
                .string()
                .regex(/^([A-Za-z-]{1,16})?$/)
                .optional(),
              action: z.enum(["pause_request", "pause_response"]),
            })
            .strict()
        )
        .max(24),
    })
    .strict(),
  request_cases: z
    .object({
      cases: CaseSchema.array().max(200).optional(),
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
                    assertions: AssertionSchema.array().min(1).optional(),
                  })
                  .strict(),
              })
              .strict(),
            z.object({ operation: z.literal("delete"), id }).strict(),
          ])
        )
        .min(1)
        .max(200)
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
      retentionDays: z.number().int().min(1).max(3650).optional(),
      excludedRequestIds: id.array().max(500).optional(),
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

export function mcpMetadata(value: unknown, keys: readonly string[]) {
  const fields = Object.entries(mcpFields(value, keys)).map(([key, entry]) => [
    key,
    entry instanceof Date ? entry.toJSON() : entry,
  ] as const)
  return Object.fromEntries(
    fields.filter(
      ([, entry]) =>
        entry === null ||
        typeof entry === "string" ||
        typeof entry === "boolean" ||
        (typeof entry === "number" && Number.isFinite(entry))
    )
  )
}

const reportStats = [
  "completed",
  "failed",
  "elapsedMs",
  "passedTests",
  "failedTests",
  "totalTests",
  "totalRequests",
  "status",
]
export function mcpReportSummary(value: unknown, detail = false) {
  const row = mcpRecord(value)
  return {
    ...mcpMetadata(row, [
      "id",
      "kind",
      "name",
      "planID",
      "trigger",
      "createdAt",
      "updatedAt",
      "status",
      "backendStored",
    ]),
    summary: mcpMetadata(row.summary, reportStats),
    ...(row.automation
      ? { automation: mcpMetadata(row.automation, reportStats) }
      : {}),
    ...(detail && row.load
      ? {
          load: mcpMetadata(row.load, [
            "state",
            "attempted",
            "completed",
            "succeeded",
            "failed",
            "cancelled",
            "elapsedMs",
            "requestsPerSecond",
            "averageMs",
            "minMs",
            "maxMs",
            "p50Ms",
            "p95Ms",
            "p99Ms",
            "bytes",
          ]),
        }
      : {}),
    ...(detail && Array.isArray(row.steps)
      ? {
          steps: row.steps
            .slice(0, 50)
            .map((step) =>
              mcpMetadata(step, [
                "passed",
                "statusCode",
                "elapsedMs",
                "iteration",
                "passedTests",
                "failedTests",
              ])
            ),
          totalSteps: row.steps.length,
        }
      : {}),
  }
}

export function mcpHistorySummary(value: unknown) {
  return mcpMetadata(value, [
    "id",
    "reqType",
    "protocol",
    "method",
    "statusCode",
    "duration",
    "isStarred",
    "starred",
    "executedOn",
    "executedAt",
  ])
}

export function mcpCaptureRecord(value: unknown, session: string) {
  return {
    ...mcpMetadata(value, [
      "id",
      "sequence",
      "method",
      "protocol",
      "startedAt",
      "status",
      "elapsedMs",
      "firstByteMs",
      "failed",
      "requestSize",
      "responseSize",
    ]),
    session,
  }
}

export function mcpResourcePublic(kind: McpResource, input: unknown): unknown {
  if (Array.isArray(input))
    return input.map((row) => mcpResourcePublic(kind, row))
  if (!input || typeof input !== "object") return input
  const row = mcpRecord(input)
  if (kind === "mock" && Array.isArray(row.rules)) {
    return {
      ...row,
      rules: row.rules.map((rule) => ({
        ...mcpFields(rule, [
          "id",
          "name",
          "method",
          "enabled",
          "pathMode",
          "priority",
          "exhausted",
        ]),
        steps: (Array.isArray(mcpRecord(rule).steps)
          ? (mcpRecord(rule).steps as unknown[])
          : []
        ).map((step) =>
          mcpFields(step, ["action", "statusCode", "times", "delayMs"])
        ),
      })),
    }
  }
  if (kind === "request_cases" && Array.isArray(row.cases)) {
    return {
      ...row,
      cases: row.cases.map((entry) => {
        const { assertions } = mcpRecord(entry)
        return {
          ...mcpFields(entry, [
            "id",
            "name",
            "environmentID",
            "timeoutMs",
            "expectedStatus",
            "scripts",
          ]),
          assertions: Array.isArray(assertions)
            ? assertions.map((item) =>
                mcpFields(item, ["id", "target", "operator"])
              )
            : [],
        }
      }),
    }
  }
  if (kind === "capture_rules" && Array.isArray(row.rules)) {
    return {
      ...row,
      rules: row.rules.map((rule) =>
        mcpFields(rule, ["name", "enabled", "method", "action"])
      ),
    }
  }
  return row
}

export const mcpWebResources: readonly McpResource[] = mcpResourceNames.filter(
  (kind) => kind !== "workspace_settings"
)
export const mcpDesktopResources: readonly McpResource[] =
  mcpResourceNames.filter(
    (kind) =>
      ![
        "automation_schedule",
        "notification_channel",
        "site_settings",
        "service_capacity",
      ].includes(kind)
  )

export function mcpResourceGuide(kinds: readonly McpResource[]) {
  return Object.fromEntries(
    kinds.map((kind) => [
      kind,
      {
        operations: ["list", "get", ...mcpResourceOperations[kind]],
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
                "Edit static rule sets or service name/status in separate proposals. Forwarding, scripts and callbacks are managed in the UI.",
            },
            request_cases: {
              notes:
                "Use the REST request ID. Prefer changes [{operation: upsert, id, data: {name, assertions}}] to preserve other cases; cases explicitly replaces the list.",
            },
            automation_schedule: {
              notes:
                "Update draftRule only. Existing active schedules are unchanged.",
            },
            capture_rules: {
              notes:
                "MCP accepts pause_request and pause_response rules. Other actions are managed in the UI.",
            },
            notification_channel: {
              notes:
                "Edit channel name and enabled status. Delivery URLs and signing secrets are managed in the UI.",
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

export type McpPermission = { resource: string; access: "read" | "write" }
export type McpTokenSummary = {
  id: string
  name: string
  permissions: McpPermission[]
  copyable?: boolean
}

export function parseMcpToken(input: unknown, available: readonly string[]) {
  const token = z.object({
    name,
    permissions: z.array(z.object({
      resource: z.string(),
      access: z.enum(["read", "write"]),
    }).strict()).min(1).max(available.length),
  }).strict().parse(input)
  const selected = new Set<string>()
  for (const { resource, access } of token.permissions) {
    if (!available.includes(resource) || selected.has(resource) ||
        (access === "write" && isMcpResource(resource) && !mcpResourceOperations[resource].length))
      throw new Error("Invalid resource permission")
    selected.add(resource)
  }
  return token
}

export function mcpHasPermission(
  permissions: readonly McpPermission[],
  resource: unknown,
  access: "read" | "write",
) {
  return permissions.some((grant) =>
    grant.resource === resource && (access === "read" || grant.access === "write")
  )
}

export function mcpScopedGuide(
  guide: Record<string, unknown>,
  permissions: readonly McpPermission[],
) {
  const pick = (value: unknown) => Object.fromEntries(
    Object.entries(mcpRecord(value)).filter(([resource]) => mcpHasPermission(permissions, resource, "read"))
  )
  return {
    ...guide,
    entities: permissions.map(({ resource }) => resource),
    permissions,
    resources: Object.fromEntries(Object.entries(pick(guide.resources)).map(([resource, value]) => [
      resource,
      mcpHasPermission(permissions, resource, "write")
        ? value
        : { ...mcpFields(value, ["scope"]), operations: ["list", "get"] },
    ])),
    ...("fields" in guide && { fields: pick(guide.fields) }),
    ...("schemas" in guide && { schemas: pick(guide.schemas) }),
    ...("fieldGuide" in guide && { fieldGuide: pick(guide.fieldGuide) }),
    examples: Array.isArray(guide.examples)
      ? guide.examples.filter((item) => mcpHasPermission(permissions, mcpRecord(item).entity, "write"))
      : Object.fromEntries(Object.entries(pick(guide.examples)).filter(([resource]) =>
          mcpHasPermission(permissions, resource, "write"))),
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
  if (cases.size > 200) throw new Error("Too many cases in one request")
  return [...cases.values()]
}
