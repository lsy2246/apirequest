import {tableReadOps,tableWriteOps} from "./tables/engine.js"
import { mockAssertionFields } from "./workbench-verification"
import { z } from "zod"
import {
  mcpWebResources,
  mcpDesktopResources,
  mcpResourceNames,
  isMcpResource,
  mcpResourceOperations,
  mcpHasPermission,
  type McpPermission,
} from "./workbench-mcp-resources"

export type WorkbenchPlatform = "web" | "desktop"
export type ActionAccess = "read" | "write" | "execute"
export const controlResources = ["workspace", "script", "cookie", "data_sync", "preferences", "tables"] as const
export const savedDomains = [
  "collection",
  "request",
  "environment",
  "documentation",
  "automation",
  "load_test",
  "websocket",
] as const
const id = z.string().min(1).max(256)
const data = z.record(z.unknown())
const byID = { id }
const tab = { tabId: id.optional(), revision: id.optional() }
const definitions = new Map<
  string,
  {
    resource: string
    access: ActionAccess
    input: z.AnyZodObject
    description: string
    target: "service" | "session" | "record"
    platforms: readonly WorkbenchPlatform[]
    requires: readonly [string, ActionAccess][]
    result: string
  }
>()
const desktop = ["desktop"] as const
const both = ["web", "desktop"] as const
const web = ["web"] as const
const syncRead = [
  ...savedDomains.filter((r) => r !== "documentation"),
  "preferences",
  "tables",
  "request_cases",
  "mock",
  "capture_rules",
  "capture_session",
  "capture_record",
].map((resource): [string, ActionAccess] => [resource, "read"])
const syncWrite = syncRead.map(([resource]): [string, ActionAccess] => [
  resource,
  resource === "capture_record" ? "read" : "write",
])
function register(
  action: string,
  resource: string,
  access: ActionAccess,
  fields: z.ZodRawShape,
  description: string,
  target: "service" | "session" | "record" = "service",
  platforms: readonly WorkbenchPlatform[] = both,
  requires: readonly [string, ActionAccess][] = [],
  result = "JSON operation result"
) {
  if (definitions.has(action)) throw new Error("Duplicate workbench action " + action)
  definitions.set(action, {
    resource,
    access,
    input: z.object(fields).strict(),
    description,
    target,
    platforms,
    requires,
    result,
  })
}

function registerRecordActions(resources: readonly string[]) {
  for (const resource of resources) {
    if (definitions.has(resource + ".get")) continue
    const scope: z.ZodRawShape = ["mock_log", "capture_record"].includes(resource)
      ? { scope: id.optional() }
      : {}
    const platforms = !isMcpResource(resource)
      ? both
      : both.filter((platform) =>
          (platform === "web" ? mcpWebResources : mcpDesktopResources).includes(resource)
        )
    register(
      resource + ".get",
      resource,
      "read",
      { id, ...scope },
      "Read a full saved record by ID",
      "record",
      platforms
    )
    register(
      resource + ".list",
      resource,
      "read",
      {
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().positive().optional(),
        ...scope,
      },
      "List full saved records. Follow nextOffset",
      "record",
      platforms
    )
    const operations = isMcpResource(resource)
      ? mcpResourceOperations[resource]
      : ["create", "update", "delete"]
    for (const operation of operations) {
      const fields: z.ZodRawShape = {}
      if (operation !== "create") fields.id = id
      if (operation !== "delete") fields.data = data
      register(
        resource + "." + operation,
        resource,
        "write",
        fields,
        operation + " saved configuration. See workbench_help for data fields",
        "record",
        platforms
      )
    }
  }
}

register(
  "history.recording",
  "history_settings",
  "write",
  { enabled: z.boolean() },
  "Enable or disable new history entries",
  "session"
)
register(
  "history.cleanup_preview",
  "history",
  "read",
  { data },
  "Preview retained response cleanup with {days,kind?}"
)
register(
  "history.cleanup",
  "history",
  "write",
  { data },
  "Clean saved responses with {days,kind?,expected} from cleanup_preview"
)
register("history.remove", "history", "write", byID, "Delete a history entry")
register(
  "history.clear",
  "history",
  "write",
  { protocol: z.enum(["rest", "graphql"]) },
  "Clear history for one protocol"
)
for (const verb of ["start", "stop"])
  register("mock." + verb, "mock", "execute", byID, "Change Mock service status", "service", both, [
    ["mock", "write"],
  ])
// 数据表还需要表级授权。令牌只能使用记录命令，不能创建表或扩大自身权限。
register("tables.query","tables","read",{table:id,op:z.enum(tableReadOps),data:data.optional()},"Query workspace data table rows","service",both)
register("tables.mutate","tables","write",{table:id,op:z.enum(tableWriteOps),data},"Change workspace data table rows","service",both)
register("mock.preview", "mock", "read", { data }, "Evaluate a proposed rule set against a sample request")
register(
  "mock.configure",
  "mock",
  "execute",
  { id, data },
  "Save the full rule set {revision,rules,options} including dynamic responses and forwarding",
  "service",
  both,
  [["mock", "write"]]
)
register(
  "mock.reset",
  "mock",
  "execute",
  { id, ruleId: id.optional() },
  "Reset hit counters and scenario state"
)
register("mock.move", "mock", "write", { id, data }, "Move a rule between mock services")
register("mock.inspect", "mock", "read", { id, data }, "Preview matching for a sample request")
register("mock.test", "mock", "execute", { id, data }, "Run a test request against a mock")
register("mock.assert", "mock", "read", mockAssertionFields,
  "Assert exact request count. Match method, path, headers, query, body subset, ruleId, batchId, taskId or since. waitMs observes late logs.",
  "service", both, [["mock_log", "read"]], "{passed,expected,actual,sample}")
register("mock.clear_logs", "mock", "write", byID, "Clear saved mock logs")
for (const verb of ["capture", "replay"])
  register(
    "mock." + verb,
    "mock",
    "execute",
    { id, logId: id },
    "Use a saved mock log to " + verb,
    "service",
    both,
    [["mock_log", "read"]]
  )
register(
  "data_sync.export",
  "data_sync",
  "read",
  { includeCapture: z.boolean().optional(),tableOptions:z.object({rows:z.boolean().optional(),files:z.boolean().optional(),history:z.boolean().optional(),settings:z.boolean().optional()}).strict().optional() },
  "Export complete local workspace entries with credentials and attachments",
  "session",
  both,
  syncRead
)
register(
  "data_sync.apply",
  "data_sync",
  "execute",
  { entries: z.array(data), dryRun: z.boolean().optional() },
  "Validate or apply a list of exported workspace entries",
  "session",
  both,
  syncWrite
)
register(
  "automation.run",
  "automation",
  "execute",
  { planId: id, environmentId: id.nullable().optional(), execution: data.optional() },
  "Start saved plan or supply a complete execution snapshot on Web",
  "service",
  both,
  [],
  "{taskId,id,status}"
)
register("automation.runs", "automation", "read", {}, "List live automation runs", "service", both)
for (const control of ["pause", "resume", "stop"]) {
  register(
    "automation." + control,
    "automation",
    "execute",
    control === "resume" ? { id, choice: z.enum(["retry", "skip"]).optional() } : byID,
    "Control a run by ID",
    "service",
    both
  )
}
register(
  "automation.status",
  "automation",
  "execute",
  byID,
  "Read live run and report by ID",
  "service",
  both
)
register("automation_report.export", "automation_report", "read", byID, "Export JSON without recovery or environment values")
register(
  "automation_report.remove",
  "automation",
  "execute",
  byID,
  "Delete an automation report",
  "service",
  both
)
register(
  "automation_schedule.save",
  "automation_schedule",
  "execute",
  { planId: id.optional(), data },
  "Save or activate a schedule. data includes rule, environmentID and overrides. Set rule:null to disable",
  "service",
  web,
  [["automation", "execute"]]
)
register(
  "load_test.run", "load_test", "execute", { planId: id },
  "Run a saved load plan using its HTTP request and environment", "service", both,
  [["request", "execute"], ["environment", "read"], ["collection", "read"]], "{taskId}"
)
register(
  "load_test.start",
  "load_test",
  "execute",
  { name: z.string().trim().min(1), request: data, config: data },
  "Use a full REST draft on desktop or relay request {url,method,headers:Record<string,string>,data?:base64} on Web, with load configuration",
  "service",
  both,
  [],
  "{taskId,id}"
)
register("load_test.status", "load_test", "execute", byID, "Read live load test metrics", "service", both)
register("load_test.stop", "load_test", "execute", byID, "Stop load test", "service", both)
register("load_report.remove", "load_test", "execute", byID, "Delete load report", "service", both)
register(
  "notification_channel.save",
  "notification_channel",
  "write",
  { id: id.optional(), data },
  "Save full channel details including URL and signing secret"
)
register("notification_channel.remove", "notification_channel", "write", byID, "Delete channel")
register("notification_channel.test", "notification_channel", "execute", byID, "Send channel test")
register(
  "documentation.publish",
  "documentation",
  "write",
  { id: id.optional(), data },
  "Publish or update the selected snapshot using publicationInput"
)
register("documentation.refresh", "documentation", "write", byID, "Refresh published snapshot")
register(
  "documentation.options",
  "documentation",
  "write",
  { id, data },
  "Update sharing and notification options"
)
register(
  "documentation.retry",
  "documentation",
  "execute",
  { id, eventId: id, revision: z.number().int().positive() },
  "Retry a failed publication notification"
)
register(
  "documentation.history",
  "documentation",
  "read",
  { id, revision: z.number().int().positive().optional() },
  "Read publication history or a saved revision"
)
register(
  "documentation.scope",
  "documentation",
  "read",
  {},
  "List available publication sources",
  "service",
  both,
  [
    ["collection", "read"],
    ["request", "read"],
  ]
)
register(
  "documentation.variables",
  "documentation",
  "read",
  { data },
  "Resolve publication variables for requestIDs and environmentID",
  "service",
  both,
  [
    ["request", "read"],
    ["environment", "read"],
  ]
)
register(
  "notification_channel.notify",
  "notification_channel",
  "execute",
  { data },
  "Send a manual run notification",
  "service",
  web
)
register("data_sync.oauth_start", "data_sync", "execute", {}, "Start cloud sign-in", "service", web)
register(
  "data_sync.oauth_poll",
  "data_sync",
  "execute",
  { id, cancel: z.boolean().optional() },
  "Check or cancel cloud sign-in",
  "service",
  web
)
register(
  "data_sync.http",
  "data_sync",
  "execute",
  { data },
  "Perform a cloud storage transfer",
  "service",
  web
)
register(
  "data_sync.extras",
  "data_sync",
  "read",
  { kinds: id.optional() },
  "Read additional workspace data by kind",
  "service",
  web,
  syncRead
)
register(
  "data_sync.local",
  "data_sync",
  "read",
  {},
  "Read complete local cloud connection settings",
  "session"
)
register(
  "data_sync.local_settings",
  "data_sync",
  "execute",
  { data },
  "Save local cloud connection and module selection",
  "session",
  both,
  syncWrite
)
register(
  "data_sync.local_preview",
  "data_sync",
  "execute",
  {},
  "Preview local cloud synchronization",
  "session",
  both,
  syncWrite
)
register(
  "data_sync.local_commit",
  "data_sync",
  "execute",
  { id, choices: z.array(z.object({ id, choice: z.enum(["local", "remote", "skip", "both"]) }).strict()) },
  "Apply the last preview with conflict resolutions",
  "session",
  both,
  syncWrite
)
register(
  "preferences.capacity",
  "preferences",
  "read",
  {},
  "Read desktop capacity and defaults",
  "service",
  desktop
)
register(
  "preferences.set_capacity",
  "preferences",
  "write",
  { revision: z.number().int().nonnegative(), overrides: z.record(z.number().int().positive()) },
  "Save desktop capacity overrides. An empty object resets all overrides",
  "service",
  desktop
)
register(
  "service_capacity.reset",
  "service_capacity",
  "write",
  { revision: z.number().int().nonnegative() },
  "Restore default service capacity",
  "service",
  web
)
register("data_sync.status", "data_sync", "read", {}, "Read sync status", "service", web)
for (const op of ["settings", "preview", "commit", "import"]) {
  register(
    "data_sync." + op,
    "data_sync",
    "execute",
    { data },
    "Workspace sync " + op,
    "service",
    web,
    syncWrite
  )
}
export const captureControls = {
  start: {},
  stop: {},
  record: { recording: z.boolean() },
  new_session: {},
  configure: { data },
  resume: { id, patch: data },
  replay: { session: id, ids: z.array(id).min(1) },
  archive_delete: { session: id },
  clear: {},
  session_status: {},
  connection_info: {},
}
export function captureCommand(operation: keyof typeof captureControls, params: Record<string, any>) {
  if (operation === "start") return { action: "record" as const, input: { recording: true } }
  return { action: operation, input: params.data ?? params }
}
for (const [operation, fields] of Object.entries(captureControls)) {
  const resource =
    operation === "configure"
      ? "capture_rules"
      : ["new_session", "archive_delete"].includes(operation)
        ? "capture_session"
        : "capture_settings"
  const requires: [string, ActionAccess][] = []
  if (["configure", "archive_delete", "new_session"].includes(operation)) requires.push([resource, "write"])
  if (["resume", "replay"].includes(operation)) requires.push(["capture_record", "read"])
  register(
    "capture." + operation,
    operation === "session_status" ? "capture_rules" : resource,
    ["session_status", "connection_info"].includes(operation) ? "read" : "execute",
    fields,
    "Capture " + operation,
    "service",
    both,
    requires
  )
}
register("preferences.get", "preferences", "read", {}, "Read all application preferences", "session")
register(
  "preferences.update",
  "preferences",
  "write",
  { data },
  "Update application settings from preferences.get",
  "session"
)
register(
  "collection.search",
  "collection",
  "read",
  { query: id },
  "Search folder and request names and URLs",
  "session",
  both,
  [["request", "read"]]
)
for (const verb of ["expand", "collapse", "reveal"])
  register(
    "collection." + verb,
    "workspace",
    "execute",
    verb === "reveal" ? byID : { id: id.optional() },
    "Control the visible collection tree. Omit id for all folders",
    "session",
    both,
    [["collection", "read"]]
  )
register(
  "collection.sort",
  "collection",
  "write",
  { id: id.optional(), order: z.enum(["asc", "desc"]) },
  "Sort folder or root children by name",
  "session"
)
register(
  "collection.move",
  "collection",
  "write",
  { id, parentId: id.nullable() },
  "Move a folder or make it a root",
  "session"
)
register(
  "collection.duplicate",
  "collection",
  "write",
  byID,
  "Duplicate a complete folder tree",
  "session",
  both,
  [["request", "write"]]
)
register(
  "collection.reorder",
  "collection",
  "write",
  { id, beforeId: id.nullable() },
  "Reorder siblings. Null moves to end",
  "session"
)
register(
  "request.move",
  "request",
  "write",
  { id, collectionId: id },
  "Move a request to another collection",
  "session",
  both,
  [["collection", "read"]]
)
register(
  "request.duplicate",
  "request",
  "write",
  { id, collectionId: id.optional() },
  "Copy into a collection",
  "session",
  both,
  [["collection", "read"]]
)
register(
  "request.reorder",
  "request",
  "write",
  { id, beforeId: id.nullable() },
  "Reorder requests in one folder",
  "session"
)
register(
  "request_cases.run",
  "request_cases",
  "execute",
  { requestId: id, caseId: id.optional() },
  "Run one or all saved cases with their actual assertions",
  "session",
  both,
  [
    ["workspace", "execute"],
    ["request", "execute"],
    ["environment", "read"],
  ]
)
register(
  "history.restore",
  "workspace",
  "execute",
  byID,
  "Open a history entry in a new draft",
  "session",
  both,
  [
    ["history", "read"],
    ["request", "read"],
  ]
)
register(
  "capture.open",
  "workspace",
  "execute",
  { id, session: id },
  "Open a captured request as an editable draft",
  "session",
  both,
  [
    ["capture_record", "read"],
    ["request", "read"],
  ]
)
register(
  "response.search",
  "workspace",
  "read",
  { ...tab, query: id, caseSensitive: z.boolean().optional() },
  "Return matching lines from response data and headers",
  "session",
  both,
  [["request", "read"]]
)
register("response.copy", "workspace", "read", tab, "Return the response text for copying", "session", both, [
  ["request", "read"],
])
register(
  "response.select",
  "workspace",
  "execute",
  { ...tab, panel: z.enum(["body", "headers", "req-headers", "results", "response", "console"]) },
  "Switch the response panel",
  "session",
  both,
  [["request", "read"]]
)
register(
  "response.save",
  "workspace",
  "execute",
  { ...tab, name: z.string().trim().min(1), revision: id },
  "Save the current response as a named example in the draft",
  "session",
  both,
  [["request", "write"]]
)
register("cookie.list", "cookie", "read", {}, "List raw cookies by domain", "session", desktop)
register(
  "cookie.upsert",
  "cookie",
  "write",
  { cookies: z.array(data) },
  "Insert or update cookies",
  "session",
  desktop
)
register(
  "cookie.delete",
  "cookie",
  "write",
  { cookies: z.array(z.object({ name: id, domain: id, path: z.string().optional() })) },
  "Delete cookies",
  "session",
  desktop
)
register(
  "request.run",
  "request",
  "execute",
  {
    draft: data,
    envs: data,
    ancestorPre: z.array(z.string()).default([]),
    ancestorPost: z.array(z.string()).default([]),
    variables: z.array(data).default([]),
    operationName: id.optional(),
    origin: id.optional(),
    relayOptions: data.optional(),
  },
  "Run an HTTP or GraphQL draft in the background without opening a tab. Supply envs {global:[],selected:[]}. Use the result envs for subsequent calls.",
  "service",
  both,
  [],
  "{taskId,status}"
)
for (const verb of ["status", "cancel"])
  register(
    "request.run_" + verb,
    "request",
    "execute",
    { taskId: id },
    "Background request " + verb,
    "service",
    both
  )
register(
  "graphql.schema",
  "workspace",
  "execute",
  tab,
  "Introspect a GraphQL endpoint and return SDL",
  "session",
  both,
  [
    ["request", "execute"],
    ["environment", "read"],
  ]
)
register(
  "script.execute",
  "script",
  "execute",
  {
    stage: z.enum(["before", "after"]),
    script: z.string(),
    request: data,
    envs: data,
    response: data.optional(),
  },
  "Execute a request script in the workbench sandbox with explicit input",
  "session"
)
register(
  "tab.save",
  "workspace",
  "execute",
  { ...tab, revision: id, collectionId: id.optional() },
  "Save a draft to its original location or into collectionId",
  "session",
  both,
  [["request", "write"]]
)
register(
  "environment.values",
  "environment",
  "read",
  byID,
  "Read resolved local initial and current values for any environment. Use Global for global variables",
  "session"
)
register(
  "environment.set_values",
  "environment",
  "write",
  { id, variables: z.array(data) },
  "Set local raw values on the existing environment variable keys",
  "session"
)
register(
  "tab.import_curl",
  "workspace",
  "execute",
  { ...tab, revision: id, command: z.string().min(1) },
  "Merge a cURL request into an HTTP draft",
  "session",
  both,
  [["request", "write"]]
)
register(
  "tab.protocol",
  "workspace",
  "execute",
  { ...tab, protocol: z.enum(["rest", "graphql", "websocket"]) },
  "Switch active tab protocol, preserving draft history",
  "session",
  both,
  [["request", "write"]]
)
register(
  "request.codegen",
  "workspace",
  "read",
  { ...tab, language: id.optional() },
  "Generate request code. Omit language for available generators",
  "session",
  both,
  [
    ["request", "read"],
    ["environment", "read"],
  ]
)
register("response.clear", "workspace", "execute", tab, "Clear response and tests", "session", both, [
  ["request", "read"],
])
register(
  "environment.current",
  "environment",
  "read",
  {},
  "Resolved current and global environment including local variables",
  "session"
)
export const sessionActions = {
  "workspace.get": {},
  "workspace.navigate": { path: id },
  "tab.list": {},
  "tab.get": tab,
  "tab.open": { requestId: id.optional(), protocol: z.enum(["rest", "graphql", "websocket"]).optional() },
  "tab.select": { tabId: id },
  "tab.close": { ...tab, discard: z.boolean().optional() },
  "tab.duplicate": tab,
  "tab.reopen": {},
  "tab.move": { tabId: id, index: z.number().int().nonnegative() },
  "tab.update": { ...tab, data, revision: id },
  "tab.undo": tab,
  "tab.redo": tab,
  "tab.format": tab,
  "environment.switch": { environmentId: z.string() },
  "request.send": { ...tab, operationName: id.optional(), revision: id.optional() },
  "request.cancel": { ...tab, taskId: id.optional() },
  "request.status": { taskId: id },
  "response.get": tab,
  "websocket.connect": {
    tabId: id.optional(),
    url: z.string().url().optional(),
    protocols: z.array(id).optional(),
  },
  "websocket.send": { id, message: z.string() },
  "websocket.disconnect": byID,
  "websocket.messages": byID,
}
for (const [name, fields] of Object.entries(sessionActions)) {
  const [module, verb] = name.split(".")
  const resource = module === "websocket" ? module : "workspace"
  const requires: [string, ActionAccess][] = []
  if (["tab", "response", "request"].includes(module))
    requires.push(["request", module === "request" ? "execute" : verb === "update" ? "write" : "read"])
  if (name === "request.send") requires.push(["environment", "read"])
  if (module === "environment") requires.push(["environment", "read"])
  register(
    name,
    resource,
    ["get", "list", "messages"].includes(verb) ? "read" : "execute",
    fields,
    name === "request.send"
      ? "Send the current editor request and display the response. Use request.run for isolated background execution."
      : "Live workbench " + name,
    "session",
    both,
    requires
  )
}

export type ActionCall = {
  action: string
  sessionId?: string
  params: Record<string, any>
  reason?: string
  idempotencyKey?: string
}
const envelope = z
  .object({
    action: id,
    sessionId: id.optional(),
    params: data.default({}),
    reason: z
      .string()
      .trim()
      .min(1)
      .optional(),
    idempotencyKey: z
      .string()
      .regex(/^[\w.-]{8,128}$/)
      .optional(),
  })
  .strict()

function allowed(
  def: NonNullable<ReturnType<typeof definitions.get>>,
  grants: readonly McpPermission[],
  platform: WorkbenchPlatform
) {
  return (
    def.platforms.includes(platform) &&
    mcpHasPermission(grants, def.resource, def.access) &&
    def.requires.every(([resource, access]) => mcpHasPermission(grants, resource, access))
  )
}

export function parseWorkbenchAction(
  raw: unknown,
  grants: readonly McpPermission[],
  platform: WorkbenchPlatform
) {
  JSON.parse(JSON.stringify(raw), (key, value) => {
    if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error("Unsafe input field")
    return value
  })
  const value = envelope.parse(raw)
  const def = definitions.get(value.action)
  if (!def || !allowed(def, grants, platform))
    throw new Error("Unknown, unsupported or unauthorized action: " + value.action)
  const call: ActionCall = {
    ...value,
    params: platformInput(value.action, def.input, platform).parse(value.params),
  }
  if (
    value.action === "automation.run" &&
    call.params.execution &&
    (platform === "desktop" || call.params.environmentId !== undefined)
  )
    throw new Error("An execution snapshot is only supported on Web and contains its own environment")
  return {
    call,
    resource: def.resource,
    access: def.access,
    target: actionTarget(value.action, def.target, platform),
  }
}

function field(type: z.ZodTypeAny): Record<string, unknown> {
  if (type instanceof z.ZodOptional || type instanceof z.ZodDefault) return field(type._def.innerType)
  if (type instanceof z.ZodNullable) return { anyOf: [field(type.unwrap()), { type: "null" }] }
  if (type instanceof z.ZodObject) return objectSchema(type)
  if (type instanceof z.ZodString)
    return { type: "string", minLength: type.minLength ?? undefined, maxLength: type.maxLength ?? undefined }
  if (type instanceof z.ZodEnum) return { type: "string", enum: type.options }
  if (type instanceof z.ZodNumber) {
    const bounds: Record<string, number> = {}
    for (const check of type._def.checks) {
      if (check.kind === "min") bounds[check.inclusive ? "minimum" : "exclusiveMinimum"] = check.value
      if (check.kind === "max") bounds[check.inclusive ? "maximum" : "exclusiveMaximum"] = check.value
    }
    return { type: type.isInt ? "integer" : "number", ...bounds }
  }
  if (type instanceof z.ZodBoolean) return { type: "boolean" }
  if (type instanceof z.ZodArray) return { type: "array", items: field(type.element) }
  if (type instanceof z.ZodUnknown) return {}
  if (type instanceof z.ZodRecord) return { type: "object" }
  return { type: "string" }
}

function actionTarget(action: string, target: "record" | "session" | "service", platform: WorkbenchPlatform) {
  if (platform === "desktop" && action.startsWith("request.run")) return "session"
  return action === "script.execute" && platform === "web" ? ("service" as const) : target
}
export function isTaskQuery(action: string) {
  return ["request.run_status", "request.status", "automation.status", "load_test.status"].includes(action)
}
function platformInput(action: string, input: z.AnyZodObject, platform: WorkbenchPlatform) {
  if (action === "request.run" && platform === "desktop")
    return input.omit({ origin: true, relayOptions: true })
  return input
}
function objectSchema(input: z.AnyZodObject, omitExecution = false): Record<string, unknown> {
  const fields = Object.entries(input.shape as z.ZodRawShape).filter(
    ([k]) => !omitExecution || k !== "execution"
  )
  return {
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(fields.map(([key, schema]) => [key, field(schema)])),
    required: fields.filter(([, schema]) => !schema.isOptional()).map(([key]) => key),
  }
}
export function workbenchActions(grants: readonly McpPermission[], platform: WorkbenchPlatform, prefix = "") {
  return [...definitions]
    .filter(([action, def]) => action.startsWith(prefix) && allowed(def, grants, platform))
    .map(([action, { input, ...info }]) => {
      return {
        action,
        ...info,
        target: actionTarget(action, info.target, platform),
        params: objectSchema(
          platformInput(action, input, platform),
          platform === "desktop" && action === "automation.run"
        ),
      }
    })
}

registerRecordActions([...savedDomains, ...mcpResourceNames])

export function actionToolInput(name: string, args: Record<string, unknown>) {
  if (name === "workbench_execute") return args
  if (name === "workbench_state")
    return {
      action: "workspace.get",
      ...z
        .object({
          sessionId: id.optional(),
        })
        .strict()
        .parse(args),
    }
  if (name !== "workbench_task" && name !== "workbench_cancel") throw new Error("Unknown workbench tool")
  const { taskId, ...options } = z
    .object({
      taskId: id,
      sessionId: id.optional(),
      reason: z.string().optional(),
      idempotencyKey: z.string().optional(),
    })
    .strict()
    .parse(args)
  const stop = name === "workbench_cancel"
  if (taskId.startsWith("http:"))
    return { ...options, action: stop ? "request.run_cancel" : "request.run_status", params: { taskId } }
  if (taskId.startsWith("request:"))
    return {
      ...options,
      action: stop ? "request.cancel" : "request.status",
      params: { taskId },
    }
  const kind = taskId.startsWith("load:") ? "load_test" : "automation"
  return { ...options, action: kind + (stop ? ".stop" : ".status"), params: { id: taskId } }
}
export const actionTools = ["workbench_state", "workbench_execute", "workbench_task", "workbench_cancel"]

// Slice only reads. A changed revision prevents mixing unrelated results.
export async function readWorkbenchChunk(
  args: Record<string, unknown>,
  read: (input: Record<string, unknown>) => Promise<unknown>
) {
  const { chunk, ...input } = args
  if (chunk === undefined) return read(input)
  const { offset, limit, revision } = z
    .object({
      offset: z.number().int().nonnegative(),
      limit: z.number().int().positive(),
      revision: z.string().optional(),
    })
    .strict()
    .parse(chunk)
  const json = JSON.stringify((await read(input)) ?? null)
  const bytes = new TextEncoder().encode(json)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  const version = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("")
  if (revision && revision !== version) throw new Error("Result changed during download")
  if (offset > json.length) throw new Error("Invalid chunk offset")
  const end = Math.min(offset + limit, json.length)
  return {
    json: json.slice(offset, end),
    offset,
    nextOffset: end === json.length ? null : end,
    total: json.length,
    revision: version,
  }
}

// Resolve implicit targets before displaying a proposal. A tab switch or a
// reconnect must never direct an approved command to another document.
export async function bindWorkspaceCommand(
  call: ActionCall,
  sessionId: string,
  read: (query: ActionCall) => Promise<unknown>
) {
  if (call.sessionId && call.sessionId !== sessionId) throw new Error("Workspace session changed")
  const bound = { ...call, sessionId, params: { ...call.params } }
  if (
    ![
      "tab.update",
      "tab.format",
      "tab.close",
      "tab.save",
      "tab.duplicate",
      "tab.undo",
      "tab.redo",
      "request.send",
      "request.cancel",
      "response.save",
      "response.select",
      "response.clear",
      "tab.import_curl",
      "tab.protocol",
      "graphql.schema",
    ].includes(call.action) ||
    call.params.taskId
  )
    return { bound }
  const current = (await read({
    action: "tab.get",
    sessionId,
    params: { tabId: call.params.tabId },
  })) as { tabId: string; revision?: string; request?: unknown }
  if (!current?.tabId) throw new Error("Select a tab")
  if (call.params.revision && call.params.revision !== current.revision)
    throw new Error("Draft changed. Read the tab again.")
  bound.params.tabId = current.tabId
  if (current.revision) bound.params.revision = current.revision
  return { bound, before: current }
}

export function proposalTask(
  receipt: { taskId?: unknown; sessionId?: unknown },
  action: string,
  stop: boolean
) {
  if (
    !["request.run", "request.send", "request_cases.run", "automation.run", "load_test.start", "load_test.run"].includes(
      action
    )
  )
    throw new Error("Operation has no task")
  const { taskId, sessionId } = receipt
  const input = actionToolInput(stop ? "workbench_cancel" : "workbench_task", {
    taskId,
    sessionId,
  }) as ActionCall
  return input
}
