import type {
  AutomationDeletionTarget,
  AutomationTarget,
} from "@apirequest/data"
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

const KEY = "workbench.request-cases"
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
function enqueue<T>(operation: () => Promise<T>) {
  const current = pending.then(operation)
  pending = current.then(
    () => undefined,
    () => undefined
  )
  return current
}

async function desktopDeletion(
  target: AutomationDeletionTarget,
  apply: boolean,
  replacement?: RequestCase[]
) {
  const { restCollectionStore, setRESTCollections } =
    await import("~/newstore/collections")
  const { localDeletion } = await import("~/helpers/request-cases/deletion")
  const planKey = "workbench-native-config.automation"
  const stored = await Store.get<AutomationTarget[]>(STORE_NAMESPACE, planKey)
  if (stored._tag === "Left") throw new Error(stored.left.message)
  const { nextPlans, nextCases, nextTree, impact } = localDeletion(
    restCollectionStore.value.state,
    cases.value,
    stored.right ?? [],
    target,
    replacement
  )
  if (apply) {
    const { writeDesktopEntries } = await import("@apirequest/kernel")
    const { NATIVE_STORE_SCOPE } = await import("~/kernel/store")
    const { STORE_KEYS } = await import("~/services/persistence")
    const { notifyWorkbenchChange } =
      await import("~/services/workbench-realtime.service")
    await writeDesktopEntries(NATIVE_STORE_SCOPE, STORE_NAMESPACE, {
      [KEY]: nextCases,
      ...(impact.plans ? { [planKey]: nextPlans } : {}),
      ...(target.kind !== "case"
        ? { [STORE_KEYS.REST_COLLECTIONS]: nextTree }
        : {}),
    })
    cases.value = nextCases
    if (target.kind !== "case") setRESTCollections(nextTree)
    if (impact.plans) notifyWorkbenchChange("plans")
    notifyWorkbenchChange("request-cases")
  }
  return impact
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
    }>(
      `request-cases/requests/${encodeURIComponent(requestId)}`,
      undefined,
      signal
    )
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
    previewDeletion(target: AutomationDeletionTarget) {
      return enqueue(async () => {
        await ready
        return desktopDeletion(target, false)
      })
    },
    removeLocalTarget(
      target: Exclude<AutomationDeletionTarget, { kind: "case" }>
    ) {
      return enqueue(async () => {
        await ready
        return desktopDeletion(target, true)
      })
    },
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
      return enqueue(async () => {
        await ready
        if (!platform.localDesktop && !revisions.has(requestId))
          await loadRequest(requestId)
        const value = cases.value
        const existing = Object.hasOwn(value, requestId) ? value[requestId] : []
        const next = CaseMapSchema.parse({
          [requestId]: mutate(cloneDeep(existing)),
        })[requestId]
        if (platform.localDesktop) {
          const kept = new Set(next.map((entry) => entry.id))
          const removed = existing.find((entry) => !kept.has(entry.id))
          if (removed)
            await desktopDeletion(
              { kind: "case", id: removed.id, requestID: requestId },
              true,
              next
            )
          else await write({ ...value, [requestId]: next })
        } else {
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
    },
  }
}
