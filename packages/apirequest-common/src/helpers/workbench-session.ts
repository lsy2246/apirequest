import { requestForSave } from "./tab/request-inheritance"
import { savedRequest } from "./tab/saved-request"
import { z } from "zod"
import { cloneDeep } from "lodash-es"
import { v4 as uuid } from "uuid"
import { getOperationAST, printSchema, parse } from "graphql"
import {
  workbenchLimit,
  scheduleDeadline,
  CookieSchema,
  EnvironmentVariable,
  generateUniqueRefId,
  mcpCaptureRecord,
  getDefaultGQLRequest,
  HoppGQLRequest,
  HoppRESTRequest,
  type ActionCall,
  type HoppGQLAuth,
} from "@apirequest/data"
import { getService } from "~/modules/dioc"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { GQLTabConnectionService } from "~/services/gql-tab-connection.service"
import { InitializationService } from "~/services/initialization.service"
import { CookieJarService } from "~/services/cookie-jar.service"
import { getDefaultRESTRequest } from "./rest/default"
import {
  remoteCollectionLocation,
} from "./remote-collections"
import {
  cascadeParentCollectionForProperties,
  saveRESTRequestAs,
  editRESTRequest,
} from "~/newstore/collections"
import {
  getCurrentEnvironment,
  getLocalIndexByEnvironmentID,
  setSelectedEnvironmentIndex,
} from "~/newstore/environments"
import {
  captureInitialEnvironmentState,
  runRESTRequest,
  delegatePreRequestScriptRunner,
  runPostRequestScript,
  emptyInitialEnvironmentState,
  type RequestExecutionScope,
} from "./RequestRunner"
import { socketForDocument } from "./realtime/WSConnection"
import { workbenchNavigationItems } from "./workbench-navigation-items"
import { trackWorkbenchTask } from "./workbench-update"
import { sessionId, workbenchRouter } from "./workbench-session-connection"
import type { HoppTabDocument } from "./tab/document"
import type { HoppTab } from "~/services/tab"

type Tab = HoppTab<HoppTabDocument>
type Draft = HoppRESTRequest | HoppGQLRequest
let syncPreview: { id: string; preview: import("./data-sync/engine").Preview } | undefined
function base64(bytes: ArrayBuffer) {
  const buffer = new Uint8Array(bytes)
  let binary = ""
  for (let i = 0; i < buffer.length; i += 32768)
    binary += String.fromCharCode(...buffer.subarray(i, i + 32768))
  return btoa(binary)
}
export function serializeWorkbenchResult(value: unknown) {
  return JSON.parse(
    JSON.stringify(value ?? null, (_, item) => {
      if (item instanceof ArrayBuffer) return { base64: base64(item), text: new TextDecoder().decode(item) }
      if (item instanceof Error) return { name: item.name, message: item.message, stack: item.stack }
      if (item instanceof Map) return Object.fromEntries(item)
      return item
    })
  )
}
const history = new WeakMap<object, { undo: Draft[]; redo: Draft[] }>()
const baselines = new WeakMap<object, string>()
type RequestJob = { tabId: string; status: string; result?: unknown; error?: string; cancel?: () => void }
const jobs = new Map<string, RequestJob>()
export function activeRequestTask(id:string){
  return jobs.get(id)?.status==="running"
}
function track(taskId: string, job: RequestJob, promise: Promise<unknown>) {
  jobs.set(taskId, job)
  trackWorkbenchTask(promise)
  void promise.finally(() => {
    delete job.cancel
    scheduleDeadline(workbenchLimit("taskResultMinutes") * 60000, () => jobs.delete(taskId))
  })
}

const gql = () => getService(GQLTabConnectionService)
const tabsOf = (tabs: WorkspaceTabsService) => tabs.getActiveTabs().value
function state(tabs: WorkspaceTabsService) {
  return {
    sessionId,
    path: workbenchRouter?.currentRoute.value.path,
    environmentId: getCurrentEnvironment()?.id,
    activeTabId: tabs.currentTabID.value,
    tabs: tabsOf(tabs).map(({ id, document }) => ({ id, type: document.type, dirty: document.isDirty })),
  }
}
function readBytes(file: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}
async function encodeFile(value: Blob | null) {
  if (!value) return null
  return {
    name: value instanceof File ? value.name : "blob",
    type: value.type,
    lastModified: value instanceof File ? value.lastModified : 0,
    base64: base64(await readBytes(value)),
  }
}
function decodeFile(value: unknown) {
  if (value === null || value instanceof Blob) return value
  const file = z
    .object({
      name: z.string(),
      type: z.string().optional(),
      lastModified: z.number().optional(),
      base64: z.string(),
    })
    .strict()
    .parse(value)
  const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))
  return new File([bytes], file.name, { type: file.type, lastModified: file.lastModified ?? 0 })
}
function decodeBody(input: Record<string, any>) {
  if (input.contentType === "application/octet-stream") return { ...input, body: decodeFile(input.body) }
  if (input.contentType === "multipart/form-data")
    return {
      ...input,
      body: input.body.map((row: Record<string, any>) =>
        row.isFile ? { ...row, value: row.value.map(decodeFile) } : row
      ),
    }
  return input
}
async function wireDraft(request: Draft) {
  const copy = cloneDeep(request)
  if (!("body" in copy)) return copy
  const body = copy.body
  if (body.contentType === "application/octet-stream")
    return { ...copy, body: { ...body, body: await encodeFile(body.body) } }
  if (body.contentType === "multipart/form-data") {
    const rows = await Promise.all(
      body.body.map(async (row) =>
        row.isFile ? { ...row, value: await Promise.all(row.value.map(encodeFile)) } : row
      )
    )
    return { ...copy, body: { ...body, body: rows } }
  }
  return copy
}
async function revisionOf(snapshot: unknown) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(snapshot)))
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("")
}
export async function draftRevision(request: Draft) {
  return revisionOf(await wireDraft(request))
}
async function details(tab: Tab) {
  const doc = tab.document
  if (doc.type === "websocket")
    return {
      tabId: tab.id,
      type: doc.type,
      request: cloneDeep(doc.request),
      connection: socketForDocument(doc).connectionState$.value,
    }
  if (doc.type !== "request" && doc.type !== "gql-request") return { tabId: tab.id, type: doc.type }
  const snapshot = await wireDraft(requestForSave<Draft>(doc))
  return {
    tabId: tab.id,
    type: doc.type,
    dirty: doc.isDirty,
    request: snapshot,
    revision: await revisionOf(snapshot),
  }
}

async function open(tabs: WorkspaceTabsService, p: ActionCall["params"]) {
  if (p.protocol === "websocket") {
    await tabs.openWebSocketTab({ endpoint: "", protocols: [] })
    return details(tabs.getActiveTab()!)
  }
  const saved = p.requestId ? await savedRequest(p.requestId) : undefined
  const request =
    saved?.request ?? (p.protocol === "graphql" ? getDefaultGQLRequest() : getDefaultRESTRequest())
  const context = saved
    ? {
        saveContext: {
          originLocation: "user-collection" as const,
          ...saved.location,
          requestRefID: request._ref_id,
        },
        inheritedProperties: cascadeParentCollectionForProperties(
          saved.location.folderPath,
          "endpoint" in request ? "rest" : "graphql",
          true
        ),
      }
    : {}
  const tab = tabs.createNewTab(
    "endpoint" in request
      ? { type: "request", request, isDirty: false, ...context }
      : { type: "gql-request", request, isDirty: false, ...context }
  )
  const stored = tabs.getTabRef(tab.id).value
  if (saved) baselines.set(stored.document, JSON.stringify(request))
  return details(stored)
}

function sessionResponse(tab: Tab) {
  const doc = tab.document
  if (doc.type === "request")
    return { response: doc.response, tests: doc.testResults, cancelled: doc.requestCancelled }
  if (doc.type === "gql-request")
    return { response: gql().getTabMessageEvent(tab.id).value, tests: doc.testResults }
  throw new Error("Select a request tab")
}

async function send(tab: Tab, operationName?: string, scope?: RequestExecutionScope) {
  const doc = tab.document
  if (doc.type === "request") {
    const current = scope ? doc.request : requestForSave(doc)
    if (!current.endpoint.trim()) throw new Error("Missing request URL")
    if (doc.cancelFunction) throw new Error("Request is already running")
    // 可见标签使用当前输入，独立执行仍取传入请求，记录执行前的请求以供保存配对示例。
    doc.sentRequest = cloneDeep({ ...current, responses: {} })
    await runRESTRequest(doc, { scope, isolatedEnvs: !!scope, input: doc.sentRequest })
  } else if (doc.type === "gql-request") {
    const request = cloneDeep(scope ? doc.request : requestForSave(doc))
    const op = getOperationAST(parse(request.query), operationName)
    if (!op) throw new Error("Select a GraphQL operation")
    if (scope && op.operation === "subscription")
      throw new Error("Use a visible GraphQL tab for subscriptions")
    doc.sentRequest = cloneDeep({ ...request, responses: {} })
    const inherited = doc.inheritedProperties
    await gql().runTabGQLOperation(tab.id, {
      url: request.url,
      request,
      name: request.name,
      query: request.query,
      variables: request.variables,
      operationName: op.name?.value,
      operationType: op.operation,
      inheritedHeaders: inherited?.headers.map((row) => row.inheritedHeader) ?? [],
      inheritedVariables: inherited?.variables,
      inheritedScripts: inherited?.scripts,
      inheritedAuth: inherited?.auth?.inheritedAuth as HoppGQLAuth | undefined,
      isolatedEnvs: !!scope,
      scope,
      onTests: (results) => {
        doc.testResults = results
      },
    })
  } else throw new Error("Select a request tab")
  return serializeWorkbenchResult(sessionResponse(tab))
}

// The desktop runner uses the same request document as the editor, but the
// document and variable snapshot belong to one task and never enter its tab store.
function runBackgroundRequest(p: ActionCall["params"]) {
  const envs = z
    .object({
      global: EnvironmentVariable.array(),
      selected: EnvironmentVariable.array(),
      temp: EnvironmentVariable.array().default([]),
    })
    .parse(p.envs)
  const environment = emptyInitialEnvironmentState()
  environment.initialEnvs = cloneDeep(envs)
  environment.initialGlobalEnvs = envs.global
  environment.initialSelectedEnvs = envs.selected
  environment.initialEnvsForComparison = envs
  const id = uuid()
  const parent = { parentID: id, parentName: "" }
  const inheritedProperties = {
    auth: { ...parent, inheritedAuth: { authType: "none" as const, authActive: false } },
    headers: [],
    scripts: Array.from({ length: Math.max(p.ancestorPre.length, p.ancestorPost.length) }, (_, index) => ({
      ...parent,
      preRequestScript: p.ancestorPre[index] ?? "",
      testScript: p.ancestorPost[index] ?? "",
    })),
    variables: [{ ...parent, inheritedVariables: EnvironmentVariable.array().parse(p.variables) }],
  }
  const draft = cloneDeep(p.draft)
  if (draft.body) draft.body = decodeBody(draft.body)
  const document: HoppTabDocument =
    "endpoint" in draft
      ? {
          type: "request",
          request: HoppRESTRequest.parse({ ...getDefaultRESTRequest(), ...draft }),
          isDirty: false,
          inheritedProperties,
        }
      : {
          type: "gql-request",
          request: HoppGQLRequest.parse({ ...getDefaultGQLRequest(), ...draft }),
          isDirty: false,
          inheritedProperties,
        }
  return startRequest({ id, document }, p.operationName, {
    environment,
    onUpdate(values) {
      environment.initialEnvs = { ...values, temp: [] }
    },
  })
}

function startRequest(tab: Tab, operationName?: string, scope?: RequestExecutionScope) {
  const doc = tab.document
  const taskId = (scope ? "http:" : "request:") + uuid()
  const job: RequestJob = {
    tabId: tab.id,
    status: "running",
    cancel: () => {
      if (doc.type === "request") doc.cancelFunction?.()
      else gql().disconnectTab(tab.id)
    },
  }
  const task = send(tab, operationName, scope)
    .then((result) => {
      job.result = scope ? { ...result, envs: scope.environment.initialEnvs } : result
      if (job.status !== "running") return
      if (result.cancelled) job.status = "cancelled"
      else if (
        ["network_fail", "script_fail", "error"].includes(result.response?.type) ||
        result.tests?.scriptError
      )
        job.status = "failed"
      else job.status = "completed"
    })
    .catch((error) => {
      if (job.status !== "cancelled") job.status = "failed"
      job.error = String(error)
    })
    .finally(() => {
      if (scope && doc.type === "gql-request") gql().cleanupTab(tab.id)
    })
  track(taskId, job, task)
  return scope ? { taskId, sessionId, status: job.status } : { taskId, sessionId, tabId: tab.id }
}

async function socketAction({ action, params: p }: ActionCall) {
  const tabs = getService(WorkspaceTabsService)
  if (action === "websocket.connect" && !p.tabId) {
    if (!p.url || !["ws:", "wss:"].includes(new URL(p.url).protocol)) throw new Error("Invalid WebSocket URL")
    await tabs.openWebSocketTab({
      endpoint: p.url,
      protocols: (p.protocols ?? []).map((value: string) => ({ value, active: true })),
    })
  }
  const id = p.id ?? p.tabId ?? tabs.currentTabID.value
  await tabs.ensureTabLoaded(id)
  const doc = tabs.getTabRef(id).value.document
  if (doc.type !== "websocket") throw new Error("Select a WebSocket tab")
  const connection = socketForDocument(doc)
  if (action === "websocket.connect") {
    if (connection.connectionState$.value !== "DISCONNECTED") throw new Error("Already connected")
    const url = p.url ?? doc.request.endpoint
    if (!["ws:", "wss:"].includes(new URL(url).protocol)) throw new Error("Invalid WebSocket URL")
    doc.request.endpoint = url
    if (p.protocols) doc.request.protocols = p.protocols.map((value: string) => ({ value, active: true }))
    connection.connect(
      url,
      doc.request.protocols.filter((row) => row.active && row.value).map((row) => row.value)
    )
  }
  if (action === "websocket.send") {
    if (connection.connectionState$.value !== "CONNECTED") throw new Error("Socket is not open")
    connection.sendMessage({ message: p.message, eventName: "" })
  }
  if (action === "websocket.disconnect") connection.disconnect()
  const events = await Promise.all(
    connection.events.map(async (event) => {
      const data: unknown = "message" in event ? event.message : undefined
      return data instanceof Blob
        ? { ...event, message: { base64: base64(await data.arrayBuffer()) } }
        : event
    })
  )
  return { id, status: connection.connectionState$.value, events }
}

export async function executeSessionAction(call: ActionCall): Promise<unknown> {
  const { action, params: p } = call
  if (call.sessionId && call.sessionId !== sessionId) throw new Error("Workspace session changed")
  if (action === "request.run") return runBackgroundRequest(p)
  if (action === "request.run_status" || action === "request.run_cancel") {
    const job = jobs.get(p.taskId)
    if (!job || !p.taskId.startsWith("http:")) throw new Error("Unknown background request")
    if (action === "request.run_cancel" && job.status === "running") {
      job.status = "cancelled"
      job.cancel?.()
    }
    return serializeWorkbenchResult({
      taskId: p.taskId,
      status: job.status,
      result: job.result,
      error: job.error,
    })
  }
  if (import.meta.env.VITE_WORKBENCH_WEB) await getService(InitializationService).waitForRequestContext()
  if (
    action.startsWith("collection.") ||
    ["request.duplicate", "request.move", "request.reorder"].includes(action)
  )
    return (await import("./workbench-collection-actions")).editCollectionTree(call)
  if (action === "history.recording") {
    const { setHistoryRecording } = await import("./workbench-history-recording")
    const { applySetting } = await import("~/newstore/settings")
    await setHistoryRecording(p.enabled, (value) => applySetting("RECORD_HISTORY", value))
    return { enabled: p.enabled }
  }
  if (action.startsWith("preferences.")) {
    const { settingsStore, bulkApplySettings } = await import("~/newstore/settings")
    if (action === "preferences.update") {
      const { SETTINGS_SCHEMA } = await import("~/services/persistence/validation-schemas")
      const settings = SETTINGS_SCHEMA.extend({
        AI_REQUEST_NAMING_STYLE: z.enum([
          "DESCRIPTIVE_WITH_SPACES",
          "camelCase",
          "snake_case",
          "PascalCase",
          "CUSTOM",
        ]),
      })
        .partial()
        .strict()
        .parse(p.data)
      bulkApplySettings(settings)
    }
    return cloneDeep(settingsStore.value)
  }
  if (action.startsWith("data_sync.local")) {
    const { loadSyncState, syncState, syncBusy, saveSyncState, prepareSync, commitSync } =
      await import("./data-sync/engine")
    await loadSyncState()
    if (action === "data_sync.local") return cloneDeep(syncState.value)
    if (syncBusy.value) throw new Error("Sync busy")
    syncBusy.value = true
    try {
      if (action === "data_sync.local_settings") {
        syncPreview = undefined
        await saveSyncState(p.data)
        return cloneDeep(syncState.value)
      }
      if (action === "data_sync.local_preview") {
        const preview = await prepareSync(cloneDeep(syncState.value))
        syncPreview = { id: uuid(), preview }
        return { id: syncPreview.id, rows: preview.rows }
      }
      if (!syncPreview || syncPreview.id !== p.id) throw new Error("Sync preview expired")
      const preview = cloneDeep(syncPreview.preview)
      for (const { id, choice } of p.choices) {
        const row = preview.rows.find((r) => r.id === id)
        if (!row) throw new Error("Unknown sync item")
        row.choice = choice
      }
      syncPreview = undefined
      await commitSync(cloneDeep(syncState.value), preview)
      return syncState.value
    } finally {
      syncBusy.value = false
    }
  }
  if (action === "data_sync.export" || action === "data_sync.apply") {
    const { snapshot, importEntries } = await import("./data-sync/workspace")
    const local = await snapshot(true, true, p.includeCapture ?? true,undefined,p.tableOptions)
    if (action === "data_sync.export") return local
    const { EntrySchema } = await import("./data-sync/model")
    const entries = EntrySchema.array().parse(p.entries)
    await importEntries(entries, local, p.dryRun)
    return { count: entries.length, dryRun: !!p.dryRun }
  }
  if (action.startsWith("websocket.")) return socketAction(call)
  if (action.startsWith("cookie.")) {
    const jar = getService(CookieJarService)
    await jar.whenReady()
    if (action === "cookie.upsert") await jar.upsertCookies(CookieSchema.array().parse(p.cookies))
    if (action === "cookie.delete") await jar.deleteCookies(p.cookies)
    return Object.fromEntries(jar.cookieJar.value)
  }
  if (action === "script.execute") {
    const request = HoppRESTRequest.parse({ ...getDefaultRESTRequest(), ...p.request })
    if (p.stage === "before")
      return delegatePreRequestScriptRunner({ ...request, preRequestScript: p.script }, p.envs, null)
    if (!p.response) throw new Error("An after script needs a response")
    return runPostRequestScript(p.envs, { ...request, testScript: p.script }, p.response, null)
  }

  const tabs = getService(WorkspaceTabsService)
  switch (action) {
    case "workspace.get":
    case "tab.list":
      return state(tabs)
    case "workspace.navigate": {
      const path = p.path
      if (!workbenchRouter || !workbenchNavigationItems.some((item) => item.to === path))
        throw new Error("Unknown workbench route")
      await workbenchRouter.push(path)
      return state(tabs)
    }
    case "environment.values":
    case "environment.set_values": {
      const global = p.id === "Global"
      const env = captureInitialEnvironmentState(global ? "" : p.id)
      if (!global && env.initialEnvID !== p.id) throw new Error("Unknown environment")
      const variables = global ? env.initialEnvs.global : env.initialEnvs.selected
      if (action === "environment.set_values") {
        const parsed = EnvironmentVariable.array().parse(p.variables)
        if (
          parsed.length !== variables.length ||
          parsed.some((v, i) => variables[i].key !== v.key || v.secret !== variables[i].secret)
        )
          throw new Error("Variable definitions changed. Reload the environment first")
        if (parsed.some((v, i) => !v.secret && v.initialValue !== variables[i].initialValue))
          throw new Error("Use environment.update to change shared initial values")
        const { populateLocalStoresFromVariables } = await import("./clientLocalVariables")
        populateLocalStoresFromVariables(p.id, parsed)
        const actual = captureInitialEnvironmentState(global ? "" : p.id).initialEnvs
        return { id: p.id, variables: global ? actual.global : actual.selected }
      }
      return { id: p.id, variables }
    }
    case "environment.current":
      return captureInitialEnvironmentState().initialEnvs
    case "environment.switch": {
      const index = getLocalIndexByEnvironmentID(p.environmentId)
      if (p.environmentId && index === null) throw new Error("Environment does not exist")
      setSelectedEnvironmentIndex(index === null ? { type: "NO_ENV_SELECTED" } : { type: "MY_ENV", index })
      return state(tabs)
    }
    case "history.restore":
    case "capture.open": {
      let draft: Draft | undefined
      if (action === "history.restore") {
        if (import.meta.env.VITE_WORKBENCH_NATIVE) {
          const { nativeHistory } = await import("./native-workbench-history")
          const { items } = await nativeHistory<{ items: { entry: { request: Draft } }[] }>({
            type: "mcp_entries",
            id: p.id,
            offset: 0,
            limit: 1,
          })
          draft = items[0]?.entry.request
        } else draft = (await (await import("./workbench-history-results")).readWebHistoryEntry(p.id)).request
      } else {
        const { captureToRequest, captureControl } = await import("./workbench-capture")
        const entry = await mcpCaptureRecord(p.session, p.id, captureControl)
        draft = captureToRequest(entry as import("./workbench-capture").CaptureEntry)
      }
      if (!draft) throw new Error("Request unavailable or incomplete")
      const tab = tabs.createNewTab(
        "endpoint" in draft
          ? { type: "request", request: cloneDeep(draft), isDirty: true }
          : { type: "gql-request", request: cloneDeep(draft), isDirty: true }
      )
      return details(tab)
    }
    case "request_cases.run": {
      const { request, location } = await savedRequest(p.requestId)
      if (!("endpoint" in request)) throw new Error("Cases require an HTTP request")
      const { useWorkbenchRequestCases } = await import("~/composables/workbenchRequestCases")
      const { executeRequestCase } = await import("./request-cases/execute")
      const { KernelInterceptorService } = await import("~/services/kernel-interceptor.service")
      const list = await useWorkbenchRequestCases().loadRequest(
        import.meta.env.VITE_WORKBENCH_NATIVE ? (request._ref_id ?? p.requestId) : p.requestId
      )
      const entries = list.filter((item) => !p.caseId || item.id === p.caseId)
      if (!entries.length) throw new Error("No matching cases")
      const inherited = cascadeParentCollectionForProperties(location.folderPath, "rest", true)
      const controller = new AbortController()
      const taskId = "request:" + uuid()
      const results: unknown[] = []
      const job: RequestJob = {
        tabId: "",
        status: "running",
        result: results,
        cancel: () => controller.abort(),
      }
      track(
        taskId,
        job,
        (async () => {
          for (const entry of entries) {
            controller.signal.throwIfAborted()
            const result = await executeRequestCase(
              request,
              cloneDeep(entry),
              inherited,
              getService(KernelInterceptorService),
              controller.signal
            )
            results.push({ id: entry.id, result })
          }
          job.status = "completed"
        })().catch((error) => {
          job.status = controller.signal.aborted ? "cancelled" : "failed"
          job.error = String(error)
        })
      )
      return { taskId, sessionId }
    }
    case "tab.open":
      return open(tabs, p)
    case "tab.reopen":
      if (!tabs.reopenClosedTab()) throw new Error("No closed tab")
      return state(tabs)
  }

  const running = p.taskId ? jobs.get(p.taskId) : undefined
  if (p.taskId && (!running || !p.taskId.startsWith("request:"))) throw new Error("Task not found")
  if (action === "request.status") return serializeWorkbenchResult(running)
  if (action === "request.cancel" && running && running.status !== "running")
    return serializeWorkbenchResult(running)
  if (action === "request.cancel" && running?.cancel) {
    if (running.status === "running") {
      running.cancel()
      running.status = "cancelled"
    }
    return serializeWorkbenchResult(running)
  }
  const tabId = running?.tabId ?? p.tabId ?? tabs.currentTabID.value
  await tabs.ensureTabLoaded(tabId)
  const tab = tabs.getTabRef(tabId).value
  const doc = tab.document
  if (p.revision && (doc.type === "request" || doc.type === "gql-request")) {
    const snapshot = JSON.stringify(requestForSave<Draft>(doc))
    if (
      (await draftRevision(requestForSave<Draft>(doc))) !== p.revision ||
      snapshot !== JSON.stringify(requestForSave<Draft>(doc)) ||
      !tabsOf(tabs).some((row) => row.id === tabId)
    )
      throw new Error("Draft changed. Read the tab again.")
  }
  switch (action) {
    case "tab.get":
      return details(tab)
    case "tab.select":
      tabs.setActiveTab(tabId)
      return state(tabs)
    case "tab.close":
      if (doc.isDirty && !p.discard)
        throw new Error("Unsaved changes. Save or explicitly discard this draft.")
      if (doc.type === "websocket") socketForDocument(doc).disconnect()
      if (doc.type === "gql-request") gql().cleanupTab(tabId)
      if (!tabs.closeTab(tabId)) throw new Error("Could not close tab")
      return state(tabs)
    case "tab.move": {
      const list = tabsOf(tabs)
      if (p.index >= list.length) throw new Error("Invalid tab position")
      tabs.updateTabOrdering(
        list.findIndex((row) => row.id === tabId),
        p.index
      )
      return state(tabs)
    }
    case "tab.protocol": {
      if (tabs.currentTabID.value !== tabId)
        throw new Error("Select the target tab before switching protocols")
      const { switchActiveTabToGQL, switchActiveTabToREST, switchActiveTabToWebSocket } =
        await import("./tab/protocol-switch")
      const { ScrollService } = await import("~/services/scroll.service")
      const change =
        p.protocol === "rest"
          ? switchActiveTabToREST
          : p.protocol === "graphql"
            ? switchActiveTabToGQL
            : switchActiveTabToWebSocket
      if (!change({ tabs, gqlTabConn: gql(), scrollService: getService(ScrollService) }))
        throw new Error("Protocol switch unavailable")
      return details(tab)
    }
    case "response.clear":
      if (doc.type === "request") doc.response = null
      else if (doc.type === "gql-request") gql().getTabMessageEvent(tabId).value = "reset"
      else throw new Error("Select a request tab")
      doc.testResults = undefined
      return { tabId, cleared: true }
    case "request.codegen": {
      if (doc.type !== "request") throw new Error("Select a REST tab")
      const { CodegenDefinitions } = await import("./new-codegen")
      if (!p.language) return CodegenDefinitions.map(({ name, caption }) => ({ name, caption }))
      const generator = CodegenDefinitions.find((row) => row.name === p.language)
      if (!generator) throw new Error("Unknown code generator")
      const { generateRequestCode } = await import("./new-codegen/request")
      const result = await generateRequestCode(doc, generator.name)
      if (result._tag === "None") throw new Error("Cannot generate request code")
      return { code: result.value }
    }
    case "response.get":
      return serializeWorkbenchResult(sessionResponse(tab))
    case "response.copy":
    case "response.search": {
      const { response } = serializeWorkbenchResult(sessionResponse(tab))
      if (!response) throw new Error("No response")
      const body = response.body?.text ?? response.data ?? response
      const text = typeof body === "string" ? body : JSON.stringify(body, null, 2)
      if (action === "response.copy") return { text }
      const matches = (value: string) =>
        p.caseSensitive ? value.includes(p.query) : value.toLowerCase().includes(p.query.toLowerCase())
      return {
        headers: response.headers?.filter?.((row: unknown) => matches(JSON.stringify(row))),
        lines: text
          .split("\n")
          .map((line: string, index: number) => ({ line, index }))
          .filter((row: { line: string }) => matches(row.line)),
      }
    }
    case "response.select": {
      if (doc.type !== "request" && doc.type !== "gql-request") throw new Error("Select a request tab")
      if (
        doc.type === "gql-request"
          ? !["response", "results", "console"].includes(p.panel)
          : p.panel === "response"
      )
        throw new Error("Unsupported panel")
      doc.responseTabPreference = p.panel
      return { tabId, panel: p.panel }
    }
    case "request.cancel":
      if (running && running.status !== "running") return running
      if (doc.type === "request" && doc.cancelFunction) doc.cancelFunction()
      else if (doc.type === "gql-request") gql().disconnectTab(tabId)
      else throw new Error("No running request")
      for (const job of jobs.values())
        if (job.tabId === tabId && job.status === "running") job.status = "cancelled"
      return { tabId, status: "cancelled" }
  }
  if (doc.type !== "request" && doc.type !== "gql-request") throw new Error("Select a request tab")
  if (action === "graphql.schema") {
    if (doc.type !== "gql-request") throw new Error("Select a GraphQL tab")
    const inherited = doc.inheritedProperties
    await gql().connectTab(
      tabId,
      {
        url: requestForSave(doc).url,
        request: cloneDeep(requestForSave(doc)),
        inheritedHeaders: inherited?.headers.map((row) => row.inheritedHeader) ?? [],
        inheritedVariables: inherited?.variables,
        inheritedAuth: inherited?.auth?.inheritedAuth as HoppGQLAuth | undefined,
      },
      true
    )
    const state = gql().getTabConnectionState(tabId)
    if (!state.schema) throw new Error(String(state.error ?? "GraphQL schema unavailable"))
    return { tabId, schema: printSchema(state.schema) }
  }
  if (action === "request.send") {
    if ([...jobs.values()].some((job) => job.tabId === tab.id && job.status === "running"))
      throw new Error("Request already running")
    return startRequest(tab, p.operationName)
  }
  if (action === "response.save") {
    if (["__proto__", "constructor", "prototype"].includes(p.name)) throw new Error("Invalid example name")
    const { makeRESTResponseExample, makeGQLResponseExample } = await import("./tab/saved-response")
    if (doc.type === "request") {
      if (!doc.response || !["success", "fail"].includes(doc.response.type) || !("body" in doc.response))
        throw new Error("No response to save")
      doc.request.responses[p.name] = makeRESTResponseExample(p.name, doc.response, doc.sentRequest ?? doc.request)
    } else {
      const event = gql().getTabMessageEvent(tabId).value
      if (!event || event === "reset" || event.type !== "response") throw new Error("No response to save")
      doc.request.responses[p.name] = makeGQLResponseExample(p.name, doc.sentRequest ?? doc.request, event)
    }
    doc.isDirty = true
    return details(tab)
  }
  if (action === "tab.duplicate") {
    const duplicate = tabs.createNewTab(
      doc.type === "request"
        ? { type: "request", request: cloneDeep(requestForSave(doc)), isDirty: true }
        : { type: "gql-request", request: cloneDeep(requestForSave(doc)), isDirty: true }
    )
    return details(duplicate)
  }
  if (action === "tab.save") {
    const target = p.collectionId && remoteCollectionLocation({ id: p.collectionId, _ref_id: p.collectionId })
    if (p.collectionId && !target) throw new Error("Collection not found")
    const draft = cloneDeep(requestForSave<Draft>(doc))
    if (target) {
      delete draft.id
      draft._ref_id = generateUniqueRefId("req")
      const requestIndex = saveRESTRequestAs(target.path, draft)
      doc.saveContext = {
        originLocation: "user-collection",
        folderPath: target.path,
        requestIndex,
        requestRefID: draft._ref_id,
      }
      doc.request = draft
    } else {
      const id = doc.request.id ?? doc.request._ref_id
      if (!id || !doc.saveContext) throw new Error("Supply collectionId to save a new draft")
      const { request, location } = await savedRequest(id)
      const baseline = baselines.get(doc)
      if (baseline && baseline !== JSON.stringify(request))
        throw new Error("Saved request changed. Reload before saving.")
      if (p.revision !== (await draftRevision(requestForSave<Draft>(doc)))) throw new Error("Draft changed while saving")
      editRESTRequest(location.folderPath, location.requestIndex, draft)
      doc.request = draft
    }
    baselines.set(doc, JSON.stringify(draft))
    doc.isDirty = false
    return details(tab)
  }
  const edits = history.get(doc) ?? { undo: [], redo: [] }
  history.set(doc, edits)
  if (action === "tab.import_curl") {
    if (doc.type !== "request") throw new Error("Select a REST tab")
    const { parseCurlToHoppRESTReq } = await import("./curl")
    const { mergeCurlRequest } = await import("./curl/merge-request")
    if ((await draftRevision(requestForSave<Draft>(doc))) !== p.revision) throw new Error("Draft changed")
    const request = mergeCurlRequest(requestForSave(doc), parseCurlToHoppRESTReq(p.command))
    edits.undo.push(cloneDeep(requestForSave<Draft>(doc)))
    edits.redo.length = 0
    doc.request = request
  } else if (action === "tab.undo" || action === "tab.redo") {
    const undo = action === "tab.undo"
    const entry = (undo ? edits.undo : edits.redo).pop()
    if (!entry) throw new Error("No previous edit")
    ;(undo ? edits.redo : edits.undo).push(cloneDeep(requestForSave<Draft>(doc)))
    doc.request = entry
  } else {
    const patch = { ...p.data }
    if (action === "tab.format") {
      if (doc.type === "request")
        patch.body = {
          ...requestForSave(doc).body,
          body: JSON.stringify(JSON.parse(String(requestForSave(doc).body.body)), null, 2),
        }
      else patch.variables = JSON.stringify(JSON.parse(requestForSave(doc).variables || "{}"), null, 2)
    } else if (action !== "tab.update") throw new Error("Unsupported workspace action")
    if ("id" in patch || "_ref_id" in patch) throw new Error("Request identity cannot be modified")
    if (patch.body) patch.body = decodeBody(patch.body)
    const value = { ...requestForSave<Draft>(doc), ...patch }
    const next = doc.type === "request" ? HoppRESTRequest.parse(value) : HoppGQLRequest.parse(value)
    edits.undo.push(cloneDeep(requestForSave<Draft>(doc)))
    edits.redo.length = 0
    doc.request = next
  }
  // 编辑、撤销和重做后保持当前调试输入与刚返回的版本一致。
  if (doc.debugRequest && (doc.requestModePreference ?? "debug") === "debug")
    doc.debugRequest = cloneDeep({...doc.request,responses:{},description:null})
  doc.isDirty = true
  return details(tab)
}
