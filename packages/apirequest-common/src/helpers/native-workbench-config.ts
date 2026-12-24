import { localPlanSelection } from "./request-cases/selection"
import { visibleFieldNotes } from "./visible-field-notes"
import { appendLocalRevision, historyHTML, localRevisions, writeRevision, removeRevision } from "./native-publication-history"
import { v4 as uuidV4 } from "uuid"
import {
  AutomationConfigSchema,
  resolveSelection,
  type AutomationConfig,
  type CaseMap,
  fillPublicationValues,
  designSnapshot,
  namedExamples,
  Environment,
  generateUniqueRefId,
  getDefaultGQLRequest,
  HoppCollection,
  HoppGQLRequest,
  HoppRESTRequest,
  makeCollection,
  publicationCatalog,
  readPublicationOptions,
  type RevisionInfo,
  publicationDisplayRoot,
  publicationID,
  publicationCollectionID,
  publicationRequests,
  publicationRoot,
  publicationDefaults,
  publicationVariables,
  readPublicationVariableSettings,
  selectPublicationRequests,
  type PublicationDetails,
  type PublicationInput,
  type EnvironmentVariable,
} from "@apirequest/data"
import { z } from "zod"
import { Store } from "~/kernel/store"
import {
  populateLocalStoresFromVariables,
  stripClientLocalValuesForWire,
} from "~/helpers/clientLocalVariables"
import { getService } from "~/modules/dioc"
import { CurrentValueService } from "~/services/current-environment-value.service"
import { LOAD_TEST_LIMITS } from "~/helpers/load-test/runner"
import { getDefaultRESTRequest } from "~/helpers/rest/default"
import { restCollectionStore, setRESTCollections } from "~/newstore/collections"
import {
  deleteEnvironment,
  setGlobalEnvVariables,
  environmentsStore,
  updateEnvironment,
  appendEnvironments,
} from "~/newstore/environments"
import { STORE_KEYS, STORE_NAMESPACE } from "~/services/persistence"

type Config = Record<string, unknown> & { id: string }
type Mutation = "create" | "update" | "delete"
export const domains = z.enum([
  "collection",
  "request",
  "environment",
  "documentation",
  "automation",
  "load_test",
  "websocket",
])
export type Domain = z.infer<typeof domains>
type Entity = { id: string; data: Config }
type Change = {
  entity: Domain
  operation: Mutation
  id: string
  data?: unknown
}
type WorkbenchRequest = HoppRESTRequest | HoppGQLRequest

const text = z.string().trim().min(1)
const reference = z.string().min(1).max(256)
const variable = z
  .object({
    key: text,
    initialValue: z.string().default(""),
    currentValue: z.string().default(""),
    secret: z.boolean().default(false),
  })
  .strict()
const header = z
  .object({
    key: text,
    value: z.string(),
    active: z.boolean().default(true),
    description: z.string().default(""),
  })
  .strict()
const count = (key: keyof typeof LOAD_TEST_LIMITS) =>
  z.number().int().positive().safe().refine(n =>
    (key !== "durationSeconds" || Number.isSafeInteger(n * 1000)) &&
    (!LOAD_TEST_LIMITS[key] || n <= LOAD_TEST_LIMITS[key])
  )
const shape = {
  collection: z
    .object({
      name: text,
      parentID: reference.optional(),
      description: z.string().nullable().optional(),
      headers: z.array(header).optional(),
      variables:z.array(variable).optional(),
      auth:z.record(z.unknown()).optional(),
      preRequestScript:z.string().optional(),
      testScript:z.string().optional(),
    })
    .strict(),
  request: z
    .object({
      name: text,
      collectionID: reference.optional(),
      protocol: z.enum(["rest", "graphql"]).optional(),
      endpoint: text.optional(),
      method: z
        .string()
        .regex(/^[A-Z-]+$/)
        .optional(),
      url: text.optional(),
      query: z.string().optional(),
      variables: z.string().optional(),
      headers: z.array(header).optional(),
      body: z.unknown().optional(),
      auth: z.unknown().optional(),
      params: z.array(header).optional(),
      requestVariables:z.array(z.unknown()).optional(),
      responses:z.record(z.unknown()).optional(),
      curlOptions:z.record(z.unknown()).optional(),
      queryEncoding:z.unknown().optional(),
      preRequestScript: z.string().optional(),
      testScript: z.string().optional(),
      description: z.string().nullable().optional(),
    })
    .strict(),
  environment: z
    .object({ name: text, variables: z.array(variable).optional() })
    .strict(),
  documentation: z
    .object({
      title: text,
      collectionID: reference,
      environmentID: reference.nullable().optional(),
    })
    .strict(),
  automation: z
    .object({
      name: text,
      collectionID: reference,
      requestID: reference.optional(),
      environmentID: reference.optional(),
      config: AutomationConfigSchema.partial().optional(),
    })
    .strict(),
  load_test: z
    .object({
      name: text,
      requestID: reference,
      environmentID: reference.optional(),
      config: z
        .object({
          mode: z.enum(["requests", "duration"]),
          concurrency: count("concurrency"),
          requests: count("requests"),
          durationSeconds: count("durationSeconds"),
          timeoutMs: count("timeoutMs"),
        })
        .partial()
        .strict()
        .optional(),
    })
    .strict(),
  websocket: z
    .object({
      name: text,
      url: z
        .string()
        .url()
        .regex(/^wss?:\/\//i),
      protocols: z.array(z.string()).optional(),
    })
    .strict(),
}

function key(entity: Domain) {
  return `workbench-native-config.${entity}`
}

export async function readLocal<T>(key: string) {
  const result = await Store.get<T>(STORE_NAMESPACE, key)
  if (result._tag === "Left") throw new Error(result.left.message)
  return result.right
}

export async function writeLocal(key: string, value: unknown) {
  const result = await Store.set(STORE_NAMESPACE, key, value)
  if (result._tag === "Left") throw new Error(result.left.message)
}

const uid = (value: { id?: string; _ref_id?: string }) =>
  value.id ?? value._ref_id
function scanTree(
  folders: HoppCollection[],
  visit: (folder: HoppCollection, parent?: HoppCollection) => void,
  parent?: HoppCollection
) {
  for (const folder of folders) {
    visit(folder, parent)
    scanTree(folder.folders, visit, folder)
  }
}

function findFolder(folders: HoppCollection[], id: string) {
  let found: HoppCollection | undefined
  scanTree(folders, (folder) => {
    if (uid(folder) === id) found = folder
  })
  if (!found) throw new Error("Collection does not exist")
  return found
}

function activeTree() {
  return restCollectionStore.value.state
}

// Merge per-device values only for authorized reads. Do not write them back
// into the shared configuration or the local mutation baseline.
function localVariables(id: string, variables: EnvironmentVariable[]) {
  const current = getService(CurrentValueService)
  return variables.map((variable, index) => {
    const saved = current.getEnvironmentVariable(id, index)
    return saved?.key === variable.key
      ? { ...variable, currentValue: saved.currentValue }
      : variable
  })
}

async function planIndex() {
  return localPlanSelection(activeTree(), (await readLocal<CaseMap>("workbench.request-cases")) ?? {})
}

export async function configurations(
  entity: Domain,
  read?: { includeRequests: boolean }
): Promise<Entity[]> {
  if (entity === "collection" || entity === "request") {
    const result: Entity[] = []
    scanTree(activeTree(), (folder, parent) => {
      const id = uid(folder)
      if (!id) return
      if (entity === "collection") {
        const { folders, requests, ...properties } = folder
        result.push({
          id,
          data: {
            ...properties,
            id,
            parentID: parent && uid(parent),
            ...(read && { variables: localVariables(folder._ref_id ?? id, folder.variables ?? []) }),
            folders: read ? folders.map(({ folders, requests, ...child }) => ({
              ...child,
              variables: localVariables(child._ref_id ?? child.id ?? "", child.variables ?? []),
              folders: folders.length,
              requests: requests.length,
            })) : folders.length,
            requests: read?.includeRequests ? requests : requests.length,
          },
        })
      } else {
        for (const request of folder.requests) {
          const requestID = uid(request)
          if (requestID)
            result.push({
              id: requestID,
              data: {
                ...request,
                id: requestID,
                collectionID: id,
                protocol: "url" in request ? "graphql" : "rest",
              },
            })
        }
      }
    })
    return result
  }
  if (entity === "environment") {
    const { environments, globals } = environmentsStore.value
    const entries: Entity[] = environments.map(environment => ({
      id: environment.id,
      data: read ? {
        ...environment,
        variables: localVariables(environment.id, environment.variables),
      } : environment,
    }))
    if (read) entries.push({
      id: "Global",
      data: { id: "Global", name: "Global", isGlobal: true, variables: localVariables("Global", globals.variables) },
    })
    return entries
  }
  const entries = (await readLocal<Config[]>(key(entity))) ?? []
  const resolve = entity === "automation" && entries.length ? await planIndex() : undefined
  return entries.map((data) => {
    const config = data.config as Partial<AutomationConfig> | undefined
    return {
      id: data.id,
      data: resolve && config?.followSelection ? { ...data, config: resolve(config) } : data,
    }
  })
}

export const nativeGuide = {
  workflow:
    "Query by stable ID and propose an explicit patch within the token's permissions. All authorized writes follow the owner approval policy.",
  fieldGuide: {
    request: "Full saved REST or GraphQL request, including headers, params, requestVariables, body, scripts, responses with originalRequest, curlOptions, queryEncoding and GraphQL auth.",
    collection: "Directory properties, variables, headers, scripts and immediate children. Request content requires request access.",
    environment: "Variables include initialValue, currentValue and secret. Global accepts variable updates.",
    documentation: "Saved document, publicationHTML, publication, options and revision contents when published.",
  },
  fields: Object.fromEntries(
    domains.options.map((entity) => [entity, Object.keys(shape[entity].shape)])
  ),
  examples: {
    collection: { name: "Demo API" },
    request: {
      name: "Get users",
      collectionID: "<collection ID>",
      protocol: "rest",
      method: "GET",
      endpoint: "https://example.com/users",
    },
    environment: {
      name: "Local",
      variables: [{ key: "baseURL", initialValue: "http://127.0.0.1:8080" }],
    },
    documentation: {
      title: "API documentation",
      collectionID: "<collection ID>",
    },
    automation: {
      name: "Smoke tests",
      collectionID: "<collection ID>",
      config: { iterations: 2 },
    },
    load_test: {
      name: "Latency test",
      requestID: "<REST request ID>",
      config: { mode: "requests", requests: 20, concurrency: 2 },
    },
    websocket: { name: "Local WS", url: "ws://127.0.0.1:8080" },
  },
}

export function newConfigID(entity: Domain) {
  return entity === "collection"
    ? generateUniqueRefId("coll")
    : entity === "request"
      ? generateUniqueRefId("req")
      : uuidV4()
}

export function validatePortablePlan(
  entity: "automation" | "load_test" | "websocket",
  input: Record<string, unknown>
) {
  const { id: _id, revision: _revision, ...data } = input
  return shape[entity].parse(data)
}

function editableData(change: Change, before: Config | undefined) {
  const schema = shape[change.entity]
  const data = schema.partial().parse(change.data)
  const baseline = Object.fromEntries(
    Object.entries(before ?? {}).filter(([field]) =>
      Object.hasOwn(schema.shape, field)
    )
  )
  const merged: Record<string, unknown> = { ...baseline, ...data }
  if (change.entity === "environment" && !Object.hasOwn(data, "variables"))
    delete merged.variables
  if (
    "config" in data &&
    data.config &&
    typeof data.config === "object" &&
    baseline.config
  ) {
    merged.config = { ...Object(baseline.config), ...data.config }
  }
  return schema.parse(merged) as Record<string, unknown>
}

function requestValue(
  before: Config | undefined,
  after: Config
): WorkbenchRequest {
  const protocol = after.protocol ?? before?.protocol ?? "rest"
  const defaults =
    protocol === "graphql" ? getDefaultGQLRequest() : getDefaultRESTRequest()
  const {
    id,
    protocol: _protocol,
    collectionID: _collection,
    ...fields
  } = after
  const input = {
    ...defaults,
    ...before,
    ...fields,
    id: before?.id === before?._ref_id ? undefined : before?.id,
    _ref_id: before?._ref_id ?? id,
  }
  const result =
    protocol === "graphql"
      ? HoppGQLRequest.safeParse(input)
      : HoppRESTRequest.safeParse(input)
  if (!result.success) throw new Error("Invalid API request fields")
  return result.data
}

export async function prepareChange(change: Change, before?: Config): Promise<Config | undefined> {
  if (change.operation !== "create" && !before)
    throw new Error("Configuration does not exist")
  if (change.entity==="environment" && change.id==="Global") {
    const patch=z.object({variables:z.array(z.unknown())}).strict().parse(change.data)
    if (change.operation!=="update")
      throw new Error("Global only accepts variable updates")
    const environment=Environment.parse({id:"Global",name:"Global",variables:patch.variables})
    return {...environment,isGlobal:true}
  }
  if (change.operation === "delete") return undefined
  const data = editableData(change, before)
  if (change.entity === "request") {
    if (before && data.protocol !== before.protocol)
      throw new Error("The request protocol cannot change")
    if (typeof data.collectionID !== "string")
      throw new Error("A request requires a collectionID")
    findFolder(activeTree(), data.collectionID)
    if (before && data.collectionID !== before.collectionID)
      throw new Error("The request cannot move in an update")
    requestValue(before, { ...data, id: change.id })
  }
  if (change.entity === "collection" && data.parentID) {
    findFolder(activeTree(), String(data.parentID))
    if (before && data.parentID !== before.parentID)
      throw new Error("The collection cannot move in an update")
  }
  if (change.entity === "documentation" && before && data.collectionID !== before.collectionID)
    throw new Error("The published collection cannot change")
  if (["documentation", "automation"].includes(change.entity)) {
    findFolder(activeTree(), String(data.collectionID ?? before?.collectionID))
  }
  if (change.entity === "automation" && data.requestID) {
    const request = (await configurations("request")).find(
      ({ id }) => id === data.requestID
    )
    if (!request || request.data.collectionID !== data.collectionID)
      throw new Error("Request does not belong to the selected collection")
  }
  if (change.entity === "load_test") {
    const request = (await configurations("request")).find(
      ({ id }) => id === data.requestID
    )
    if (!request || request.data.protocol !== "rest")
      throw new Error("A load test requires an HTTP request")
  }
  if (
    data.environmentID &&
    !environmentsStore.value.environments.some(
      (env) => env.id === data.environmentID
    )
  ) {
    throw new Error("Environment does not exist")
  }
  return { ...data, id: change.id }
}

async function applyTree(
  change: Change,
  before: Config | undefined,
  after: Config | undefined
) {
  if (change.operation === "delete") {
    const { useWorkbenchRequestCases } = await import("~/composables/workbenchRequestCases")
    await useWorkbenchRequestCases().removeLocalTarget({
      kind: change.entity === "collection" ? "collection" : "request",
      id: change.id,
    })
    return
  }
  const tree: HoppCollection[] = JSON.parse(JSON.stringify(activeTree()))
  if (change.entity === "collection") {
    const parentID = before?.parentID ?? after?.parentID
    const container =
      typeof parentID === "string" ? findFolder(tree, parentID).folders : tree
    const index = container.findIndex((folder) => uid(folder) === change.id)
    if (after) {
      const collection =
        index >= 0
          ? container[index]
          : makeCollection({
              name: String(after.name),
              _ref_id: change.id,
              folders: [],
              requests: [],
              auth: { authType: "inherit", authActive: true },
              headers: [],
              variables: [],
              description: null,
              preRequestScript: "",
              testScript: "",
            })
      const { id: _id, parentID: _parent, ...fields } = after
      const parsed = HoppCollection.safeParse({ ...collection, ...fields })
      if (!parsed.success) throw new Error("Invalid collection fields")
      if (index < 0) container.push(parsed.data)
      else container[index] = parsed.data
    }
  } else {
    const folder = findFolder(
      tree,
      String(before?.collectionID ?? after?.collectionID)
    )
    const index = folder.requests.findIndex(
      (request) => uid(request) === change.id
    )
    if (after) {
      const value = requestValue(before, after)
      if (index < 0) folder.requests.push(value)
      else folder.requests[index] = value
    }
  }
  await writeLocal(STORE_KEYS.REST_COLLECTIONS, tree)
  setRESTCollections(tree)
}

function documentedEndpoint(request: HoppRESTRequest | HoppGQLRequest) {
  const endpoint = "url" in request ? request.url : request.endpoint
  return ("method" in request ? request.method : "GraphQL") + " " + endpoint
}

export async function publishedDocumentation(id: string, history = "") {
  const document = (await configurations("documentation")).find(
    (item) => item.id === id
  )
  if (!document) throw new Error("Documentation not found")
  if (history) return historyHTML(document.data, history)
  if (typeof document.data.publicationHTML === "string") {
    const html = document.data.publicationHTML
    return { html: readPublicationOptions(document.data.options).shareHistory
      ? html.replace("<nav>", `<a href="/docs/${encodeURIComponent(id)}/history">历史记录</a><nav>`) : html }
  }
  throw new Error("Documentation not found")
}

export const localPublicationCatalog = () =>
  publicationCatalog(publicationRoot(activeTree()))

export function localPublicationVariables(requestIDs: string[], environmentID?: string | null) {
  const tree = selectPublicationRequests(publicationRoot(activeTree()), requestIDs)
  const environment = environmentsStore.value.environments.find(({ id }) => id === environmentID)
  if (environmentID && !environment) throw new Error("Selected environment is not available in the workspace")
  return publicationDefaults(
    designSnapshot(tree), environment?.variables, environmentsStore.value.globals.variables
  ).variables
}

function escapeHTML(value: string) {
  return value.replace(/[&<>"']/g, (part) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[part]!)
}

type PublishedFolder = Pick<HoppCollection, "id" | "name" | "folders" | "requests"> & { headers?: HoppCollection["headers"] }

function renderPublication(tree: PublishedFolder, title: string) {
  const displayRoot = publicationDisplayRoot(tree)
  const anchor = (request: HoppRESTRequest | HoppGQLRequest) =>
    `doc-item-${publicationID(request)}`
  function navigation(folder: PublishedFolder): string {
    const requests = folder.requests.map((request) => {
      const href = escapeHTML(encodeURIComponent(anchor(request)))
      return `<li><a href="#${href}">${escapeHTML(request.name)}</a></li>`
    })
    const folders = folder.folders.map((child) =>
      `<li>${escapeHTML(child.name)}${navigation(child)}</li>`
    )
    return `<ul>${requests.join("")}${folders.join("")}</ul>`
  }
  function content(folder: PublishedFolder, parentHeaders: HoppCollection["headers"] = []): string {
    const inherited = parentHeaders.concat(folder.headers ?? [])
    const requests = folder.requests.map((request) => {
      // 发布树已完成替换，渲染时不再解析工作区变量。
      const rest = "endpoint" in request ? request : undefined
      const example = rest
        ? rest.method + " " + rest.endpoint
        : documentedEndpoint(request)
      const field = (label: string, text: string) => text
        ? `<div data-field="${label}"><strong>${label}</strong><pre>${escapeHTML(text)}</pre></div>` : ""
      const rows = (items: HoppRESTRequest["params"]) => items.filter(v => v.active && v.key)
        .map(v => v.key + ": " + v.value + (v.description ? "  " + v.description : "")).join("\n")
      const notes = visibleFieldNotes(request)
        .map(row => [row.area, row.key, row.description].join(" · ")).join("\n")
      const details = [
        field("字段说明", notes),
        field("继承请求头", rows(inherited)),
        field("请求头", rows(request.headers)),
        ...(rest ? [
          field("参数", rows(rest.params)),
          field("请求体", rest.body.body ? (typeof rest.body.body === "string" ? rest.body.body : JSON.stringify(rest.body.body, null, 2)) : ""),
        ] : "query" in request ? [field("查询", request.query), field("变量", request.variables)] : []),
        field("预期响应", namedExamples<(typeof request.responses)[string]>(request.responses).map(([name, response]) =>
          [
            [response.code ?? 200, response.status, response.name ?? name].filter(Boolean).join(" · "),
            ...response.headers.map(h => h.key + ": " + h.value),
            response.body,
          ].join("\n")
        ).join("\n\n")),
      ].join("")
      return `<article id="${escapeHTML(anchor(request))}">
        <h3>${escapeHTML(request.name)}</h3>
        <code>${escapeHTML(example)}</code>
        ${details}
        <p>${escapeHTML(request.description ?? "")}</p>
      </article>`
    })
    const folders = folder.folders.map((child) =>
      `<section data-folder-id="${escapeHTML(publicationID(child))}"><h2>${escapeHTML(child.name)}</h2>${content(child, inherited)}</section>`
    )
    return requests.join("") + folders.join("")
  }
  const name = escapeHTML(title)
  return `<!doctype html>
    <html><head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${name}</title>
      <style>
        body { max-width: 52rem; margin: 2rem auto; padding: 0 1rem; font: 100%/1.6 system-ui, sans-serif; }
        section section { padding-inline-start: 1rem; border-inline-start: 1px solid #bbb; }
        article { padding: .5rem 0 1rem; }
        article p, pre { white-space: pre-wrap; overflow-wrap: anywhere; }
        article div { margin-top: 1rem; }
        pre { padding: .75rem; background: #f5f6f8; border-radius: .35rem; }
        a, code, p { overflow-wrap: anywhere; }
        article:target { outline: 2px solid #888; outline-offset: .25rem; }
      </style>
    </head><body>
      <h1>${name}</h1>
      <nav>${navigation(displayRoot)}</nav>
      <main>${content(displayRoot)}</main>
    </body></html>`
}

export function localPublicationDetails(data: Config, url: string, includeVariables = false): PublicationDetails {
  const requests = (data.publication as PublicationDetails["requests"] | undefined) ?? []
  const environmentID = typeof data.environmentID === "string" ? data.environmentID : null
  let variables: PublicationDetails["variables"]
  if (includeVariables) {
    const scope = publicationRoot(activeTree())
    const available = new Set(publicationRequests(publicationCatalog(scope)).map(({ id }) => id))
    const requestIDs = requests.filter(({ id }) => available.has(id)).map(({ id }) => id)
    variables = requestIDs.length ? publicationVariables(
      designSnapshot(selectPublicationRequests(scope, requestIDs)), []
    ) : []
  }
  return {
    id: data.id,
    title: String(data.title),
    url,
    requestCount: data.publication ? requests.length : undefined,
    followFolderIDs: data.followFolderIDs as string[] | undefined,
    ...(data.publication ? { options: readPublicationOptions(data.options), revision: localRevisions(data).length } : {}),
    requests,
    environmentID,
    environmentName: typeof data.environmentName === "string" ? data.environmentName : null,
    variableSettings: readPublicationVariableSettings(data.variableSettings),
    ...(variables ? { variables } : {}),
  }
}

// 本地预览与写入使用同一份 HTML 生成逻辑，预览不分配发布 ID 和修订号。
function localSnapshot(source: PublishedFolder, environmentID: string | null | undefined, settings: PublicationInput["variableSettings"]) {
  const environment = environmentsStore.value.environments.find(({ id }) => !!environmentID && id === environmentID)
  if (environmentID && !environment) throw new Error("Selected environment is not available in the workspace")
  const draft = designSnapshot(source)
  const snapshot = publicationDefaults(draft, environment?.variables, environmentsStore.value.globals.variables, settings)
  return { environment, variableSettings: snapshot.variableSettings, tree: fillPublicationValues(draft, snapshot.environmentVariables) }
}

export function previewLocalPublication(input: PublicationInput) {
  const source = selectPublicationRequests(publicationRoot(activeTree(), input.title), input.requestIDs)
  const { tree } = localSnapshot(source, input.environmentID, input.variableSettings)
  return { html: renderPublication(tree, input.title) }
}

export async function saveLocalPublication(id: string, input: PublicationInput & { collectionID?: string }, updating: boolean, trigger: RevisionInfo["trigger"] = updating ? "settings" : "publish", preserveSelection = false) {
  const source = selectPublicationRequests(publicationRoot(activeTree(), input.title), input.requestIDs)
  const entries = (await readLocal<Config[]>(key("documentation"))) ?? []
  const existing = entries.find((entry) => entry.id === id)
  if (updating && !existing)
    throw new Error("Publication not found")
  const previousSettings = readPublicationVariableSettings(existing?.variableSettings)
  const refreshing = trigger === "refresh"
  const environmentID = refreshing ? (typeof existing?.environmentID === "string" ? existing.environmentID : undefined) : input.environmentID
  const settings = refreshing ? previousSettings : input.variableSettings ?? []
  const { environment, variableSettings, tree } = localSnapshot(source, environmentID, settings)
  const saved = {
    id,
    title: input.title,
    collectionID: publicationCollectionID(tree, typeof existing?.collectionID === "string" ? existing.collectionID : input.collectionID),
    publication: publicationRequests(publicationCatalog(tree)),
    followFolderIDs: (refreshing || preserveSelection) && Array.isArray(existing?.followFolderIDs)
      ? existing.followFolderIDs
      : resolveSelection(localPublicationCatalog().folders, input.requestIDs).followSelection.folderIDs,
    options: readPublicationOptions(input.options ?? existing?.options),
    publicationHTML: renderPublication(tree, input.title),
    variableSettings,
    environmentID: environment?.id ?? null,
    environmentName: environment?.name ?? null,
  }
  const written: string[] = []
  try {
    const { revisions, changed } = await appendLocalRevision(existing, saved, trigger, async (key, content) => {
      await writeRevision(key, content)
      written.push(key)
    })
    const document = { ...saved, revisions }
    await writeLocal(key("documentation"), [...entries.filter((entry) => entry.id !== id), document])
    return { ...document, changed }
  } catch (error) {
    await Promise.allSettled(written.map(removeRevision))
    throw error
  }
}

export async function refreshLocalPublicationSnapshot(document: Config) {
  const requests = document.publication as PublicationDetails["requests"] | undefined
  if (!requests?.length) throw new Error("This publication does not have a selected snapshot")
  const folderIDs = document.followFolderIDs as string[] | undefined
  const { selectedRequestIDs } = resolveSelection(
    localPublicationCatalog().folders,
    requests.map(({ id }) => id),
    { folderIDs: folderIDs ?? [], requestIDs: [] }
  )
  const saved = await saveLocalPublication(document.id, {
    title: String(document.title),
    requestIDs: selectedRequestIDs,
  }, true, "refresh")
  return { revision: saved.revisions.length, changed: saved.changed, requestCount: saved.publication.length }
}

export async function updateLocalDocument(id: string, change: (document: Config) => void) {
  const entries = (await readLocal<Config[]>(key("documentation"))) ?? []
  const doc = entries.find(item => item.id === id)
  if (!doc?.publicationHTML) throw new Error("文档不存在")
  const updated = structuredClone(doc)
  change(updated)
  await writeLocal(key("documentation"), entries.map(entry => entry.id === id ? updated : entry))
}

export async function removeLocalRevisions(document: Config) {
  for (const revision of localRevisions(document)) {
    if (revision.key.startsWith("publication-revision."))
      await removeRevision(revision.key)
  }
}

export async function applyConfig(
  change: Change,
  before: Config | undefined,
  after: Config | undefined
) {
  const { entity, id } = change
  if (entity === "collection" || entity === "request")
    return applyTree(change, before, after)
  if (entity === "environment") {
    const index = environmentsStore.value.environments.findIndex(
      (env) => env.id === id
    )
    const currentValues = getService(CurrentValueService)
    if (!after) {
      deleteEnvironment(index, id)
      currentValues.deleteEnvironment(id)
    } else {
      const variables = (after.variables ??
        before?.variables ??
        []) as EnvironmentVariable[]
      const parsed = Environment.safeParse({
        id,

        name: after.name,
        variables: stripClientLocalValuesForWire(variables),
      })
      if (!parsed.success) throw new Error("Invalid environment fields")
      if (after.variables) populateLocalStoresFromVariables(id, variables)
      if (id === "Global") {
        setGlobalEnvVariables({variables:parsed.data.variables})
        await writeLocal(STORE_KEYS.GLOBAL_ENV, environmentsStore.value.globals)
      } else if (index === -1) appendEnvironments([parsed.data])
      else updateEnvironment(index, parsed.data)
    }
    await Promise.all([
      writeLocal(STORE_KEYS.ENVIRONMENTS, environmentsStore.value.environments),
      writeLocal(
        STORE_KEYS.CURRENT_ENVIRONMENT_VALUE,
        currentValues.persistableEnvironments.value
      ),
    ])
    return
  }
  const list = ((await readLocal<Config[]>(key(entity))) ?? []).filter(
    (item) => item.id !== id
  )
  if (after && entity === "documentation") {
    // 与文档管理共用选区、环境、覆盖和修订，更新时不能自动增加新接口。
    const selected = before?.publication as PublicationDetails["requests"] | undefined
    const requests = selected ?? publicationRequests(publicationCatalog(
      findFolder(activeTree(), String(after.collectionID))
    ))
    if (!requests.length) throw new Error("No publishable requests")
    await saveLocalPublication(id, {
      title: String(after.title),
      collectionID: String(after.collectionID),
      requestIDs: requests.map(item => item.id),
      environmentID: typeof after.environmentID === "string" ? after.environmentID : null,
      variableSettings: readPublicationVariableSettings(before?.variableSettings),
    }, !!before, before ? "settings" : "publish", !!selected)
    return
  }
  const config = after?.config as Partial<AutomationConfig> | undefined
  const saved = after && entity === "automation" && config?.selectedCaseIDs
    ? { ...after, config: (await planIndex())(config, true) }
    : after
  await writeLocal(key(entity), saved ? [...list, saved] : list)
}
