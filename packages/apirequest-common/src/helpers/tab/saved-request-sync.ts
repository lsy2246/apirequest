import {
  isGQLRequest,
  type HoppGQLRequest,
  type HoppRESTRequest,
} from "@apirequest/data"
import { cloneDeep, isEqual } from "lodash-es"
import { watch } from "vue"
import type { HoppTab } from "~/services/tab"
import type { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import type { HoppTabDocument } from "./document"
import { refreshDebugDraft } from "./debug-draft"
import { inheritInput } from "./request-inheritance"

type Request = HoppRESTRequest | HoppGQLRequest
type Tab = HoppTab<HoppTabDocument>
type Read = (
  id: string,
  signal: AbortSignal
) => Promise<{ request: Request; revision: string } | undefined>

function savedDocument(tab?: Tab) {
  const doc = tab?.document
  if (
    (doc?.type === "request" || doc?.type === "gql-request") &&
    doc.saveContext?.originLocation === "user-collection" &&
    doc.saveContext.exampleID === undefined
  )
    return doc
}

// 整体切换文档，让编辑器同步重建比较基准。不能在 nextTick 强行清掉
// isDirty，否则同一轮中的用户输入也会被当作已保存。调试草稿按字段继承。
export function applySavedRequest(
  tab: Tab,
  request: Request,
  revision?: string
) {
  const doc = savedDocument(tab)
  if (!doc || doc.isDirty || (doc.request.id && doc.request.id !== request.id))
    return
  if (revision && doc.savedRevision && doc.savedRevision > revision) return
  if (isEqual(doc.request, request)) {
    if (revision) doc.savedRevision = revision
    return
  }
  if (doc.type === "request" && !isGQLRequest(request)) {
    const next = {
      ...doc,
      request: cloneDeep(request),
      savedRevision: revision,
    }
    refreshDebugDraft(next, doc.request)
    tab.document = next
  } else if (doc.type === "gql-request" && isGQLRequest(request)) {
    const next = {
      ...doc,
      request: cloneDeep(request),
      savedRevision: revision,
    }
    if (next.debugRequest)
      inheritInput(doc.request, next.request, next.debugRequest)
    tab.document = next
  }
}

export function syncSavedTabs(
  tabs: WorkspaceTabsService,
  read: Read,
  install: (request: Request) => void,
  notify: (message: string) => void
) {
  // 关闭的标签会在内部 Map 暂存到下一帧，只有可见标签列表能判定是否仍打开。
  const active = tabs.getActiveTabs()
  const pending = new Map<string, AbortController>()
  const warned = new WeakMap<Tab, string>()

  // 仅核对已载入的接口。未展开的标签在首次激活时读取，保持按需加载。
  async function check(id: string, changed = false) {
    if (pending.has(id) && !changed) return
    const targets = active.value.flatMap((tab) => {
      const doc = savedDocument(tab)
      return doc?.request.id === id
        ? [{ tab, doc, before: doc.request, dirty: doc.isDirty }]
        : []
    })
    pending.get(id)?.abort()
    if (!targets.length) return
    const controller = new AbortController()
    pending.set(id, controller)
    try {
      const latest = await read(id, controller.signal)
      if (!latest || controller.signal.aborted || latest.request.id !== id)
        return
      const open = new Set(active.value)
      let installed = false
      for (const { tab, doc, before, dirty } of targets) {
        // 读取过程中可能已经切换协议、另存、关闭或保存了新的版本。
        if (
          !open.has(tab) ||
          savedDocument(tab) !== doc ||
          doc.request !== before ||
          doc.request.id !== id ||
          (dirty && !doc.isDirty)
        )
          continue
        if (!installed) {
          install(latest.request)
          installed = true
        }
        if (!doc.isDirty) {
          warned.delete(tab)
          applySavedRequest(tab, latest.request, latest.revision)
          continue
        }
        if (
          (changed || doc.savedRevision !== latest.revision) &&
          warned.get(tab) !== latest.revision &&
          !isEqual(doc.request, latest.request)
        ) {
          warned.set(tab, latest.revision)
          const status =
            changed || doc.savedRevision
              ? "服务端已更新"
              : "本地草稿与服务端内容不同"
          notify(
            `「${doc.request.name}」${status}，已保留未保存的编辑，请核对后再保存。`
          )
        }
      }
    } catch {
      if (
        !controller.signal.aborted &&
        savedDocument(tabs.currentActiveTab.value)?.request.id === id
      )
        notify("未能核对最新接口，已保留本地内容。请重新点击目录中的接口重试。")
    } finally {
      if (pending.get(id) === controller) pending.delete(id)
    }
  }

  const refresh = () => {
    const id = savedDocument(tabs.currentActiveTab.value)?.request.id
    if (id) void check(id)
  }
  tabs.refreshSavedRequest = refresh
  const stop = watch(
    () => {
      const tab = tabs.currentActiveTab.value
      const id = savedDocument(tab)?.request.id
      return tab && id ? tab.id + "/" + id : undefined
    },
    refresh,
    { immediate: true }
  )
  window.addEventListener("focus", refresh)
  return {
    changed: (id: string) => check(id, true),
    stop() {
      stop()
      window.removeEventListener("focus", refresh)
      if (tabs.refreshSavedRequest === refresh)
        tabs.refreshSavedRequest = undefined
      for (const request of pending.values()) request.abort()
      pending.clear()
    },
  }
}
