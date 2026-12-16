import { capacityDefaults, setWorkbenchCapacity } from "@apirequest/data"
import { serviceLimits } from "./service-limits"
import { ref, watch, type WatchSource } from "vue"
import { workbenchMcpAPI, workbenchSchedulesAvailable } from "./workbench-mcp"

export const DEFAULT_RESPONSE_PREVIEW_KIB = 256

export type CapacityView = {
  revision: number
  values: Record<string, number>
  fields: Record<string, { default: number }>
}

let lastRevision = -1

// 多个页面可以并发加载，迟到的旧版本不能覆盖已经保存的值。
function rememberCapacity(view: CapacityView) {
  if (view.revision >= lastRevision) {
    lastRevision = view.revision
    serviceLimits.value = { ...capacityDefaults, ...view.values }
    setWorkbenchCapacity(view.values)
  }
  return view
}

export function readServiceCapacity(signal?: AbortSignal) {
  return workbenchMcpAPI<CapacityView>("service-capacity", undefined, signal).then(rememberCapacity)
}

export function writeServiceCapacity(
  overrides: Record<string, number>,
  revision: number,
  signal?: AbortSignal
) {
  return workbenchMcpAPI<CapacityView>(
    "service-capacity",
    { overrides, revision },
    signal
  ).then(rememberCapacity)
}

export function useResponsePreviewLimit(response: WatchSource<unknown>) {
  const previewLimitKiB = ref(DEFAULT_RESPONSE_PREVIEW_KIB)
  const checkingPreviewLimit = ref(false)
  watch(response, async (value, _, onCleanup) => {
    if (value == null || !workbenchSchedulesAvailable()) {
      checkingPreviewLimit.value = false
      return
    }
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    checkingPreviewLimit.value = true
    try {
      const { values } = await readServiceCapacity(controller.signal)
      if (!controller.signal.aborted) previewLimitKiB.value = values.responsePreviewKiB
    } catch {
      // Keep the last known limit when the settings endpoint is unavailable.
    } finally {
      if (!controller.signal.aborted) checkingPreviewLimit.value = false
    }
  }, { immediate: true, flush: "sync" })
  return { previewLimitKiB, checkingPreviewLimit }
}
