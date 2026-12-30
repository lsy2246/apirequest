import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import {
  controlResources,
  savedDomains,
  mcpResourceNames,
  workbenchActions,
  parseWorkbenchAction,
  captureCommand,
  captureControls,
} from "../packages/apirequest-data/dist/apirequest-data.js"
const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8")
const backend = "packages/apirequest-backend/src/"
const common = "packages/apirequest-common/src/"
const platforms = ["web", "desktop"]
const resources = [...savedDomains, ...mcpResourceNames, ...controlResources]
const grants = resources.map((resource) => ({ resource, access: "full" }))
const names = new Set()
const matrix = {}
const missing = []
const sessionHandlers = ["workbench-session", "workbench-collection-actions"]
  .map((name) => source(common + "helpers/" + name + ".ts"))
  .join("\n")
const nativeHandlers = source(common + "helpers/native-workbench-mcp.ts")
const nativeRuns = source(common + "helpers/native-workbench-run.ts")
// These reads and final branches use their group's common return path.
const sharedBranches = new Map([
  ["websocket.messages", "connection"],
  ["cookie.list", "jar.cookieJar.value"],
  ["preferences.get", "settingsStore.value"],
  ["data_sync.local_commit", "await commitSync("],
])
// The desktop dispatcher routes these verbs to the corresponding local API.
const nativeRoutes = {
  history: "cleanup_preview cleanup remove clear",
  mock: "start stop assert preview configure reset move inspect test clear_logs capture replay",
  notification_channel: "save remove test",
  documentation: "publish refresh options retry history scope variables",
  preferences: "capacity set_capacity",
  tables: "query mutate",
}

function sample(schema) {
  if (schema.anyOf) return sample(schema.anyOf[0])
  if (schema.enum) return schema.enum[0]
  if (schema.type === "object")
    return Object.fromEntries((schema.required ?? []).map((k) => [k, sample(schema.properties[k])]))
  if (schema.type === "array") return [sample(schema.items)]
  if (schema.type === "boolean") return true
  if (schema.type === "number" || schema.type === "integer") return Math.max(schema.minimum ?? 1, 1)
  return "example"
}
for (const platform of platforms) {
  const list = workbenchActions(grants, platform)
  const found = new Set()
  for (const item of list) {
    const { action, resource, target, params, description, result, access, requires } = item
    assert(!found.has(action) && description && result && params && target, action)
    assert(!/^(tokens?|permissions?|approval|proposals?|custom_prompt)\./.test(action), action)
    found.add(action)
    names.add(action)
    const input = { action, params: sample(params) }
    const parsed = parseWorkbenchAction(input, grants, platform)
    assert.equal(parsed.target, target)
    assert.throws(() =>
      parseWorkbenchAction({ ...input, params: { ...input.params, unexpected: true } }, grants, platform)
    )
    for (const [key, level] of [[resource, access], ...requires]) {
      const reduced = grants.filter((g) => g.resource !== key)
      if (level !== "read") reduced.push({ resource: key, access: level === "execute" ? "write" : "execute" })
      assert.throws(() => parseWorkbenchAction(input, reduced, platform), /unauthorized/, action + " " + key)
    }
    if (platform === "web" && target === "service" && !action.startsWith("capture.")) {
      const handlers = source(backend + "workbench-mcp/workbench-executor.ts")
      if (!handlers.includes("'" + action + "'") && !handlers.includes('"' + action + '"'))
        missing.push("No server handler for " + action)
    }
    if (
      target === "session" &&
      !sessionHandlers.includes(sharedBranches.get(action) ?? JSON.stringify(action))
    )
      missing.push("No session handler for " + action)
    if (platform === "desktop" && target === "service") {
      const [group, verb] = action.split(".")
      const direct =
        nativeRuns.includes(JSON.stringify(action)) ||
        (action === "automation.status" && nativeRuns.includes("report?.automation?.status"))
      const routed =
        group === "capture"
          ? Object.hasOwn(captureControls, verb)
          : nativeRoutes[group]?.split(" ").includes(verb)
      if (!direct && !(routed && nativeHandlers.includes(JSON.stringify(group))))
        missing.push("No desktop handler for " + action)
    }
    ;(matrix[action] ??= {})[platform] = target
  }
  console.log(platform, found.size, "registered actions")
}
const engine = source("packages/apirequest-selfhost-web/capture/controller.py")
for (const operation of Object.keys(captureControls)) {
  const { action } = captureCommand(operation, {})
  assert(
    engine.includes("'" + action + "'") || engine.includes('"' + action + '"'),
    "Unknown capture engine command: " + action
  )
}
// This inventory is deliberately independent of the registry. New controller
// methods or editor commands require a mapping or a documented exclusion.
const owner = "owner"
const transport = "transport"
const view = "view"
const absent = "unavailable"
const inventory = {
  "workbench-mcp/mcp-http": { [transport]: "ALL:" },
  "workbench-mcp/mcp": {
    "documentation.list": "GET:publications",
    "documentation.scope": "GET:publications/scope",
    "documentation.get": "GET:publications/:id",
    "documentation.publish": "POST:publications POST:publications/:id",
    "documentation.variables": "POST:publications/variables",
    "documentation.delete": "POST:publications/:id/unpublish",
    "documentation.history": "GET:publications/:id/history GET:publications/:id/history/:revision",
    "documentation.options": "POST:publications/:id/options",
    "documentation.retry": "POST:publications/:id/retry",
    "documentation.refresh": "POST:publications/:id/refresh",
    [owner]: [
      "POST:proposals/:id/task GET:state GET:proposals POST:tokens POST:tokens/:id/permissions POST:tokens/:id/copy POST:tokens/:id/delete POST:proposals/:id/decision POST:approval-policy POST:custom-prompt",
      // Owner UI only. MCP has no draft preview, deletion preflight or bulk plan membership action.
      "POST:retention",
      // 表结构、清理和文件管理仅供工作台使用。MCP 的记录操作走受限会话。
      "POST:tables/:code/file GET:tables/:code/file/:id POST:tables",
      "POST:publications/preview",
      "POST:request-cases/deletion-impact",
      "POST:automation/plan-cases",
    ].join(" "),
    [transport]: "GET:events GET:sessions/:id POST:sessions/:id/reply GET:proposals/:id",
    "request_cases.list": "GET:request-cases/all POST:request-cases/catalog POST:request-cases/batch",
    "request_cases.get": "GET:request-cases/requests/:id",
    "request_cases.update": "POST:request-cases/requests/:id",
    "collection.list": "GET:collections/index GET:collections/folders/:id/requests",
    "collection.search": "GET:collections/search",
    "request.get": "GET:collections/requests/:id POST:collections/requests/batch",
    "data_sync.status": "GET:data/sync/status",
    "data_sync.settings": "POST:data/sync/settings",
    "data_sync.preview": "POST:data/sync/preview",
    "data_sync.commit": "POST:data/sync/commit",
    "data_sync.http": "POST:data/http",
    "data_sync.oauth_start": "POST:data/oauth/start",
    "data_sync.oauth_poll": "POST:data/oauth/poll",
    "data_sync.extras": "GET:data/extras",
    "data_catalog.get": "GET:data/catalog-counts",
    "data_sync.import": "POST:data/workspace/import",
    "automation.list": "GET:configs/:kind",
    "automation.get": "GET:configs/:kind/:id",
    "site_settings.get": "GET:site-settings",
    "site_settings.update": "POST:site-settings",
    "notification_channel.list": "GET:automation/notification-channels",
    "notification_channel.save":
      "POST:automation/notification-channels POST:automation/notification-channels/:id",
    "notification_channel.remove": "POST:automation/notification-channels/:id/delete",
    "notification_channel.test": "POST:automation/notification-channels/:id/test",
    "notification_channel.notify": "POST:automation/webhook/notify",
    "automation_schedule.list": "GET:automation/schedules",
    "load_report.list": "GET:execution/load",
    "load_test.create": "POST:configs/load_test",
    "load_test.start": "POST:execution/load",
    "load_test.status": "GET:execution/load/:id",
    "load_test.stop": "POST:execution/load/:id/stop",
    "load_report.remove": "POST:execution/load/:id/delete",
    "websocket.connect": "POST:execution/socket",
    "websocket.send": "POST:execution/socket/:id/send",
    "script.execute": "POST:execution/scripts",
    "automation.runs": "GET:automation/runs",
    "automation.run": "POST:automation/runs",
    "automation.pause automation.resume automation.stop": "POST:automation/runs/:id/control",
    "automation_report.list": "GET:automation/reports",
    "automation_report.get": "GET:automation/reports/:id",
    "automation_report.remove": "POST:automation/reports/:id/delete",
    "automation_schedule.save": "POST:automation/schedules POST:automation/schedules/:id",
    "automation.delete": "POST:automation/plans/:id/delete",
  },
  "mock-server/mock-rule": {
    "mock.list": "GET:",
    "mock.create": "POST:",
    "mock.preview": "POST:inspect",
    "mock.get": "GET::id",
    "mock.configure": "POST::id",
    "mock.reset": "POST::id/reset",
    "mock.move": "POST::id/move",
    "mock_log.list": "GET::id/logs",
    "mock.inspect": "POST::id/inspect",
    "mock_log.get": "GET::id/logs/:logID",
    "mock.clear_logs": "POST::id/logs/clear",
    "mock.capture": "POST::id/logs/:logID/capture",
    "mock.replay": "POST::id/logs/:logID/replay",
    "mock.test": "POST::id/test",
    "mock.start mock.stop": "POST::id/status",
    "mock.delete": "POST::id/delete",
  },
  "capacity/capacity": { "service_capacity.get": "GET:", "service_capacity.update": "POST:" },
  "user-history/workbench-history-results": {
    "history.recording": "POST:recording/enable",
    "history_settings.get": "GET:policy",
    "history_settings.update": "PUT:policy",
    "history.cleanup_preview": "POST:cleanup/preview",
    "history.cleanup": "POST:cleanup",
    "history.list": "GET:entries",
    "history.get":
      "GET:entries/:historyId GET::historyId GET::historyId/body GET::historyId/attachments/:fileId",
    "request.send": "PUT::historyId POST::historyId/attachments",
  },
}
const commands = {
  [view]:
    "contextmenu.open request.focus-url flyouts.chat.open flyouts.keybinds.toggle modals.search.toggle response.preview.toggle response.schema.toggle editor.comment-toggle app.quit",
  [absent]:
    "modals.team.environment.edit modals.team.new modals.team.edit modals.team.invite modals.team.delete workspace.reconnect workspace.switch.personal workspace.switch",
  "request.send request.cancel": "request.send-cancel",
  "tab.update":
    "request.reset request.rename request.method.next request.method.prev request.method.get request.method.head request.method.post request.method.put request.method.delete",
  "tab.get": "request.share-request share.request",
  "tab.save": "request-response.save request.save-as",
  "tab.import_curl": "request.import-curl",
  "request.codegen": "request.show-code",
  "graphql.schema": "gql.connect",
  "request.cancel": "gql.disconnect",
  "tab.close": "tab.close-current tab.close-other",
  "tab.protocol": "tab.switch-protocol",
  "tab.open": "tab.open-new rest.request.open request.open-tab rest.gql-request.open",
  "tab.select":
    "tab.next tab.prev tab.switch-to-first tab.switch-to-last tab.mru-switch tab.mru-switch-reverse",
  "tab.reopen": "tab.reopen-closed",
  "tab.duplicate": "tab.duplicate-tab",
  "collection.expand collection.collapse": "collection.tree-expansion",
  "collection.reveal": "collection.reveal-folder",
  "collection.create": "collection.new",
  "data_sync.apply": "modals.collection.import",
  "environment.create": "modals.environment.add modals.environment.new",
  "environment.delete": "modals.environment.delete-selected",
  "environment.update": "modals.my.environment.edit modals.global.environment.update",
  "workspace.navigate":
    "navigation.jump.rest navigation.jump.graphql navigation.jump.realtime navigation.jump.documentation navigation.jump.settings",
  "preferences.update": "settings.theme.system settings.theme.light settings.theme.dark settings.theme.black",
  "response.get": "response.file.download response.save",
  "response.copy": "response.copy",
  "response.clear": "response.erase",
  "response.save": "response.save-as-example",
  "history.clear": "history.clear",
  "tab.format": "editor.format",
  "tab.undo": "editor.undo",
  "tab.redo": "editor.redo",
}
const rows = []
function check(file, actual, mapping, web) {
  const expected = new Map()
  for (const [actions, items] of Object.entries(mapping))
    for (const key of items.split(" ")) {
      assert(!expected.has(key), key)
      expected.set(key, actions)
    }
  for (const key of actual) {
    const action = expected.get(key)
    expected.delete(key)
    const supported = action?.split(" ").filter((a) => (web ? matrix[a]?.web : names.has(a))).length ?? 0
    const status = [owner, transport, view, absent].includes(action)
      ? action
      : !supported
        ? "missing"
        : supported === action.split(" ").length
          ? "mapped"
          : "partial"
    if (["missing", "partial"].includes(status))
      missing.push(file + " " + key + " " + status + " " + (action ?? ""))
    rows.push({ file, key, action, status })
  }
  for (const key of expected.keys()) missing.push(file + " stale entry " + key)
}
for (const [name, mapping] of Object.entries(inventory)) {
  const file = source(backend + name + ".controller.ts")
  const keys = [...file.matchAll(/@(Get|Post|Put|Patch|Delete|All)\(\s*(?:['"]([^'"]*)['"])?\s*\)/g)].map(
    ([, method, path]) => method.toUpperCase() + ":" + (path ?? "")
  )
  check(name, keys, mapping, true)
}
const actions = source(common + "helpers/actions.ts")
  .split("export type HoppAction =")[1]
  .split("type HoppActionArgsMap")[0]
check(
  "editor",
  [...actions.matchAll(/\|\s*["']([\w.-]+)["']/g)].map((m) => m[1]),
  commands,
  false
)
if (process.argv.includes("--details")) {
  console.table(matrix)
  console.table(rows)
}
for (const status of ["mapped", "partial", "missing", owner, transport, view, absent])
  console.log(status, rows.filter((row) => row.status === status).length)
if (missing.length) throw Error(missing.join("\n"))
