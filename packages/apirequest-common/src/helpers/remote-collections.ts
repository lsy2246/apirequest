import axios from "axios"
import { serviceLimitMessage } from "./service-limit-error"
import { readServiceCapacity } from "./service-capacity"
import { HoppCollection, HoppGQLRequest, HoppRESTRequest, makeCollection } from "@apirequest/data"
import { reactive, ref, shallowRef } from "vue"
import { platform } from "~/platform"
import { restCollectionStore, setRESTCollections } from "~/newstore/collections"
import { runDispatchWithOutSyncing } from "~/lib/sync"
import { readCollectionCache, warmCollectionCache, writeCollectionCache } from "./remote-collection-cache"
import { collectPendingCollections, mergePendingCollections, isCollectionRequestSummary, summaryAsNavigationRequest } from "./collection-summary"

type Request = HoppRESTRequest | HoppGQLRequest
export type RemoteCollectionIndex = {
  revision: string
  lazyRequests?: boolean
  detailBatchSize?: number
  loadedFolders?: string[]
  pageCursors?: Record<string, { orderIndex: number; id: string }>
  collections: { id: string; parentID: string | null; title: string; type: string; data: unknown; orderIndex: number; updatedOn: string }[]
  requests: { id: string; collectionID: string; title: string; refID: string | null; method: string | null; endpoint: string | null; gql: boolean; hasResponses: boolean; orderIndex: number; updatedOn: string }[]
}
type Detail = { id: string; title: string; collectionID: string; request: unknown; updatedOn: string }
type CachedDetail = { revision: string; request: Request }

const NAVIGATION_KEY = "workbench-navigation-titles"
const MAX_NAVIGATION_BYTES = 128 * 1024
const MAX_CACHED_TITLES = 100
const loaded = new Map<string, CachedDetail>()
const pending = new Map<string, Promise<Request>>()
const pendingFolders = new Map<string, Promise<void>>()
// Pace directory reads from the active server limit; 429 responses provide
// the fallback cooldown if that limit could not be read.
let folderRequestIntervalMs = 0
let folderRequestQueue: Promise<void> = Promise.resolve()
let nextFolderRequestAt = 0
let folderCooldownUntil = 0

function reserveFolderRequest(signal?: AbortSignal): Promise<void> {
  const slot = folderRequestQueue.then(async () => {
    signal?.throwIfAborted()
    const delay = Math.max(0, nextFolderRequestAt - Date.now(), folderCooldownUntil - Date.now())
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay))
    signal?.throwIfAborted()
    nextFolderRequestAt = Date.now() + folderRequestIntervalMs
  })
  folderRequestQueue = slot.catch(() => {})
  return slot
}

function throttleCooldown(value: unknown): number {
  const header = Array.isArray(value) ? value[0] : value
  if (typeof header !== "string" && typeof header !== "number") return 10_000
  const seconds = Number(header)
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(String(header)) - Date.now()
  return Number.isFinite(delay) ? Math.max(1_000, Math.min(120_000, delay)) : 10_000
}
export const remoteFolderLoading = reactive(new Set<string>())
export const remoteFolderErrors = reactive(new Map<string, string>())
export const remoteRequestLoading = reactive(new Set<string>())
export const remoteCollectionIndexError = ref<string | null>(null)
export const remoteCollectionIndexLoaded = ref(false)
export const remoteNavigationPreview = shallowRef<RemoteCollectionIndex>()
let index: RemoteCollectionIndex | undefined
let signalFirstIndex!: () => void
const firstIndexReady = new Promise<void>((resolve) => { signalFirstIndex = resolve })
let visibleFolderID: string | undefined
let openingIndex: ReturnType<typeof fetchCollectionIndex> | undefined
let requestIndex = new Map<string, RemoteCollectionIndex["requests"][number]>()
let loadedFolderIDs = new Set<string>()
let requestPaths = new Map<string, { folderPath: number[]; requestIndex: number }>()
let refresh: Promise<void> | undefined
let detailBatchSize = 200

export function setDetailBatchSize(value: unknown) {
  const size = Number(value)
  if (Number.isSafeInteger(size) && size > 0) detailBatchSize = size
}
export function setFolderRequestRate(limit: number, windowSeconds: number) {
  if (!Number.isFinite(limit) || !Number.isFinite(windowSeconds) || windowSeconds <= 0) return
  folderRequestIntervalMs = limit <= 0 ? 0 : Math.ceil(windowSeconds * 1000 / limit)
}
let generation = 0
let persistenceStarted = false
let recoveredPending: HoppCollection[] = []
let installTree: ((tree: HoppCollection[]) => void) | undefined
export function setRemoteCollectionInstaller(install: (tree: HoppCollection[]) => void) {
  installTree = install
}

const base = () => `${import.meta.env.VITE_BACKEND_API_URL}/workbench-mcp/collections`
const headers = { "X-Workbench-Local": "1" }
export const usesRemoteCollectionIndex = () =>
  !import.meta.env.VITE_WORKBENCH_NATIVE && !window.__APIREQUEST_NATIVE__ &&
  platform.auth.localSessionState?.value === "ready"

function fetchCollectionIndex(revision?: string) {
  return axios.get<RemoteCollectionIndex>(`${base()}/index`, {
    adapter: "fetch",
    withCredentials: false,
    headers: { ...headers, ...(revision ? { "If-None-Match": `W/"${revision}"` } : {}) },
    validateStatus: (status) => status === 200 || status === 304,
  })
}

type FolderPage = {
  revision: string
  requests: RemoteCollectionIndex["requests"]
  nextCursor: { orderIndex: number; id: string } | null
}

async function fetchFolderPage(
  id: string,
  current: RemoteCollectionIndex,
  signal?: AbortSignal
) {
  const cursor = current.pageCursors?.[id]
  const { data } = await axios.get<FolderPage>(`${base()}/folders/${encodeURIComponent(id)}/requests`, {
    headers,
    adapter: "fetch",
    withCredentials: false,
    signal,
    params: {
      revision: current.revision,
      ...(cursor ? { cursorOrder: cursor.orderIndex, cursorID: cursor.id } : {}),
    },
  })
  if (data.revision !== current.revision) throw new Error("目录版本已变化")
  return data
}

function withFolderPage(snapshot: RemoteCollectionIndex, id: string, page: FolderPage) {
  const pageCursors = { ...snapshot.pageCursors }
  const requests = snapshot.pageCursors?.[id]
    ? snapshot.requests
    : snapshot.requests.filter((row) => row.collectionID !== id)
  if (page.nextCursor) pageCursors[id] = page.nextCursor
  else delete pageCursors[id]
  return {
    ...snapshot,
    requests: [...requests, ...page.requests],
    pageCursors,
    loadedFolders: page.nextCursor ? snapshot.loadedFolders : [...(snapshot.loadedFolders ?? []), id],
  }
}

function restoreNavigationPreview() {
  try {
    const raw = localStorage.getItem(NAVIGATION_KEY)
    if (!raw || raw.length > MAX_NAVIGATION_BYTES) return
    const { folderID, snapshot } = JSON.parse(raw) as {
      folderID?: string
      snapshot?: RemoteCollectionIndex
    }
    if (snapshot?.lazyRequests !== true ||
        typeof snapshot.revision !== "string" || !Array.isArray(snapshot.collections) ||
        !Array.isArray(snapshot.requests) || snapshot.requests.length > MAX_CACHED_TITLES ||
        !snapshot.collections.every((row) => row && typeof row.id === "string" && typeof row.title === "string") ||
        !snapshot.requests.every((row) => row && typeof row.id === "string" && typeof row.title === "string" &&
          typeof row.collectionID === "string" && row.collectionID === folderID)) return
    const folder = typeof folderID === "string" ? folderID : undefined
    visibleFolderID = folder
    remoteNavigationPreview.value = {
      ...snapshot,
      collections: snapshot.collections.map((row) => ({ ...row, data: {} })),
      requests: snapshot.requests.map((row) => ({ ...row, endpoint: null })),
      loadedFolders: folder && snapshot.loadedFolders?.includes(folder) ? [folder] : [],
      pageCursors: folder && snapshot.pageCursors?.[folder]
        ? { [folder]: snapshot.pageCursors[folder] } : {},
    }
  } catch {
    // Browser storage is optional for collection navigation.
  }
}

export function prepareRemoteCollectionNavigation() {
  if (!usesRemoteCollectionIndex() || index || openingIndex) return
  restoreNavigationPreview()
  // Responses are only installed after workspace persistence has finished.
  openingIndex = fetchCollectionIndex()
  void openingIndex.catch(() => {})
  if (!persistenceStarted) {
    warmCollectionCache()
  }
}

function saveNavigationPreview(snapshot: RemoteCollectionIndex) {
  const rows = snapshot.requests.filter((row) => row.collectionID === visibleFolderID)
  const requests = rows.slice(0, MAX_CACHED_TITLES)
  const last = requests.at(-1)
  const cursor = visibleFolderID && snapshot.pageCursors?.[visibleFolderID]
  try {
    const serialized = JSON.stringify({
      folderID: visibleFolderID,
      snapshot: {
        revision: snapshot.revision,
        lazyRequests: true,
        collections: snapshot.collections.map(({ id, parentID, title, type, orderIndex, updatedOn }) =>
          ({ id, parentID, title, type, orderIndex, updatedOn, data: {} })),
        requests: requests.map(({ id, collectionID, title, refID, method, gql, hasResponses, orderIndex, updatedOn }) =>
          ({ id, collectionID, title, refID, method, gql, hasResponses, orderIndex, updatedOn, endpoint: null })),
        loadedFolders: visibleFolderID && !cursor && rows.length === requests.length &&
          (!snapshot.lazyRequests || snapshot.loadedFolders?.includes(visibleFolderID))
          ? [visibleFolderID] : [],
        pageCursors: visibleFolderID && last && (rows.length > requests.length || cursor)
          ? { [visibleFolderID]: { orderIndex: last.orderIndex, id: last.id } } : {},
      },
    })
    if (serialized.length <= MAX_NAVIGATION_BYTES) localStorage.setItem(NAVIGATION_KEY, serialized)
    else localStorage.removeItem(NAVIGATION_KEY)
  } catch {
    // A missing cache does not affect the authoritative collection index.
  }
}

export function rememberRemoteNavigationFolder(id: string) {
  if (!usesRemoteCollectionIndex() || visibleFolderID === id) return
  visibleFolderID = id
  // Keep the previous saved page until the newly selected folder has loaded.
  if (index && (isRemoteFolderLoaded(id) || remoteFolderHasMore(id))) saveNavigationPreview(index)
}

export function rememberRemoteRequestFolder(id: string) {
  const folderID = requestIndex.get(id)?.collectionID
  if (folderID) rememberRemoteNavigationFolder(folderID)
}

export function buildRemoteCollectionTree(snapshot: RemoteCollectionIndex, preserved = new Map<string, Request>()): HoppCollection[] {
  const folders = new Map<string, HoppCollection>()
  const included = new Set(snapshot.loadedFolders ?? [])
  for (const row of snapshot.collections) {
    const raw = typeof row.data === "string" ? JSON.parse(row.data) : row.data
    const data = (raw && typeof raw === "object" ? raw : {}) as Partial<HoppCollection>
    const folder = makeCollection({
      description: data.description ?? null,
      auth: data.auth ?? { authType: "inherit", authActive: true },
      headers: data.headers ?? [], variables: data.variables ?? [],
      preRequestScript: data.preRequestScript ?? "", testScript: data.testScript ?? "",
      shareCaseVariables: data.shareCaseVariables,
      id: row.id, _ref_id: data._ref_id || row.id,
      name: row.title, folders: [], requests: [],
    })
    if (snapshot.lazyRequests && !included.has(row.id))
      (folder as HoppCollection & { __workbenchUnloaded?: boolean }).__workbenchUnloaded = true
    folders.set(row.id, folder)
  }
  const roots: HoppCollection[] = []
  for (const row of snapshot.collections) {
    const folder = folders.get(row.id)!
    if (row.parentID === null) roots.push(folder)
    else folders.get(row.parentID)?.folders.push(folder)
  }
  for (const row of snapshot.requests) {
    const cached = loaded.get(row.id)
    const previous = preserved.get(row.id)
    const request = previous && !isCollectionRequestSummary(previous) && cached?.revision === row.updatedOn
      ? previous : cached?.revision === row.updatedOn ? cached.request : summaryAsNavigationRequest({
      __workbenchSummary: true, __revision: row.updatedOn, __hasResponses: row.hasResponses,
      id: row.id, _ref_id: row.refID || row.id, name: row.title, responses: {},
      ...(row.gql ? { url: row.endpoint || "", query: "" } : { method: row.method || "GET", endpoint: row.endpoint || "" }),
    })
    folders.get(row.collectionID)?.requests.push(request)
  }
  return roots
}

function install(snapshot: RemoteCollectionIndex) {
  if (!Array.isArray(snapshot.collections) || !Array.isArray(snapshot.requests))
    throw new Error("工作区索引格式不正确")
  const preserved = new Map<string, Request>()
  const remember = (folders: HoppCollection[]) => folders.forEach((folder) => {
    folder.requests.forEach((request) => { if (request.id) preserved.set(request.id, request) })
    remember(folder.folders)
  })
  remember(restCollectionStore.value.state)
  const tree = mergePendingCollections(
    buildRemoteCollectionTree(snapshot, preserved),
    mergePendingCollections(collectPendingCollections(restCollectionStore.value.state), recoveredPending, false),
  )
  recoveredPending = []
  if (index?.revision !== snapshot.revision) remoteFolderErrors.clear()
  index = snapshot
  setDetailBatchSize(snapshot.detailBatchSize)
  loadedFolderIDs = new Set(snapshot.loadedFolders ?? [])
  requestIndex = new Map(snapshot.requests.map((row) => [row.id, row]))
  const paths = new Map<string, { folderPath: number[]; requestIndex: number }>()
  const collectPaths = (folders: HoppCollection[], parent: number[] = []) => {
    folders.forEach((folder, folderIndex) => {
      const folderPath = [...parent, folderIndex]
      folder.requests.forEach((request, requestIndex) => {
        if (request.id) paths.set(request.id, { folderPath, requestIndex })
      })
      collectPaths(folder.folders, folderPath)
    })
  }
  collectPaths(tree)
  requestPaths = paths
  if (installTree) installTree(tree)
  else runDispatchWithOutSyncing(() => setRESTCollections(tree))
  if (!remoteCollectionIndexLoaded.value) performance.mark("workbench-directory-ready")
  remoteCollectionIndexLoaded.value = true
  signalFirstIndex()
  remoteNavigationPreview.value = undefined
  saveNavigationPreview(snapshot)
}

export async function refreshRemoteCollectionIndex(): Promise<void> {
  if (!usesRemoteCollectionIndex()) return
  refresh ??= (async () => {
    try {
      const ticket = ++generation
      const initial = openingIndex
      openingIndex = undefined
      const response = await (initial ?? fetchCollectionIndex(index?.revision))
      setDetailBatchSize(response.headers?.["x-workbench-detail-batch-size"])
      if (response.status === 304 && !index)
        throw new Error("集合索引尚未加载")
      if (response.status !== 304 && ticket === generation && response.data.revision !== index?.revision) {
        const preview = remoteNavigationPreview.value
        let snapshot = response.data
        // The server revision covers both directory structure and request titles.
        if (snapshot.lazyRequests && preview && preview.revision === snapshot.revision) {
          snapshot = {
            ...snapshot,
            requests: preview.requests,
            loadedFolders: preview.loadedFolders,
            pageCursors: preview.pageCursors,
          }
        } else {
          const folder = visibleFolderID
          if (snapshot.lazyRequests && folder && snapshot.collections.some((row) => row.id === folder)) {
            try {
              await reserveFolderRequest()
              snapshot = withFolderPage(snapshot, folder, await fetchFolderPage(folder, snapshot))
            } catch {
              // Install the index so the current directory can retry against its new revision.
            }
          }
        }
        if (ticket === generation) install(snapshot)
      }
      remoteCollectionIndexError.value = null
    } catch (error) {
      remoteCollectionIndexError.value = error instanceof Error ? error.message : "集合读取失败"
      throw error
    }
  })().finally(() => { refresh = undefined })
  return refresh
}

export async function initRemoteCollectionIndex() {
  if (index) { await refreshRemoteCollectionIndex(); return }
  if (!openingIndex) prepareRemoteCollectionNavigation()
  if (!persistenceStarted) {
    persistenceStarted = true
    const saved = await readCollectionCache<HoppCollection[]>("index", "pending")
    if (Array.isArray(saved)) recoveredPending = saved.filter((folder) => {
      try { return HoppCollection.safeParse(folder).success } catch { return false }
    })
    if (recoveredPending.length)
      runDispatchWithOutSyncing(() => setRESTCollections(
        mergePendingCollections(restCollectionStore.value.state, recoveredPending, false),
      ))
    let timer: ReturnType<typeof setTimeout>
    restCollectionStore.subject$.subscribe(({ state }) => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        void writeCollectionCache("index", "pending", collectPendingCollections(state))
      }, 200)
    })
  }
  void readServiceCapacity().then((capacity) => {
    setFolderRequestRate(capacity.values.workspaceReads, capacity.values.rateWindowSeconds)
  }).catch(() => {})
  await refreshRemoteCollectionIndex()
}

export const usesLazyRemoteCollections = () => usesRemoteCollectionIndex() && index?.lazyRequests === true
export const isRemoteFolderLoaded = (id: string) =>
  !index?.lazyRequests || loadedFolderIDs.has(id)

export function retryRemoteFolder(id: string): Promise<void> {
  remoteFolderErrors.delete(id)
  return ensureRemoteFolder(id, true)
}

export function remoteFolderHasMore(id: string) {
  return !!index?.pageCursors?.[id]
}

/** One page for navigation; explicit export/run can request the complete folder. */
export function ensureRemoteFolder(id: string, all = false, signal?: AbortSignal): Promise<void> {
  if (!index?.lazyRequests || isRemoteFolderLoaded(id)) return Promise.resolve()
  const running = pendingFolders.get(id)
  if (running) return all ? running.then(() => ensureRemoteFolder(id, true, signal)) : running
  const task = (async () => {
    remoteFolderLoading.add(id)
    remoteFolderErrors.delete(id)
    let limited = false
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (refresh) await refresh
        await reserveFolderRequest(signal)
        const current: RemoteCollectionIndex | undefined = index
        if (!current?.lazyRequests || loadedFolderIDs.has(id)) return
        let page: FolderPage
        try {
          page = await fetchFolderPage(id, current, signal)
        } catch (error) {
          if (axios.isAxiosError(error) && error.response?.status === 409) {
            await refreshRemoteCollectionIndex()
            continue
          }
          if (axios.isAxiosError(error) && error.response?.status === 429) {
            limited = true
            folderCooldownUntil = Math.max(folderCooldownUntil, Date.now() +
              throttleCooldown(error.response.headers?.["retry-after"]))
            continue
          }
          throw error
        }
        const latest = index
        if (!latest || latest.revision !== current.revision) continue
        if (latest.loadedFolders?.includes(id)) return
        // Other folders can complete while this page is in flight; merge into
        // the latest snapshot without discarding their data.
        install(withFolderPage(latest, id, page))
        return
      }
      if (limited && folderCooldownUntil > Date.now()) {
        throw new Error(serviceLimitMessage(429, {
          group: "workspaceReads",
          retryAfter: (folderCooldownUntil - Date.now()) / 1000,
        }))
      }
      throw new Error("目录正在更新，请重试")
    } catch (error) {
      if (!signal?.aborted)
        remoteFolderErrors.set(id, error instanceof Error ? error.message : "集合目录加载失败")
      throw error
    } finally { remoteFolderLoading.delete(id) }
  })().finally(() => pendingFolders.delete(id))
  pendingFolders.set(id, task)
  return all ? task.then(() => ensureRemoteFolder(id, true, signal)) : task
}

export async function searchRemoteRequests(text: string) {
  if (!usesLazyRemoteCollections() || !text.trim()) return [] as RemoteCollectionIndex["requests"]
  const response = await axios.get<RemoteCollectionIndex["requests"]>(`${base()}/search`, {
    headers, adapter: "fetch", withCredentials: false, params: { q: text.trim() },
  })
  return response.data
}

function parseDetail(row: Detail): Request {
  const data = { ...(row.request as object), id: row.id, name: row.title }
  const gql = "query" in data && "url" in data && !("endpoint" in data)
  const parsed = gql ? HoppGQLRequest.safeParse(data) : HoppRESTRequest.safeParse(data)
  if (!parsed.success) throw new Error("接口详情格式不正确")
  return parsed.data
}

async function fetchRequestDetail(id: string, signal?: AbortSignal) {
  const { data } = await axios.get<Detail>(`${base()}/requests/${encodeURIComponent(id)}`, {
    signal, headers, adapter: "fetch", withCredentials: false,
  })
  if (data.id !== id) throw new Error("接口详情与请求不匹配")
  return { revision: data.updatedOn, request: parseDetail(data), collectionID: data.collectionID }
}

async function readRequestDetail(id: string) {
  const detail = await fetchRequestDetail(id)
  loaded.set(id, detail)
  return detail
}

// 标签恢复时目录可能只有标题，甚至还没展开父目录。按数据库 ID 读取，
// 新的订阅会取消在途读取，不能让晚返回的旧数据覆盖新版本。
export async function readSavedRequest(id: string, signal: AbortSignal) {
  const detail = await fetchRequestDetail(id, signal)
  if (signal.aborted) return
  const cached = loaded.get(id)
  if (cached && cached.revision > detail.revision) return
  loaded.set(id, detail)
  const row = requestIndex.get(id)
  if (row && row.collectionID === detail.collectionID) {
    row.updatedOn = detail.revision
    row.title = detail.request.name
  }
  return detail
}

function applySingleDetail(id: string, detail: Request): boolean {
  const location = requestPaths.get(id)
  if (!location) return false
  const replace = (folders: HoppCollection[], depth: number): HoppCollection[] | undefined => {
    const folderIndex = location.folderPath[depth]
    const folder = folders[folderIndex]
    if (!folder) return undefined
    let updated: HoppCollection
    if (depth === location.folderPath.length - 1) {
      if (folder.requests[location.requestIndex]?.id !== id ||
          !isCollectionRequestSummary(folder.requests[location.requestIndex])) return undefined
      const requests = [...folder.requests]
      requests[location.requestIndex] = detail
      updated = { ...folder, requests }
    } else {
      const children = replace(folder.folders, depth + 1)
      if (!children) return undefined
      updated = { ...folder, folders: children }
    }
    const result = [...folders]
    result[folderIndex] = updated
    return result
  }
  const tree = replace(restCollectionStore.value.state, 0)
  if (!tree) return false
  runDispatchWithOutSyncing(() => setRESTCollections(tree))
  return true
}

function applyDetails(details: Map<string, Request>) {
  const replace = (folders: HoppCollection[]): HoppCollection[] => folders.map((folder) => {
    const children = replace(folder.folders)
    const requests = folder.requests.map((request) =>
      request.id && isCollectionRequestSummary(request) ? details.get(request.id) ?? request : request)
    return children.some((child, i) => child !== folder.folders[i]) || requests.some((request, i) => request !== folder.requests[i])
      ? { ...folder, folders: children, requests } : folder
  })
  runDispatchWithOutSyncing(() => setRESTCollections(replace(restCollectionStore.value.state)))
}

export function remoteRequestLocation(request: Pick<Request, "id" | "_ref_id">): { folderPath: string; requestIndex: number } | undefined {
  const visit = (folders: HoppCollection[], parent = ""): { folderPath: string; requestIndex: number } | undefined => {
    for (const [i, folder] of folders.entries()) {
      const folderPath = parent ? `${parent}/${i}` : String(i)
      const requestIndex = folder.requests.findIndex((item) =>
        request.id ? item.id === request.id : !!request._ref_id && item._ref_id === request._ref_id)
      if (requestIndex !== -1) return { folderPath, requestIndex }
      const nested = visit(folder.folders, folderPath)
      if (nested) return nested
    }
  }
  return visit(restCollectionStore.value.state)
}

export function remoteCollectionLocation(target: Pick<HoppCollection, "id" | "_ref_id">) {
  const visit = (
    folders: HoppCollection[],
    parent = ""
  ): { path: string; collection: HoppCollection } | undefined => {
    for (const [index, collection] of folders.entries()) {
      const path = parent ? `${parent}/${index}` : String(index)
      if ((target.id && collection.id === target.id) ||
          (target._ref_id && collection._ref_id === target._ref_id)) return { path, collection }
      const nested = visit(collection.folders, path)
      if (nested) return nested
    }
  }
  return visit(restCollectionStore.value.state)
}

/** Restore navigation by stable identity, loading only pages needed to find it. */
export async function ensureRemoteRequestLocation(
  request: Pick<Request, "id" | "_ref_id">,
  options: {
    folderPath?: string
    knownFolderID?: string
    canLoad?: (folderPath: string) => boolean
    recoverDetached?: boolean
  } = {},
) {
  if (refresh) await refresh
  let location = remoteRequestLocation(request)
  if (location && options.recoverDetached) {
    const entry = request.id ? requestIndex.get(request.id) : undefined
    // Duplicated drafts retain the source database ID but get a new ref ID.
    // Never attach those drafts to the original saved request.
    if (!entry || (request._ref_id || request.id) !== (entry.refID || entry.id)) return
  }
  if (location || !usesLazyRemoteCollections()) return location
  let folderID = options.knownFolderID
  if (request.id && !folderID) {
    // The saved positional path may be stale after folders are reordered or
    // requests move. The detail endpoint supplies the authoritative folder.
    try {
      const { data } = await axios.get<Detail>(`${base()}/requests/${encodeURIComponent(request.id)}`, {
        headers, adapter: "fetch", withCredentials: false,
      })
      if (options.recoverDetached && (request._ref_id || request.id) !==
        ((data.request as Partial<Request>)?._ref_id || data.id)) return
      folderID = data.collectionID
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) return
      throw error
    }
  } else if (!folderID && !request.id && request._ref_id && options.folderPath) {
    let folders = restCollectionStore.value.state
    for (const part of options.folderPath.split("/")) {
      const folder = folders[Number(part)]
      if (!folder) return
      folderID = folder.id
      folders = folder.folders
    }
  }
  if (!folderID) return
  const findFolderPath = (folders: HoppCollection[], parent = ""): string | undefined => {
    for (const [i, folder] of folders.entries()) {
      const path = parent ? `${parent}/${i}` : String(i)
      if (folder.id === folderID) return path
      const nested = findFolderPath(folder.folders, path)
      if (nested) return nested
    }
  }
  while (!location && !isRemoteFolderLoaded(folderID)) {
    const path = findFolderPath(restCollectionStore.value.state)
    if (!path || options.canLoad?.(path) === false) return
    await ensureRemoteFolder(folderID)
    location = remoteRequestLocation(request)
  }
  return location
}

export function ensureRemoteRequest(request: Request, waitForPreviewIndex?: () => Promise<void>): Promise<Request> {
  if (!isCollectionRequestSummary(request)) return Promise.resolve(request)
  const id = request.id
  const existing = pending.get(id)
  if (existing) return existing
  const task = (async () => {
    remoteRequestLoading.add(id)
    try {
      if (waitForPreviewIndex) {
        // The cached title can initiate the read; the live tree sets permissions,
        // inherited settings and the position required for an editable tab.
        const detail = await readRequestDetail(id)
        await Promise.race([firstIndexReady, waitForPreviewIndex()])
        if (!index) throw new Error("集合目录尚未同步，请重试")
        if (!await ensureRemoteRequestLocation(detail.request, { knownFolderID: detail.collectionID }))
          throw new Error("接口已不在当前目录中")
      }
      // Wait for an in-flight index refresh before using its revision.
      if (refresh) await refresh
      const entry = requestIndex.get(id)
      if (index && !entry) throw new Error("接口已被删除，请刷新工作区")
      const revision = entry?.updatedOn ?? request.__revision
      const cached = loaded.get(id)
      let detail: Request | undefined
      if (cached?.revision === revision && !isCollectionRequestSummary(cached.request)) {
        // Validate the in-memory detail before using it.
        try {
          detail = parseDetail({ id, title: request.name, collectionID: "", request: cached.request, updatedOn: cached.revision })
          loaded.set(id, { ...cached, request: detail })
        } catch { /* Ignore a corrupt cache and obtain the authoritative detail. */ }
      }
      if (!detail) {
        detail = (await readRequestDetail(id)).request
      }
      if (!applySingleDetail(id, detail)) applyDetails(new Map([[id, detail]]))
      return detail
    } finally { remoteRequestLoading.delete(id) }
  })().finally(() => pending.delete(id))
  pending.set(id, task)
  return task
}

function findRemoteFolder(id: string): HoppCollection | undefined {
  const visit = (folders: HoppCollection[]): HoppCollection | undefined => {
    for (const folder of folders) {
      if (folder.id === id) return folder
      const child = visit(folder.folders)
      if (child) return child
    }
  }
  return visit(restCollectionStore.value.state)
}

export async function ensureRemoteCollection(collection: HoppCollection): Promise<HoppCollection> {
  if (usesLazyRemoteCollections()) {
    // Refreshes can add folders while earlier pages are arriving. Revisit the
    // current subtree until every folder has a complete request list.
    for (let attempt = 0; attempt < 3; attempt++) {
      const missing: string[] = []
      const visitFolders = (folder: HoppCollection) => {
        if (folder.id && !isRemoteFolderLoaded(folder.id)) missing.push(folder.id)
        folder.folders.forEach(visitFolders)
      }
      visitFolders(collection)
      if (!missing.length) break
      for (const id of missing) await ensureRemoteFolder(id, true)
      const current = collection.id ? findRemoteFolder(collection.id) : undefined
      if (current) collection = current
      if (attempt === 2) {
        const remaining: string[] = []
        const check = (folder: HoppCollection) => {
          if (folder.id && !isRemoteFolderLoaded(folder.id)) remaining.push(folder.id)
          folder.folders.forEach(check)
        }
        check(collection)
        if (remaining.length) throw new Error("集合目录持续变化，请重试")
      }
    }
  }
  const requests: Request[] = []
  const visit = (folder: HoppCollection) => {
    for (const request of folder.requests)
      if (isCollectionRequestSummary(request)) requests.push(request)
    folder.folders.forEach(visit)
  }
  visit(collection)
  if (!requests.length) return collection
  const ids = [...new Set(requests.map((request) => request.id!))]
  ids.forEach((id) => remoteRequestLoading.add(id))
  try {
    const rows: Detail[] = []
    const batchSize = detailBatchSize
    for (let start = 0; start < ids.length; start += batchSize) {
      const response = await axios.post<Detail[]>(`${base()}/requests/batch`,
        { ids: ids.slice(start, start + batchSize) }, { headers, adapter: "fetch", withCredentials: false })
        .catch((error: unknown) => {
          if (axios.isAxiosError(error) && error.response?.status === 429)
            throw new Error(serviceLimitMessage(429, error.response.data, error.response.headers?.["retry-after"]))
          throw error
        })
      for (const row of response.data) rows.push(row)
    }
    const details = new Map(rows.map((row) => [row.id, parseDetail(row)]))
    if (details.size !== ids.length || ids.some((id) => !details.has(id))) throw new Error("集合详情未完整加载")
    for (const row of rows) {
      const value = { revision: row.updatedOn, request: details.get(row.id)! }
      loaded.set(row.id, value)
    }
    applyDetails(details)
    const hydrate = (folder: HoppCollection): HoppCollection => ({
      ...folder, folders: folder.folders.map(hydrate),
      requests: folder.requests.map((request) => request.id && isCollectionRequestSummary(request) ? details.get(request.id)! : request),
    })
    return hydrate(collection)
  } finally { ids.forEach((id) => remoteRequestLoading.delete(id)) }
}

export async function ensureAllRemoteCollections(loadDetails = true) {
  // A run can start before the sidebar has finished loading the first index.
  // Without it, an empty local tree looks like deleted selected requests.
  if (usesRemoteCollectionIndex() && !index)
    await refreshRemoteCollectionIndex()
  // One batch prevents thousands of individual HTTP requests for an export.
  const root = makeCollection({
    name: "workspace", folders: restCollectionStore.value.state, requests: [],
    description: null, auth: { authType: "none", authActive: false }, headers: [],
    variables: [], preRequestScript: "", testScript: "",
  })
  if (usesLazyRemoteCollections()) {
    // Export and sync need the whole tree. The complete index provides every
    // request summary in one snapshot instead of one request per folder.
    const { data: complete } = await axios.get<RemoteCollectionIndex>(`${base()}/index`, {
      headers, adapter: "fetch", withCredentials: false,
    })
    if (complete.lazyRequests) throw new Error("工作区索引格式不正确")
    install(complete)
    root.folders = restCollectionStore.value.state
  }
  if (!loadDetails) return root.folders
  const hydrated = await ensureRemoteCollection(root)
  return hydrated.folders
}
