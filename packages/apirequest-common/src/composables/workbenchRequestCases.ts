import { readonly, shallowRef } from "vue"
import { cloneDeep } from "lodash-es"
import { Store } from "~/kernel/store"
import { platform } from "~/platform"
import { STORE_NAMESPACE } from "~/services/persistence"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import {
  CaseMapSchema,
  type CaseMap,
  type RequestCase,
} from "~/helpers/request-cases/model"
export type { RequestCase } from "~/helpers/request-cases/model"

const KEY = "workbench.request-cases.v1"
const cases = shallowRef<CaseMap>({})
let loading: Promise<void> | undefined
let pending = Promise.resolve()
const revisions = new Map<string, number>()
async function write(value: CaseMap) {
  if (platform.localDesktop) {
    const result = await Store.set(STORE_NAMESPACE, KEY, value)
    if (result._tag === "Left") throw new Error(result.left.message)
  }
  cases.value = value
}
async function load() {
  if (platform.localDesktop) {
    const result = await Store.get<unknown>(STORE_NAMESPACE, KEY)
    if (result._tag === "Left") throw new Error(result.left.message)
    cases.value = CaseMapSchema.parse(result.right ?? {})
  }
}
export function useWorkbenchRequestCases() {
  loading ??= load().catch((error) => {
    loading = undefined
    throw error
  })
  const ready = loading
  const loadRequest = async (requestId: string, signal?: AbortSignal) => {
    await ready
    signal?.throwIfAborted()
    if (platform.localDesktop) return cases.value[requestId] ?? []
    const result = await workbenchMcpAPI<{
      revision: number
      cases: RequestCase[]
    }>(`request-cases/requests/${encodeURIComponent(requestId)}`, undefined, signal)
    signal?.throwIfAborted()
    revisions.set(requestId, result.revision)
    const entries = CaseMapSchema.parse({ [requestId]: result.cases })[
      requestId
    ]
    cases.value = { ...cases.value, [requestId]: entries }
    return entries
  }
  return {
    cases: readonly(cases),
    ready,
    loadRequest,
    async loadRequests(requestIDs: string[]) {
      await ready
      if (platform.localDesktop) return cases.value
      const result = await workbenchMcpAPI<CaseMap>("request-cases/batch", {
        ids: requestIDs,
      })
      const entries = CaseMapSchema.parse(result)
      cases.value = { ...cases.value, ...entries }
      return entries
    },
    async loadAll() {
      await ready
      if (platform.localDesktop) return cases.value
      const result = CaseMapSchema.parse(
        await workbenchMcpAPI<CaseMap>("request-cases/all")
      )
      cases.value = result
      return result
    },
    update(
      requestId: string,
      mutate: (entries: RequestCase[]) => RequestCase[]
    ) {
      const operation = pending.then(async () => {
        await ready
        if (!platform.localDesktop && !revisions.has(requestId))
          await loadRequest(requestId)
        const value = cases.value
        const existing = Object.hasOwn(value, requestId) ? value[requestId] : []
        const next = CaseMapSchema.parse({
          [requestId]: mutate(cloneDeep(existing)),
        })[requestId]
        if (platform.localDesktop) await write({ ...value, [requestId]: next })
        else {
          const result = await workbenchMcpAPI<{
            revision: number
            cases: RequestCase[]
          }>(`request-cases/requests/${encodeURIComponent(requestId)}`, {
            revision: revisions.get(requestId),
            cases: next,
          })
          revisions.set(requestId, result.revision)
          cases.value = { ...cases.value, [requestId]: result.cases }
        }
      })
      pending = operation.catch(() => undefined)
      return operation
    },
  }
}
