<template>
  <section
    v-if="detailID"
    class="flex min-h-0 flex-1 flex-col overflow-hidden bg-primary"
    data-testid="automation-result-page"
  >
    <header
      class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-divider px-5 py-3"
    >
      <HoppButtonSecondary
        :label="t('workbench.back_to_automation')"
        :aria-label="t('workbench.back_to_automation')"
        :icon="IconArrowLeft"
        @click="router.push('/automation')"
      />
      <span class="text-secondaryLight">{{
        report
          ? new Date(report.createdAt).toLocaleString()
          : t("workbench.automation")
      }}</span>
    </header>
    <div
      v-if="report"
      class="flex items-center gap-4 border-b border-divider px-5 py-4"
      role="status"
      data-testid="automation-report-summary"
    >
      <span>{{ t(runStatusLabel) }}</span>
      <span class="text-secondaryLight">
        {{ report.summary.completed }}<template v-if="report.automation?.totalRequests">
          / {{ report.automation.totalRequests }}
        </template> {{ t("workbench.requests") }}
      </span>
      <span v-if="report.automation" class="text-secondaryLight">
        {{ report.automation.passedTests }} {{ t("workbench.report_passed") }} ·
        {{ report.automation.failedTests }} {{ t("workbench.failed") }}
      </span>
      <AutomationRunControls v-if="!viewTab" :report="report" prominent />
    </div>
    <p
      v-if="error && (viewTab || report)"
      role="alert"
      class="px-5 py-2 text-red-500"
    >
      {{ t("workbench.refresh_failed") }} · {{ error }}
    </p>
    <details
      v-if="report?.events?.length"
      class="border-b border-divider px-5 py-2"
    >
      <summary>{{ t("workbench.recovery_events") }}</summary>
      <p
        v-for="(event, index) in report.events"
        :key="index"
        class="py-1 text-secondaryLight"
      >
        {{ new Date(event.at).toLocaleString() }} ·
        {{ t(`workbench.recovery_event_${event.action}`) }}
      </p>
    </details>
    <HttpTestRunner
      v-if="viewTab"
      :key="viewTab.id"
      :model-value="viewTab"
      :readonly="!!reportID"
      :report="report"
      @update:model-value="updateTab"
    />
    <WorkbenchState
      v-else-if="(!reportInProgress && loading) || deferredRun"
      kind="loading"
      :title="t('state.loading')"
    />
    <WorkbenchState v-else-if="runID && tabs.tabLoadErrors.has(runID)" kind="error" :title="t('workbench.load_failed')" :detail="tabs.tabLoadErrors.get(runID)">
      <HoppButtonSecondary :label="t('action.retry')" @click="tabs.ensureTabLoaded(runID)" />
    </WorkbenchState>
    <WorkbenchState
      v-else-if="!report"
      :kind="error ? 'error' : 'empty'"
      :title="t('workbench.report_unavailable')"
      :description="
        error
          ? t('workbench.load_failed_description')
          : t('workbench.report_unavailable_description')
      "
      :detail="error"
    >
      <HoppButtonSecondary
        v-if="error && reportID"
        :label="t('action.retry')"
        outline
        @click="refreshReport(reportID)"
      />
    </WorkbenchState>
  </section>
  <WorkbenchPage v-if="visitedOverview" v-show="!detailID">
    <header class="workbench-page-header">
      <div>
        <h1 class="text-xl font-semibold text-secondaryDark">
          {{ t("workbench.automation") }}
        </h1>
        <p class="mt-2 text-secondaryLight">
          {{ t("workbench.tests_description") }}
        </p>
      </div>
    </header>
    <WorkbenchSavedPlans
      kind="automation"
      allow-scheduling
      hide-heading
      :backend-reports="backendReports"
      :checking-run-status="checkingRunStatus"
      :initial-data="initialOverview"
      :load-initial-data="loadAutomationOverview"
    />
    <WorkbenchReports
      kind="automation"
      :initial-request="route.meta?.automationReports"
      @summaries="backendReports = $event"
      @loaded="checkingRunStatus = false"
    />
  </WorkbenchPage>
</template>

<script setup lang="ts">
import { useWorkbenchLiveQuery } from "~/composables/workbenchLive"
import { provideWorkbenchLive } from "~/composables/workbenchLive"
import WorkbenchPage from "~/components/workbench/Page.vue"
import WorkbenchReports from "~/components/workbench/Reports.vue"
import WorkbenchSavedPlans from "~/components/workbench/SavedPlans.vue"
import AutomationRunControls from "~/components/workbench/AutomationRunControls.vue"
import { computed, defineAsyncComponent, ref, watch, onBeforeUnmount } from "vue"
import { useRoute, useRouter } from "vue-router"
import { useService } from "dioc/vue"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import type { HoppTab } from "~/services/tab"
import type { HoppTestRunnerDocument } from "~/helpers/tab/document"
import {
  useWorkbenchReports,
  type WorkbenchReport,
} from "~/composables/workbenchReports"
import { savedReportTab } from "~/helpers/test-runner/saved-report"
import {
  workbenchMcpAPI,
  workbenchSchedulesAvailable,
} from "~/helpers/workbench-mcp"
import WorkbenchState from "~/components/workbench/State.vue"
import IconArrowLeft from "~icons/lucide/arrow-left"
import { useI18n } from "~/composables/i18n"
import { loadAutomationOverview, takeWorkbenchPageData } from "~/helpers/workbench-page-data"

provideWorkbenchLive()
const HttpTestRunner = defineAsyncComponent(() =>
  import("~/components/http/test/Runner.vue").then(({ default: runner }) => runner)
)
const t = useI18n()
const route = useRoute(),
  router = useRouter(),
  tabs = useService(WorkspaceTabsService)
const { reports, ready } = useWorkbenchReports()
const initialOverview = ref(takeWorkbenchPageData("/automation"))
const backendReports = ref<WorkbenchReport[]>([])
const checkingRunStatus = ref(workbenchSchedulesAvailable())
const runTabs = computed(() =>
  tabs
    .getActiveTabs()
    .value.filter(
      (tab): tab is HoppTab<HoppTestRunnerDocument> =>
        tab.document.type === "test-runner"
    )
)
const pageQuery = ref(route.query)
watch(() => route.query, (query) => {
  if (route.path === "/automation") pageQuery.value = query
})
const runID = computed(() =>
  typeof pageQuery.value.run === "string" ? pageQuery.value.run : ""
)
const reportID = computed(() =>
  typeof pageQuery.value.report === "string" ? pageQuery.value.report : ""
)
const detailID = computed(() => runID.value || reportID.value)
const visitedOverview = ref(!detailID.value)
watch(detailID, (id) => {
  if (id || visitedOverview.value) return
  initialOverview.value = takeWorkbenchPageData("/automation")
  visitedOverview.value = true
})
watch(
  [runID, tabs.getActiveTabs()],
  ([id, windows]) => {
    if (route.path !== "/automation") return
    if (
      id &&
      windows.some((window) => window.id === id) &&
      tabs.currentTabID.value !== id
    )
      tabs.setActiveTab(id)
    if (id) void tabs.ensureTabLoaded(id)
  },
  { immediate: true }
)
const report = ref<WorkbenchReport>(),
  archivedTab = ref<HoppTab<HoppTestRunnerDocument>>()
const localReport = computed(() =>
  reports.value.find(
    (item) => item.id === reportID.value && item.kind === "automation"
  )
)
const inProgress = (value?: WorkbenchReport) =>
  value?.backendStored === true &&
  ["queued", "preparing", "running", "pausing"].includes(
    value.automation?.status ?? ""
  )
const reportInProgress = computed(() => inProgress(report.value))
const runStatusLabel = computed(() => {
  const status = report.value?.automation?.status ?? report.value?.status
  if (status === "queued" || status === "preparing" || status === "running")
    return `workbench.manual_run_${status}`
  if (status === "pausing" || status === "paused" || status === "interrupted")
    return `workbench_live.${status}`
  if (status === "stopped") return "workbench.report_stopped"
  return report.value?.summary.failed || report.value?.errorDetails?.length ||
    ["error", "failed", "timeout", "runner_error"].includes(status ?? "")
    ? "workbench_live.failed"
    : "workbench_live.completed"
})
const loading = ref(false),
  error = ref("")
const deferredRun = computed(() => !tabs.tabLoadErrors.has(runID.value) &&
  tabs.getActiveTabs().value.some((tab) => tab.id === runID.value && tab.document.type === "deferred"))
const viewTab = computed(() =>
  reportID.value
    ? archivedTab.value
    : runTabs.value.find((tab) => tab.id === runID.value)
)
const updateTab = (tab: HoppTab<HoppTestRunnerDocument>) => {
  if (reportID.value) archivedTab.value = tab
  else tabs.updateTab(tab)
}
let controller: AbortController | undefined
let currentReportID = ""
let loadedDetail: WorkbenchReport | undefined
let detailReadAt = 0
let detailTimer: ReturnType<typeof setTimeout> | undefined
const detailRefreshInterval = 750
function clearDetailTimer() {
  clearTimeout(detailTimer)
  detailTimer = undefined
}

function showSummary(summary: WorkbenchReport) {
  const status = summary.automation?.status
  if (archivedTab.value && (status === "running" || status === "pausing"))
    archivedTab.value.document.status = status
  report.value = loadedDetail
    ? {
        ...loadedDetail,
        summary: summary.summary,
        automation: summary.automation,
        notification: summary.notification,
        canResume: summary.canResume,
        uncertainRequest: summary.uncertainRequest,
      }
    : summary
}

const refreshReport = async (id: string) => {
  controller?.abort()
  controller = new AbortController()
  const signal = controller.signal
  if (currentReportID !== id) {
    currentReportID = id
    clearDetailTimer()
    loadedDetail = undefined
    detailReadAt = 0
    report.value = backendReports.value.find((item) => item.id === id)
    archivedTab.value = undefined
  }
  error.value = ""
  if (!id) return
  loading.value = !report.value
  try {
    let found = localReport.value
    if (!found && workbenchSchedulesAvailable()) {
      const path = `automation/reports/${encodeURIComponent(id)}`
      try {
        const summary = await workbenchMcpAPI<WorkbenchReport>(
          `${path}?summary=1`,
          undefined,
          signal
        )
        if (signal.aborted) return
        showSummary(summary)
        if (inProgress(summary)) {
          if (
            summary.summary.completed === (loadedDetail?.summary.completed ?? 0)
          )
            return

          // Several progress events can arrive per request. Only refresh the
          // results when the completed count changes and batch nearby updates.
          const remaining =
            detailRefreshInterval - (performance.now() - detailReadAt)
          if (loadedDetail && remaining > 0) {
            detailTimer ??= setTimeout(() => {
              detailTimer = undefined
              liveQuery.invalidate()
            }, remaining)
            return
          }
        } else if (
          loadedDetail &&
          loadedDetail.updatedAt === summary.updatedAt &&
          loadedDetail.automation?.status === summary.automation?.status
        ) {
          return
        }
        clearDetailTimer()
        const count = loadedDetail?.steps?.length ?? 0
        const detail = await workbenchMcpAPI<WorkbenchReport & { stepOffset?: number }>(
          count ? `${path}?after=${count}` : path, undefined, signal
        )
        found = detail.stepOffset === count && count
          ? { ...detail, steps: [...(loadedDetail?.steps ?? []), ...(detail.steps ?? [])] }
          : detail
        if (!signal.aborted) detailReadAt = performance.now()
      } catch (failure) {
        if (signal.aborted) return
        await ready
        found = localReport.value
        if (!found) throw failure
      }
    } else if (!found) {
      await ready
      found = localReport.value
    }
    if (signal.aborted) return
    report.value = found
    if (found) {
      archivedTab.value = savedReportTab(
        found,
        loadedDetail && archivedTab.value
          ? { report: loadedDetail, tab: archivedTab.value }
          : undefined
      )
      loadedDetail = found
    }
  } catch (failure) {
    if (!signal.aborted) error.value = (failure as Error).message
  } finally {
    if (!signal.aborted) loading.value = false
  }
}
watch(
  [reportID, localReport],
  ([id]) => {
    void refreshReport(id)
  },
  { immediate: true }
)
const liveQuery = useWorkbenchLiveQuery(
  ["automation"],
  async () => {
    if (reportID.value) await refreshReport(reportID.value)
  },
  { available: workbenchSchedulesAvailable() }
)
onBeforeUnmount(() => {
  clearDetailTimer()
  controller?.abort()
})
</script>
