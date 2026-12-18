import { historyResultAPI } from "~/helpers/workbench-history-results"
import { refreshWebHistory } from "~/helpers/refresh-history"
import { isHistoryStoreEnabled } from "~/lib/sync/history/status"
import { platform } from "~/platform"

export async function setHistoryRecording(enabled: boolean, save: (value: boolean) => void) {
  if (
    !import.meta.env.VITE_WORKBENCH_NATIVE &&
    enabled &&
    !isHistoryStoreEnabled.value &&
    !platform.localDesktop
  ) {
    await historyResultAPI("recording/enable", { method: "POST" })
    isHistoryStoreEnabled.value = true
    await refreshWebHistory?.()
  }
  save(enabled)
}
