<template>
  <section class="workbench-panel mb-6 p-5">
    <div v-if="!hideHeading" class="mb-3 flex flex-wrap items-center gap-3">
      <h2 class="mr-auto font-semibold text-secondaryDark">
        {{ t("workbench_mcp.saved_plans") }} ·
        {{ t(`workbench_mcp.entities.${kind}`) }}
      </h2>
      <HoppButtonSecondary
        v-if="managePlans"
        :label="t('workbench_schedule.new')"
        :disabled="!canCreatePlan"
        @click="openNewPlan"
      />
    </div>
    <WorkbenchLoadingRows
      v-if="initialLoading && !plans.length"
      :panel="false"
      :kind="kind"
      data-testid="automation-plans-loading"
    />
    <WorkbenchState
      v-else-if="error && !plans.length"
      kind="error"
      :title="t('workbench.load_failed')"
      :description="t('workbench.load_failed_description')"
      :detail="error"
    >
      <HoppButtonSecondary
        :label="t('action.retry')"
        outline
        @click="refresh"
      />
    </WorkbenchState>
    <WorkbenchState
      v-else-if="!plans.length"
      :title="t('workbench_mcp.no_plans')"
      :icon="IconWorkflow"
    />
    <p v-else-if="error" role="alert" class="mb-3 text-red-500">
      {{
        errorSource === "refresh"
          ? t("workbench.refresh_failed")
          : t("workbench_mcp.statuses.failed")
      }}
      <span class="block break-words text-xs">{{ error }}</span>
    </p>
    <p v-if="scheduleError" role="alert" class="mb-3 text-sm text-red-500">
      {{ t("workbench_schedule.load_failed") }}
      <button type="button" class="ml-2 underline" @click="refreshSchedules().catch(() => {})">
        {{ t("action.retry") }}
      </button>
      <span class="block break-words text-xs">{{ scheduleError }}</span>
    </p>
    <div
      v-for="plan in orderedPlans"
      :key="plan.id"
      class="flex flex-col items-stretch gap-3 border-b border-dividerLight py-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div class="min-w-0 flex-1">
        <h3 class="truncate font-medium text-secondaryDark">
          {{
            kind === "automation" && plan.config?.dimension
              ? t(`workbench_schedule.dimension_${plan.config.dimension}`)
              : plan.name
          }}
        </h3>
        <p class="mt-1 min-h-4 break-words text-xs text-secondaryLight">
          <span v-if="kind === 'automation' && emptyAutomationPlan(plan)" class="text-amber-600">
            {{ t("workbench_schedule.needs_setup") }}
          </span>
          <template v-else-if="schedules[plan.id]?.nextRunAt">
            {{
              t("workbench_schedule.next_run", {
                time: new Date(schedules[plan.id].nextRunAt!).toLocaleString(),
              })
            }}
            · {{ scheduleEnvironment(schedules[plan.id].environmentID) }}
          </template>
          <template v-else>
            {{
              kind === "automation" && plan.config?.selectedCaseIDs
                ? t("automation_cases.summary", {
                    count: plan.config.selectedCaseIDs.length,
                    iterations: plan.config.iterations ?? 1,
                  })
                : kind === "automation"
                  ? t("ui_detail.plan_summary", {
                      iterations: plan.config?.iterations ?? 1,
                      delay: plan.config?.delay ?? 0,
                    })
                  : (plan.url ?? plan.name)
            }}
          </template>
        </p>
        <p
          v-if="kind === 'automation'"
          role="status"
          class="mt-1 min-h-4 break-words text-xs"
          :class="
            statusForPlan(plan.id)?.status === 'failed'
              ? 'text-red-500'
              : statusForPlan(plan.id)?.status === 'preparing'
                ? 'text-secondaryLight'
                : 'text-green-600'
          "
        >
          <span v-if="statusForPlan(plan.id) && !runStates[plan.id]"
            >{{ t("workbench.manual_run_latest") }} ·
          </span>
          {{ statusForPlan(plan.id) ? t(`workbench.manual_run_${statusForPlan(plan.id)?.status}`) : '' }}
          <span v-if="statusForPlan(plan.id)?.message">
            · {{ statusForPlan(plan.id)?.message }}
          </span>
        </p>
        <p
          v-if="deletingPlanID === plan.id"
          role="status"
          class="mt-1 text-xs text-secondaryLight"
        >
          {{ t("workbench_schedule.deleting") }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <HoppButtonSecondary
          :label="
            kind === 'automation'
              ? t('workbench_schedule.settings')
              : kind === 'load_test'
                ? t('workbench.open_load_test')
                : t('workbench.open_websocket')
          "
          :disabled="loading"
          outline
          @pointerenter="prepareSettings(plan)"
          @focus="prepareSettings(plan)"
          @pointerleave="clearPreparedCatalog"
          @blur="clearPreparedCatalog"
          @click="load(plan)"
        />
        <HoppButtonPrimary
          v-if="kind === 'automation'"
          :label="t('test.run')"
          :disabled="
            emptyAutomationPlan(plan) ||
            checkingRunStatus ||
            runStates[plan.id]?.status === 'preparing' ||
            (automationScheduling &&
              ['queued', 'preparing'].includes(
                statusForPlan(plan.id)?.status ?? ''
              )) ||
            pendingRunners.some((pending) => pending.plan.id === plan.id)
          "
          :loading="runStates[plan.id]?.status === 'preparing'"
          @click="load(plan, true)"
        />
        <HoppButtonSecondary
          v-if="managePlans"
          :label="t('action.delete')"
          :disabled="loading"
          :loading="deletingPlanID === plan.id"
          @click="deleteTarget = plan"
        />
      </div>
    </div>
    <HoppSmartConfirmModal
      :show="!!deleteTarget"
      :title="
        t('workbench_schedule.delete_confirm', { name: deleteTarget?.name })
      "
      @hide-modal="deleteTarget = undefined"
      @resolve="deletePlan"
    />
    <AutomationScheduleEditor
      v-if="scheduleEditor"
      :plan="scheduleEditor.plan"
      :schedule="
        scheduleEditor.plan ? schedules[scheduleEditor.plan.id] : undefined
      "
      :verify-plan="verifyAutomationPlan"
      :initial-catalog="scheduleEditor.catalog"
      @close="scheduleEditor = undefined"
      @saved="scheduleSaved"
    />
    <HttpTestRunnerModal
      v-for="pending in pendingRunners"
      :key="pending.key"
      :collection-runner-data="pending.runner"
      :run-name="pending.plan.name"
      :prev-config="pending.plan.config"
      :initial-selection="pending.selection"
      auto-run
      background-run
      @hide-modal="closeRunner(pending.key)"
      @run-created="startBackgroundRun(pending, $event)"
      @run-failed="failBackgroundRun(pending, $event)"
    />
    <HoppSmartModal
      v-if="request && selected"
      dialog
      :title="selected.name"
      styles="sm:max-w-4xl"
      @close="request = undefined"
    >
      <template #body
        ><WorkbenchLoadTestPanel
          :request="request"
          :inherited="inherited"
          :initial-config="selected.config"
      /></template>
    </HoppSmartModal>
  </section>
</template>
<script setup lang="ts">
import { v4 as uuidV4 } from "uuid"
import { useWorkbenchLiveQuery } from "~/composables/workbenchLive"
import type { AutomationOverview } from "~/helpers/workbench-page-data"
import WorkbenchState from "~/components/workbench/State.vue"
import WorkbenchLoadingRows from "./LoadingRows.vue"
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from "vue"
import { isEqual } from "lodash-es"
import { useService } from "dioc/vue"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import IconWorkflow from "~icons/lucide/workflow"
import { useRouter } from "vue-router"
import { emptyAutomationPlan, getAutomationConfig, type HoppRESTRequest } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import { useWorkbenchCollections } from "~/composables/workbenchCollections"
import {
  listWorkbenchConfigs,
  loadAutomationCaseCatalog,
  workbenchMcpAPI,
  workbenchSchedulesAvailable,
  type AutomationSchedule,
  type AutomationCaseCatalog,
  type SavedWorkbenchPlan,
} from "~/helpers/workbench-mcp"
import { getRequestSelectionID } from "~/helpers/runner/selection"
import { reportFailureCount } from "~/helpers/runner/outcome"
import { cascadeParentCollectionForProperties } from "~/newstore/collections"
import {
  environmentsStore,
  setSelectedEnvironmentIndex,
} from "~/newstore/environments"
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import AutomationScheduleEditor from "./AutomationSchedule.vue"
import type { CollectionRunnerData } from "~/components/http/test/RunnerModal.vue"
import {
  useWorkbenchReports,
  type WorkbenchReport,
} from "~/composables/workbenchReports"
import type { InitialEnvironmentState } from "~/helpers/RequestRunner"
import type { HoppTab } from "~/services/tab"
import type { HoppTestRunnerDocument } from "~/helpers/tab/document"

const loadRunnerModal = () =>
  import("~/components/http/test/RunnerModal.vue").then(({ default: component }) => component)
const HttpTestRunnerModal = defineAsyncComponent(loadRunnerModal)
const WorkbenchLoadTestPanel = defineAsyncComponent(() => import("./LoadTestPanel.vue"))
const props = defineProps<{
  kind: "automation" | "load_test" | "websocket"
  revision?: string
  allowScheduling?: boolean
  hideHeading?: boolean
  backendReports?: WorkbenchReport[]
  checkingRunStatus?: boolean
  initialData?: AutomationOverview
  loadInitialData?: () => Promise<AutomationOverview | undefined>
}>()
const t = useI18n(),
  router = useRouter()
const { entries } = useWorkbenchCollections()
const tabs = useService(WorkspaceTabsService)
const { reports } = useWorkbenchReports()
type RunStatus =
  "queued" | "preparing" | "running" | "succeeded" | "failed" | "paused"
const runStates = ref<Record<string, { status: RunStatus; message?: string }>>(
  {}
)
const startingRunTabs = ref<Record<string, string>>({})
const requestIDs = new Map<string, string>()
const submittedRuns = new Map<string, string>()
const setRunState = (id: string, status: RunStatus, message?: string) => {
  runStates.value = { ...runStates.value, [id]: { status, message } }
}
const statusForPlan = (planID: string): { status: RunStatus; message?: string } | undefined => {
  if (runStates.value[planID]) return runStates.value[planID]
  if (startingRunTabs.value[planID]) return { status: "running" as const }
  const latest = [...(props.backendReports ?? []), ...reports.value]
    .filter(
      (report) =>
        report.kind === "automation" &&
        (report.planID ?? report.source?.planID) === planID
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  if (!latest) return undefined
  const status = latest.automation?.status
  if (status === "queued" || status === "preparing") return { status }
  if (["running", "pausing"].includes(status ?? ""))
    return { status: "running" as const }
  if (
    ["paused", "stopped", "interrupted"].includes(status ?? "") &&
    (latest.canResume || latest.recovery)
  )
    return { status: "paused" as const }
  if (status === "completed" || status === "passed")
    return {
      status: (reportFailureCount(latest) || latest.errorDetails?.length
        ? "failed"
        : "succeeded") as RunStatus,
    }
  return { status: "failed" as const }
}
watch(reports, () => {
  const pending = { ...startingRunTabs.value }
  for (const [planID, tabID] of Object.entries(pending))
    if (reports.value.some((report) => report.runTabID === tabID))
      delete pending[planID]
  startingRunTabs.value = pending
})
function reconcileSubmittedRuns() {
  for (const [planID, id] of submittedRuns) {
    if (!props.backendReports?.some((report) => report.id === id)) continue
    submittedRuns.delete(planID)
    const states = { ...runStates.value }
    delete states[planID]
    runStates.value = states
  }
}
watch(() => props.backendReports, reconcileSubmittedRuns)

async function enqueuePlan(planID: string) {
  const requestID = requestIDs.get(planID) ?? uuidV4()
  requestIDs.set(planID, requestID)
  try {
    const accepted = await workbenchMcpAPI<{ id: string; status: string }>(
      "automation/runs",
      { planID, requestID },
      controller.signal
    )
    if (!alive) return
    requestIDs.delete(planID)
    submittedRuns.set(planID, accepted.id)
    setRunState(planID, accepted.status === "running" ? "running" : "queued")
    reconcileSubmittedRuns()
  } catch (cause) {
    if (alive) setRunState(planID, "failed", (cause as Error).message)
  }
}
type PendingRunner = {
  key: string
  plan: SavedWorkbenchPlan
  runner: CollectionRunnerData
  selection?: string[]
  environment: InitialEnvironmentState
}
const pendingRunners = ref<PendingRunner[]>([])
const closeRunner = (key: string) => {
  pendingRunners.value = pendingRunners.value.filter((item) => item.key !== key)
}
const failBackgroundRun = (pending: PendingRunner, message: string) => {
  setRunState(pending.plan.id, "failed", message)
  closeRunner(pending.key)
}
const startBackgroundRun = (
  pending: PendingRunner,
  tab: HoppTab<HoppTestRunnerDocument>
) => {
  closeRunner(pending.key)
  startingRunTabs.value = {
    ...startingRunTabs.value,
    [pending.plan.id]: tab.id,
  }
  const states = { ...runStates.value }
  delete states[pending.plan.id]
  runStates.value = states
  void import("~/helpers/test-runner/recorded-run")
    .then(({ startRunnerTab }) => startRunnerTab(tab, pending.plan.id, pending.environment))
    .catch((cause) => {
      if (alive) {
        const active = { ...startingRunTabs.value }
        if (active[pending.plan.id] === tab.id) delete active[pending.plan.id]
        startingRunTabs.value = active
        setRunState(pending.plan.id, "failed", (cause as Error).message)
      }
    })
}
const plans = ref<SavedWorkbenchPlan[]>(props.initialData?.plans ?? []),
  selected = ref<SavedWorkbenchPlan>()
const orderedPlans = computed(() => {
  if (props.kind !== "automation") return plans.value
  const order = ["model", "pricing", "gateway", "sichen"]
  const position = (plan: SavedWorkbenchPlan) => {
    const index = order.indexOf(plan.config?.dimension ?? "")
    return index < 0 ? order.length : index
  }
  return [...plans.value].sort((a, b) => position(a) - position(b))
})
const automationScheduling =
  props.kind === "automation" && workbenchSchedulesAvailable()
const managePlans = props.kind === "automation" && props.allowScheduling
const initialSchedules = props.initialData?.schedules
const schedules = ref<Record<string, AutomationSchedule>>(Object.fromEntries(
  (Array.isArray(initialSchedules) ? initialSchedules : []).map((row) => [row.planID, row])
))
const scheduleEditor = shallowRef<{ plan?: SavedWorkbenchPlan; catalog?: Promise<AutomationCaseCatalog> }>()
let preparedCatalog: {
  plan: SavedWorkbenchPlan
  catalog: Promise<AutomationCaseCatalog>
  controller: AbortController
} | undefined

function clearPreparedCatalog() {
  preparedCatalog?.controller.abort()
  preparedCatalog = undefined
}

function prepareSettings(plan: SavedWorkbenchPlan) {
  if (!automationScheduling || preparedCatalog?.plan === plan) return
  clearPreparedCatalog()
  const controller = new AbortController()
  const catalog = loadAutomationCaseCatalog(plan, controller.signal)
  preparedCatalog = { plan, catalog, controller }
  void catalog.catch(() => {
    if (preparedCatalog?.catalog === catalog) clearPreparedCatalog()
  })
}
let schedulesReady = Array.isArray(initialSchedules)
let pendingSchedules: Promise<void> | undefined
const scheduleError = ref("")
const deleteTarget = ref<SavedWorkbenchPlan>()
const deletingPlanID = ref("")
const loading = ref(false),
  error = ref("")
const canCreatePlan = computed(() =>
  !!managePlans && !loading.value && entries.value.some(({ collection }) =>
    collection.id ||
    (!automationScheduling && collection._ref_id) ||
    collection.requests.some(({ id }) => id)
  )
)

function openNewPlan() {
  if (canCreatePlan.value) scheduleEditor.value = {}
}

defineExpose({ canCreatePlan, openNewPlan })

const initialLoading = ref(!props.initialData)
let loadInitialData = props.initialData ? undefined : props.loadInitialData
const errorSource = ref<"refresh" | "action">("refresh")
const request = shallowRef<HoppRESTRequest>(),
  inherited = shallowRef<HoppInheritedProperty>()
const controller = new AbortController()
let alive = true
const scheduleEnvironment = (id: string | null) =>
  id
    ? (environmentsStore.value.environments.find((env) => env.id === id)
        ?.name ?? t("workbench_mcp.environment_missing"))
    : t("environment.no_environment")

const refreshSchedules = (prepared?: AutomationOverview["schedules"]) => {
  return (pendingSchedules ??= (prepared === undefined
    ? workbenchMcpAPI<AutomationSchedule[]>("automation/schedules", undefined, controller.signal)
    : Promise.resolve(prepared))
    .then((rows) => {
      if (alive) {
        schedules.value = Object.fromEntries(rows.map((row) => [row.planID, row]))
        schedulesReady = true
        scheduleError.value = ""
      }
    })
    .catch((cause: unknown) => {
      if (alive) scheduleError.value = (cause as Error).message || t("workbench.load_failed")
      throw cause
    })
    .finally(() => {
      pendingSchedules = undefined
    }))
}
if (automationScheduling && initialSchedules && !Array.isArray(initialSchedules))
  void refreshSchedules(initialSchedules).catch(() => {})

async function verifyAutomationPlan(id: string, signal: AbortSignal) {
  const [plan] = await Promise.all([
    workbenchMcpAPI<SavedWorkbenchPlan>(
      `configs/automation/${encodeURIComponent(id)}`,
      undefined,
      signal
    ),
    automationScheduling && (pendingSchedules || (!schedulesReady && refreshSchedules())),
  ])
  return { plan, schedule: schedules.value[id] }
}

const refresh = async () => {
  let scheduleUpdate: Promise<void> | undefined
  try {
    const load = loadInitialData
    loadInitialData = undefined
    const initial = load && await load()
    if (!alive) return
    if (automationScheduling)
      scheduleUpdate = refreshSchedules(initial?.schedules).catch(() => {})
    const rows = initial?.plans ??
      await listWorkbenchConfigs<SavedWorkbenchPlan>(props.kind, controller.signal)
    if (alive) {
      plans.value = rows
      if (preparedCatalog) {
        const preparedPlan = preparedCatalog.plan
        const current = plans.value.find(({ id }) => id === preparedPlan.id)
        if (current && isEqual(current, preparedCatalog.plan)) preparedCatalog.plan = current
        else clearPreparedCatalog()
      }
      error.value = ""
    }
  } catch (e) {
    if (alive) {
      errorSource.value = "refresh"
      error.value = (e as Error).message
    }
  } finally {
    initialLoading.value = false
  }
  await scheduleUpdate
}
const deletePlan = async () => {
  const plan = deleteTarget.value
  if (!plan || loading.value) return
  deleteTarget.value = undefined
  deletingPlanID.value = plan.id
  loading.value = true
  try {
    await workbenchMcpAPI(
      `automation/plans/${encodeURIComponent(plan.id)}/delete`,
      {},
      controller.signal
    )
    await refresh()
  } catch (e) {
    if (alive) {
      errorSource.value = "action"
      error.value = (e as Error).message
    }
  } finally {
    deletingPlanID.value = ""
    loading.value = false
  }
}
const load = async (plan: SavedWorkbenchPlan, immediately = false) => {
  if (immediately) {
    if (
      emptyAutomationPlan(plan) ||
      props.checkingRunStatus ||
      runStates.value[plan.id]?.status === "preparing" ||
      pendingRunners.value.some((pending) => pending.plan.id === plan.id)
    )
      return
    setRunState(plan.id, "preparing")
    if (automationScheduling) return enqueuePlan(plan.id)
  } else if (loading.value) return
  else if (props.kind === "automation") {
    const catalog = preparedCatalog?.plan === plan ? preparedCatalog.catalog : undefined
    if (catalog) preparedCatalog = undefined
    else clearPreparedCatalog()
    scheduleEditor.value = { plan, catalog }
    return
  }
  if (!immediately) loading.value = true
  error.value = ""
  try {
    // 按稳定的服务器 ID 重新读取配置，避免加载列表查询后已被删除或修改的旧计划。
    const current = await workbenchMcpAPI<SavedWorkbenchPlan>(
      `configs/${props.kind}/${encodeURIComponent(plan.id)}`,
      undefined,
      controller.signal
    )
    if (!alive) return
    if (immediately && emptyAutomationPlan(current))
      throw new Error(t("workbench_schedule.needs_setup"))
    if (current.environmentID) {
      const index = environmentsStore.value.environments.findIndex(
        (env) => env.id === current.environmentID
      )
      if (index < 0) throw new Error(t("workbench_mcp.environment_missing"))
      setSelectedEnvironmentIndex({ type: "MY_ENV", index })
    } else if (props.kind === "automation") {
      setSelectedEnvironmentIndex({ type: "NO_ENV_SELECTED" })
    }
    const currentPlan =
      props.kind === "automation"
        ? {
            ...current,
            config: getAutomationConfig(current.config),
          }
        : current
    if (props.kind === "automation") {
      // Saved plans select case IDs; each manual run loads current case bodies.
      if (currentPlan.config?.selectedCaseIDs)
        currentPlan.config.requestCases = undefined
      let selection: string[] | undefined
      let runnerData: CollectionRunnerData
      // The runner resolves selected requests from the server. They may not
      // have been loaded into the navigation tree yet.
      if (currentPlan.config?.selectedRequestIDs?.length) {
        runnerData = {
          type: "my-collections",
          collectionID: current.collectionID ?? "",
          collectionIndex: "",
        }
      } else {
        const entry = entries.value.find(({ collection }) =>
          current.requestID
            ? collection.requests.some(
                ({ id, _ref_id }) => (id ?? _ref_id) === current.requestID
              )
            : (collection.id ?? collection._ref_id) === current.collectionID
        )
        if (current.requestID) {
          const index =
            entry?.collection.requests.findIndex(
              ({ id, _ref_id }) => (id ?? _ref_id) === current.requestID
            ) ?? -1
          if (!entry || index < 0)
            throw new Error(t("workbench_schedule.request_missing"))
          selection = [
            getRequestSelectionID(entry.collection.requests[index], [index]),
          ]
        }
        if (!entry?.collection._ref_id)
          throw new Error(t("workbench_mcp.collection_missing"))
        runnerData = {
          type: "my-collections",
          collectionID: entry.collection._ref_id,
          collectionIndex: entry.path,
        }
      }
      const [{ captureInitialEnvironmentState }] = await Promise.all([
        import("~/helpers/RequestRunner"),
        loadRunnerModal(),
      ])
      if (!alive) return
      pendingRunners.value = [
        ...pendingRunners.value,
        {
          key: uuidV4(),
          plan: currentPlan,
          runner: runnerData,
          selection,
          environment: captureInitialEnvironmentState(),
        },
      ]
    } else if (props.kind === "load_test") {
      selected.value = currentPlan
      const saved = await workbenchMcpAPI<{
        request: HoppRESTRequest
        collectionID: string
      }>(
        `configs/request/${encodeURIComponent(current.requestID!)}`,
        undefined,
        controller.signal
      )
      if (!alive) return
      const entry = entries.value.find(
        (entry) =>
          (entry.collection.id ?? entry.collection._ref_id) ===
          saved.collectionID
      )
      inherited.value = entry
        ? cascadeParentCollectionForProperties(entry.path, "rest", true)
        : undefined
      request.value = saved.request
    } else {
      await tabs.openWebSocketTab(
        {
          endpoint: current.url!,
          protocols: (current.protocols ?? []).map((value) => ({
            value,
            active: true,
          })),
        },
        current.name
      )
      await router.push("/")
    }
  } catch (e) {
    if (alive) {
      const message = (e as Error).message
      errorSource.value = "action"
      error.value = message
      if (immediately) setRunState(plan.id, "failed", message)
    }
  } finally {
    if (!immediately) loading.value = false
  }
}
watch(() => props.revision, refresh)
const scheduleSaved = () => {
  scheduleEditor.value = undefined
  void refresh()
}
useWorkbenchLiveQuery(["plans"], refresh, {
  blocked: computed(() => !!scheduleEditor.value),
  skipInitial: !!props.initialData,
})
onBeforeUnmount(() => {
  alive = false
  controller.abort()
  clearPreparedCatalog()
})
</script>
