<template>
  <section class="workbench-panel">
    <h3
      class="border-b border-divider px-5 py-3 font-semibold text-secondaryDark"
    >
      {{ t("workbench.all_reports") }}
    </h3>
    <details v-if="finished.length >= 2" class="border-b border-divider px-5 py-3">
      <summary class="cursor-pointer font-medium">{{ t("workbench.compare_reports") }}</summary>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <label v-for="side in (['base', 'current'] as const)" :key="side" class="min-w-0 flex-1">
          {{ t("workbench.compare_" + side) }}
          <select v-model="selection[side]" class="mt-1 w-full rounded border border-divider bg-primary p-2" :disabled="comparing" @change="comparison = undefined">
            <option disabled value="">—</option>
            <option v-for="run in finished" :key="run.id" :value="run.id">{{ run.name }} · {{ new Date(run.createdAt).toLocaleString() }} · {{ run.id.slice(-6) }}</option>
          </select>
        </label>
        <HoppButtonSecondary class="mt-4" :label="t('workbench.compare_reports')" :disabled="comparing || !selection.base || !selection.current || selection.base === selection.current" @click="compare" />
      </div>
      <p v-if="compareError" class="mt-2 text-red-500" role="alert">{{ compareError }}</p>
      <div v-if="comparison" class="mt-3 space-y-2 text-sm" role="status">
        <p>{{ t("workbench.compare_delta", comparison.delta) }}</p>
        <p v-if="!comparison.stepsCompared">{{ t("workbench.compare_missing") }}</p>
        <p v-else-if="!comparison.changes.length">{{ t("workbench.compare_same") }}</p>
        <details v-for="(change, i) in comparison.changes" :key="i" class="rounded border border-divider p-2">
          <summary class="cursor-pointer">
            {{ t("workbench.compare_" + change.kind) }} · {{ change.next?.name ?? change.previous?.name }}
            · {{ change.previous?.statusCode ?? '—' }} → {{ change.next?.statusCode ?? '—' }}
          </summary>
          <div class="mt-2 grid grid-cols-2 gap-3">
            <pre v-for="(step, index) in [change.previous, change.next]" :key="index" class="overflow-auto whitespace-pre-wrap break-words text-tiny">{{ step ? JSON.stringify(step, null, 2) : '—' }}</pre>
          </div>
        </details>
      </div>
    </details>
    <p v-if="storageError" role="alert" class="px-5 py-3 text-red-500">
      {{ t("workbench.report_save_failed") }} · {{ storageError }}
    </p>
    <p v-if="deleteError" role="alert" class="px-5 py-3 text-red-500">
      {{ deleteError }}
    </p>
    <WorkbenchLoadingRows
      v-if="initialLoading && !filtered.length"
      :panel="false"
      :rows="1"
      class="px-5"
    />
    <WorkbenchState
      v-else-if="error && !filtered.length"
      kind="error"
      :title="t('workbench.load_failed')"
      :description="t('workbench.load_failed_description')"
      :detail="error"
    >
      <HoppButtonSecondary
        :label="t('action.retry')"
        outline
        @click="refreshScheduled()"
      />
    </WorkbenchState>
    <WorkbenchState
      v-else-if="!filtered.length"
      :title="t('workbench.no_reports')"
      :icon="IconChart"
    />
    <p v-else-if="error" role="alert" class="px-5 py-3 text-secondary">
      {{ t("workbench.refresh_failed") }}
      <span class="block break-words text-xs">{{ error }}</span>
    </p>
    <div
      v-for="report in filtered"
      :key="report.id"
      class="workbench-report-row border-b border-dividerLight px-5 py-4 last:border-0"
    >
      <button
        type="button"
        class="report-open min-w-0 rounded text-left transition hover:bg-primaryLight focus-visible:outline focus-visible:outline-accent"
        :aria-label="`${t('workbench.view_report')}: ${report.name}, ${new Date(report.createdAt).toLocaleString()}`"
        @click="openReport(report)"
      >
        <span class="report-identity min-w-0"
          ><strong class="block truncate text-secondaryDark">{{
            report.name
          }}</strong
          ><span class="text-tiny text-secondaryLight"
            >{{ new Date(report.createdAt).toLocaleString()
            }}<template v-if="report.trigger === 'schedule'">
              · {{ t("workbench_schedule.run") }}</template
            ></span
          ></span
        >
        <span class="report-summary flex min-w-0 flex-wrap gap-4 text-tiny">
          <span
            v-if="report.notification"
            :class="
              ['failed', 'partial'].includes(report.notification.status)
                ? 'text-red-500'
                : 'text-secondaryLight'
            "
            >{{ t(`automation_webhook.${report.notification.status}`) }}</span
          >
          <span
            v-if="report.kind === 'automation'"
            :class="operationStatusClass(report.automation?.status ?? '')"
            >{{ reportStatusLabel(report) }}</span
          >
          <span
            >{{ report.summary.completed
            }}<template
              v-if="
                ['running', 'pausing', 'paused'].includes(
                  report.automation?.status ?? ''
                )
              "
            >
              / {{ report.automation?.totalRequests || "—" }}</template
            >
            {{ t("workbench.requests") }}</span
          >
          <span
            :class="
              reportFailureCount(report) ? 'text-red-500' : 'text-green-600'
            "
            >{{ reportFailureCount(report) }} {{ t("workbench.failed") }}</span
          >
        </span>
        <span class="report-detail whitespace-nowrap text-tiny text-accent">{{
          t("workbench.view_report")
        }}</span>
      </button>
      <div class="flex items-center gap-2">
        <AutomationRunControls :report="report" />
        <HoppButtonSecondary
          class="report-export"
          :icon="IconDownload"
          :title="t('workbench.export_report')"
          :aria-label="t('workbench.export_report')"
          @click="downloadReport(report)"
        />
        <HoppButtonSecondary
          class="report-delete"
          :icon="IconTrash"
          :title="
            t(
              isActive(report)
                ? 'workbench.report_delete_active'
                : 'workbench.delete_report'
            )
          "
          :aria-label="t('workbench.delete_report')"
          :disabled="isActive(report) || deleting"
          :loading="deletingReportID === report.id"
          @click="requestDelete(report)"
        />
      </div>
      <p
        v-if="deletingReportID === report.id"
        role="status"
        class="col-span-full text-xs text-secondaryLight"
      >
        {{ t("workbench.deleting_report") }}
      </p>
      <details
        v-if="report.notification?.channels?.length"
        class="col-span-full text-xs text-secondaryLight"
      >
        <summary class="cursor-pointer">
          {{ t("automation_webhook.delivery_details") }}
        </summary>
        <ul class="mt-2 space-y-2">
          <li
            v-for="delivery in report.notification.channels"
            :key="delivery.channelID"
            :class="delivery.status === 'failed' ? 'text-red-500' : ''"
          >
            {{ delivery.name }} ·
            {{ t(`automation_webhook.${delivery.status}`) }} ·
            {{ t("automation_webhook.attempts") }} {{ delivery.attempts }}
            <span v-if="delivery.error" class="block break-words">{{
              delivery.error
            }}</span>
          </li>
        </ul>
      </details>
    </div>
    <div v-if="kind === 'load' && (loadPage > 0 || nextLoadCursor)" class="flex justify-end gap-2 px-5 py-3">
      <HoppButtonSecondary
        :label="t('workbench.previous_page')"
        :disabled="loading || loadPage === 0"
        @click="refreshScheduled(loadPage - 1)"
      />
      <HoppButtonSecondary
        :label="t('workbench.next_page')"
        :disabled="loading || !nextLoadCursor"
        @click="refreshScheduled(loadPage + 1)"
      />
    </div>
    <WorkbenchReportDetails
      v-if="selectedReport"
      :report="selectedReport"
      @close="selectedReport = undefined"
      @download="downloadWorkbenchReport(selectedReport)"
    />
    <HoppSmartConfirmModal
      :show="!!deleteTarget"
      :title="
        t('workbench.report_delete_confirm', { name: deleteTarget?.name ?? '' })
      "
      @hide-modal="!deleting && (deleteTarget = undefined)"
      @resolve="deleteReport"
    />
  </section>
</template>
<script setup lang="ts">
import { operationStatusClass } from "~/helpers/ui-states"
import AutomationRunControls from "./AutomationRunControls.vue"
import { reportFailureCount } from "~/helpers/runner/outcome"
import { useWorkbenchLiveQuery } from "~/composables/workbenchLive"
import WorkbenchState from "~/components/workbench/State.vue"
import WorkbenchLoadingRows from "./LoadingRows.vue"
import { useRouter } from "vue-router"
import { computed, defineAsyncComponent, onBeforeUnmount, ref } from "vue"
import { useI18n } from "~/composables/i18n"
import {
  downloadWorkbenchReport,
  useWorkbenchReports,
  type WorkbenchReport,
  type WorkbenchLoadReportPage,
} from "~/composables/workbenchReports"
import {
  workbenchMcpAPI,
  workbenchSchedulesAvailable,
} from "~/helpers/workbench-mcp"
import { compareAutomationReports } from "@apirequest/data"
import IconDownload from "~icons/lucide/download"
import IconTrash from "~icons/lucide/trash-2"
import IconChart from "~icons/lucide/chart-no-axes-combined"
const WorkbenchReportDetails = defineAsyncComponent(() => import("./ReportDetails.vue"))
const props = defineProps<{
  kind?: "load" | "automation"
  initialRequest?: Promise<WorkbenchReport[]>
  initialData?: WorkbenchReport[]
  initialLoad?: PromiseSettledResult<WorkbenchLoadReportPage>
}>()
let initialRequest = props.initialData ? undefined : props.initialRequest
const emit = defineEmits<{
  (e: "summaries", reports: WorkbenchReport[]): void
  (e: "loaded"): void
}>()
const t = useI18n()
const router = useRouter()
const openReport = async (report: WorkbenchReport) => {
  if (report.kind === "automation")
    void router.push({
      path: "/automation",
      query: { report: report.id },
    })
  else try {
    selectedReport.value = report.backendStored
      ? await workbenchMcpAPI<WorkbenchReport>(`execution/load/${encodeURIComponent(report.id)}`, undefined, controller.signal)
      : report
  } catch (failure) {
    if (!controller.signal.aborted) error.value = (failure as Error).message
  }
}
const { reports, storageError, remove } = useWorkbenchReports()
const isActive = (report: WorkbenchReport) =>
  ["queued", "preparing", "running", "pausing"].includes(
    report.automation?.status ?? report.status ?? ""
  )
const reportStatusLabel = (report: WorkbenchReport) => {
  const status = report.automation?.status ?? report.status ?? "completed"
  if (status === "queued" || status === "preparing")
    return t(`workbench.manual_run_${status}`)
  if (status === "interrupted" && !report.canResume && !report.recovery)
    return t("workbench.recovery_unavailable")
  if (
    (report.canResume || report.recovery) &&
    ["error", "timeout", "runner_error", "stopped"].includes(status)
  )
    return t("workbench_live.interrupted")
  if (["running", "pausing", "paused", "interrupted"].includes(status))
    return t(`workbench_live.${status}`)
  if (status === "stopped") return t("workbench.report_stopped")
  return t(
    report.summary.failed || report.errorDetails?.length
      ? "workbench_live.failed"
      : "workbench_live.completed"
  )
}
const selectedReport = ref<WorkbenchReport>()
const deleteTarget = ref<WorkbenchReport>()
const deleting = ref(false),
  deletingReportID = ref(""),
  deleteError = ref("")
const requestDelete = (report: WorkbenchReport) => {
  deleteError.value = ""
  deleteTarget.value = report
}
const deletedScheduledIDs = new Set<string>()
const initialLoadPage = props.initialLoad?.status === "fulfilled" ? props.initialLoad.value : undefined
const scheduledReports = ref<WorkbenchReport[]>(props.initialData ?? initialLoadPage?.items ?? [])
const loadPage = ref(0)
const loadCursors: (string | undefined)[] = [undefined]
const nextLoadCursor = ref(initialLoadPage?.nextCursor ?? null)
const loading = ref(false)
const hasInitialResult = !!(props.initialData || props.initialLoad)
const initialLoading = ref(!hasInitialResult && !!props.kind && workbenchSchedulesAvailable())
const error = ref(props.initialLoad?.status === "rejected"
  ? (props.initialLoad.reason as Error | undefined)?.message || t("workbench.load_failed")
  : "")
const filtered = computed(() =>
  [
    ...new Map([
      ...scheduledReports.value.map((report) => [report.id, report] as const),
      ...(loadPage.value === 0 ? reports.value : []).map((report) => {
        const remote = scheduledReports.value.find(
          (item) => item.id === report.id
        )
        return [
          report.id,
          remote
            ? {
                ...report,
                backendStored: true,
                notification: remote.notification,
              }
            : report,
        ] as const
      }),
    ]).values(),
  ]
    .filter((report) => !props.kind || report.kind === props.kind)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
)
const controller = new AbortController()
const finished = computed(() => filtered.value.filter(r => r.kind === "automation" && !isActive(r)))
const selection = ref({ base: "", current: "" })
const comparing = ref(false)
const compareError = ref("")
const comparison = ref<ReturnType<typeof compareAutomationReports>>()
function reportDetail(report: WorkbenchReport) {
  return report.backendStored && !report.steps && !report.load
    ? workbenchMcpAPI<WorkbenchReport>(
        `${report.kind === "load" ? "execution/load" : "automation/reports"}/${encodeURIComponent(report.id)}`,
        undefined, controller.signal)
    : report
}
async function compare() {
  comparing.value = true
  comparison.value = undefined
  compareError.value = ""
  try {
    const [base, current] = await Promise.all([selection.value.base, selection.value.current].map(id => {
      const report = finished.value.find(r => r.id === id)
      if (!report) throw new Error(t("workbench.load_failed"))
      return reportDetail(report)
    }))
    comparison.value = compareAutomationReports(base, current)
  } catch (error) {
    compareError.value = (error as Error).message
  } finally {
    comparing.value = false
  }
}
const downloadReport = async (report: WorkbenchReport) => {
  try {
    const detail = reportDetail(report)
    downloadWorkbenchReport(detail instanceof Promise ? await detail : detail)
  } catch (failure) {
    if (!controller.signal.aborted) error.value = (failure as Error).message
  }
}
const deleteReport = async () => {
  const report = deleteTarget.value
  if (!report || deleting.value || isActive(report)) return
  deleteTarget.value = undefined
  deleting.value = true
  deletingReportID.value = report.id
  deleteError.value = ""
  try {
    if (report.trigger === "schedule" || report.backendStored) {
      await workbenchMcpAPI(
        `${report.kind === "load" ? "execution/load" : "automation/reports"}/${encodeURIComponent(report.id)}/delete`,
        {}
      )
      deletedScheduledIDs.add(report.id)
      scheduledReports.value = scheduledReports.value.filter(
        (item) => item.id !== report.id
      )
      if (props.kind !== "load") emit("summaries", scheduledReports.value)
      await remove(report.id)
    } else {
      await remove(report.id)
      if (report.runTabID && report.automation?.status === "paused") {
        const [{ getService }, { TestRunnerService }] = await Promise.all([
          import("~/modules/dioc"),
          import("~/services/test-runner/test-runner.service"),
        ])
        getService(TestRunnerService).discardPausedRun(report.runTabID)
      }
    }
    if (selectedReport.value?.id === report.id) selectedReport.value = undefined
  } catch (failure) {
    deleteError.value = `${t("workbench.report_delete_failed")} · ${(failure as Error).message}`
  } finally {
    deleting.value = false
    deletingReportID.value = ""
  }
}
const refreshScheduled = async (page = loadPage.value) => {
  if (loading.value || controller.signal.aborted) return
  loading.value = true
  const prepared = initialRequest
  initialRequest = undefined
  try {
    let summaries: WorkbenchReport[]
    if (props.kind === "load") {
      const cursor = page > loadPage.value ? nextLoadCursor.value : loadCursors[page]
      if (page > 0 && !cursor) return
      const path = cursor ? `execution/load?cursor=${encodeURIComponent(cursor)}` : "execution/load"
      const result = await workbenchMcpAPI<WorkbenchLoadReportPage>(
        path, undefined, controller.signal
      )
      if (controller.signal.aborted) return
      loadPage.value = page
      loadCursors[page] = cursor ?? undefined
      loadCursors.splice(page + 1)
      nextLoadCursor.value = result.nextCursor
      summaries = result.items
    } else {
      summaries = await (prepared ??
        workbenchMcpAPI<WorkbenchReport[]>("automation/reports", undefined, controller.signal))
    }
    if (controller.signal.aborted) return
    scheduledReports.value = summaries.filter((report) => !deletedScheduledIDs.has(report.id))
    if (props.kind !== "load") emit("summaries", scheduledReports.value)
    error.value = ""
  } catch (failure) {
    if (!controller.signal.aborted) error.value = (failure as Error).message
  } finally {
    loading.value = false
    if (!controller.signal.aborted && initialLoading.value) {
      initialLoading.value = false
      emit("loaded")
    }
  }
}
useWorkbenchLiveQuery(["automation"], () => refreshScheduled(), {
  available: !!props.kind && workbenchSchedulesAvailable(),
  immediate: true,
  skipInitial: hasInitialResult,
})
onBeforeUnmount(() => {
  controller.abort()
})
</script>

<style scoped>
.workbench-report-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
}
.report-open {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  grid-template-areas: "identity summary detail";
  align-items: center;
  gap: 12px;
}
.report-identity {
  grid-area: identity;
}
.report-summary {
  grid-area: summary;
}
.report-detail {
  grid-area: detail;
}
@media (max-width: 640px) {
  .report-open {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "identity detail"
      "summary detail";
  }
}
</style>
