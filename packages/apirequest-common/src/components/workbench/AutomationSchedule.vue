<template>
  <FormFrame
    wide
    :embedded="embedded"
    :title="
      plan
        ? `${t('workbench_schedule.settings')} · ${plan.name}`
        : t('workbench_schedule.new')
    "
    @close="!saving && emit('close')"
  >
    <template #body>
      <form
        id="workbench-automation-schedule"
        ref="form"
        class="grid gap-6 md:grid-cols-2"
        :inert="saving"
        :aria-busy="saving"
        @submit.prevent="save()"
      >
        <label class="block min-w-0 space-y-1 md:col-span-2">
          <span>{{ t("workbench_schedule.plan_name") }}</span>
          <input
            v-model="planName"
            name="planName"
            class="input w-full"
            type="text"
            required
            pattern=".*\S.*"
            :disabled="saving"
          />
        </label>
        <div class="min-w-0" :aria-busy="catalogLoading">
          <p v-if="catalogLoading && !catalogReady" role="status" class="text-sm text-secondaryLight">
            {{ t("automation_cases.title") }} · {{ t("state.loading") }}
          </p>
          <p v-if="planError || catalogError" role="alert" class="text-sm text-red-500">
            {{ planError || catalogError }}
            <button type="button" class="ml-2 underline" @click="loadCatalog">
              {{ t("action.retry") }}
            </button>
          </p>
          <AutomationCaseSelector
            v-if="catalogReady"
            :model-value="selectedKeys"
            :raw-requests="rawRequestIDs"
            :collections="selectorCollections"
            :cases="availableCases"
            :remote="!nativeCases"
            :complete="catalogComplete"
            plan-editor
            :follow-selection="plan?.config?.followSelection"
            :loaded-folders="loadedFolders"
            :loaded-requests="loadedRequests"
            :loading-folders="loadingFolders"
            :failed-folders="failedFolders"
            :searching="catalogSearching"
            :selecting-group="selectingCaseGroup"
            @update:model-value="updateSelection"
            @browse-folder="loadFolder"
            @search="catalogSearch = $event"
            @select-group="selectCaseGroup"
          />
          <p v-if="failedCaseGroup" role="alert" class="mt-2 text-sm text-red-500">
            {{ caseGroupError }}
            <button type="button" class="ml-2 underline" @click="selectCaseGroup(failedCaseGroup)">
              {{ t("action.retry") }}
            </button>
          </p>
          <p
            v-if="catalogBrowseError"
            role="alert"
            class="mt-2 text-sm text-red-500"
          >
            {{ catalogBrowseError }}
          </p>
          <p
            v-if="missingSelectedCases.length"
            role="alert"
            class="mt-2 text-sm text-red-500"
          >
            {{ t("workbench_schedule.request_missing") }} ·
            {{ missingSelectedCases.length }}
          </p>
        </div>
        <fieldset
          class="min-w-0 space-y-4"
          :aria-busy="planLoading"
        >
          <label class="block space-y-1">
            <span>{{ t("workbench_schedule.environment") }}</span>
            <WorkbenchSelect
              v-model="environmentID"
              :label="t('workbench_schedule.environment')"
              :options="environmentOptions"
            />
          </label>
          <p
            v-if="schedulingAvailable && type !== 'off' && environmentID"
            class="text-xs text-secondaryLight"
          >
            {{ t("workbench_schedule.values_notice") }}
          </p>
          <fieldset class="space-y-3 border-t border-divider pt-4">
            <legend class="font-semibold">
              {{ t("collection_runner.run_config") }}
            </legend>
            <div class="grid gap-3 sm:grid-cols-2">
              <label class="block space-y-1">
                <span>{{ t("collection_runner.iterations") }}</span>
                <input
                  v-model.number="config.iterations"
                  name="iterations"
                  type="number"
                  class="input w-full"
                  min="1"
                  :max="automationLimits.iterations || undefined"
                  step="1"
                  required
                />
              </label>
              <label class="block space-y-1">
                <span>{{ t("collection_runner.delay") }} · ms</span>
                <input
                  v-model.number="config.delay"
                  name="delay"
                  type="number"
                  class="input w-full"
                  min="0"
                  :max="automationLimits.delay"
                  step="1"
                  required
                />
              </label>
            </div>
            <div class="flex flex-col items-start gap-3">
              <WorkbenchToggle v-model="config.stopOnError">{{
                t("collection_runner.stop_on_error")
              }}</WorkbenchToggle>
              <WorkbenchToggle v-model="config.persistResponses">{{
                t("collection_runner.persist_responses")
              }}</WorkbenchToggle>
              <WorkbenchToggle v-model="config.executeScripts">{{
                t("collection_runner.execute_scripts")
              }}</WorkbenchToggle>
            </div>
          </fieldset>
          <fieldset
            v-if="schedulingAvailable"
            class="space-y-3 border-t border-divider pt-4"
          >
            <legend class="font-semibold">
              {{ t("automation_webhook.title") }}
            </legend>
            <WorkbenchToggle
              :model-value="config.webhook?.enabled ?? false"
              @update:model-value="setWebhook('enabled', $event)"
            >
              {{ t("automation_webhook.enable") }}
            </WorkbenchToggle>
            <template v-if="config.webhook?.enabled">
              <NotificationChannelPicker
                ref="notificationPicker"
                :model-value="config.webhook.channelIDs"
                @update:model-value="setNotificationChannels"
              />
              <p class="text-xs text-secondaryLight">
                {{ t("automation_webhook.summary_help") }}
              </p>
              <WorkbenchToggle
                :model-value="config.webhook?.includeErrorDetails ?? false"
                @update:model-value="setWebhook('includeErrorDetails', $event)"
              >
                {{ t("automation_webhook.include_details") }}
              </WorkbenchToggle>
              <p class="text-xs text-secondaryLight">
                {{ t("automation_webhook.details_help") }}
              </p>
              <router-link
                to="/settings?tab=notifications"
                class="inline-block text-xs text-accent"
                >{{ t("automation_webhook.configure") }}</router-link
              >
            </template>
          </fieldset>
          <h4
            v-if="schedulingAvailable"
            class="border-t border-divider pt-4 font-semibold"
          >
            {{ t("workbench_schedule.title") }}
          </h4>
          <label v-if="schedulingAvailable" class="block space-y-1">
            <span>{{ t("workbench_schedule.rule") }}</span>
            <WorkbenchSelect
              v-model="type"
              :label="t('workbench_schedule.rule')"
              :options="ruleOptions"
              :disabled="!selectedChoices.length"
            />
          </label>
          <label
            v-if="schedulingAvailable && type === 'interval'"
            class="block space-y-1"
          >
            <span>{{ t("workbench_schedule.minutes") }}</span>
            <input
              v-model.number="minutes"
              type="number"
              class="input w-full"
              min="1"
              required
            />
          </label>
          <div
            v-else-if="schedulingAvailable && type !== 'off'"
            class="space-y-3"
          >
            <label v-if="type === 'weekly'" class="block space-y-1">
              <span>{{ t("workbench_schedule.weekday") }}</span>
              <WorkbenchSelect
                :model-value="String(weekday)"
                :label="t('workbench_schedule.weekday')"
                :options="
                  weekdays.map((day) => ({
                    value: String(day.value),
                    label: day.label,
                  }))
                "
                @update:model-value="weekday = Number($event)"
              />
            </label>
            <label class="block space-y-1">
              <span>{{ t("workbench_schedule.time") }} · {{ timezone }}</span>
              <input v-model="time" type="time" class="input w-full" required />
            </label>
          </div>
          <p v-if="error" role="alert" class="text-red-500">{{ error }}</p>
        </fieldset>
      </form>
    </template>
    <template #footer>
      <span v-if="saving" role="status" class="text-xs text-secondaryLight">
        {{ t("workbench_schedule.saving") }}
      </span>
      <HoppButtonPrimary
        :label="plan ? t('action.save') : t('action.create')"
        type="submit"
        form="workbench-automation-schedule"
        :loading="saving"
        :disabled="
          saving ||
          planLoading ||
          !!planError ||
          catalogLoading ||
          !!catalogError ||
          selectingCaseGroup ||
          !!missingSelectedCases.length ||
          !selectedChoices.length
        "
      />
      <HoppButtonSecondary
        :label="t('action.cancel')"
        :disabled="saving"
        @click="emit('close')"
      />
    </template>
  </FormFrame>
</template>

<script setup lang="ts">
import { serviceLimits } from "~/helpers/service-limits"
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue"
import { isEqual } from "lodash-es"
import { readServiceCapacity } from "~/helpers/service-capacity"
import FormFrame from "./FormFrame.vue"
import WorkbenchSelect from "./Select.vue"
import WorkbenchToggle from "./Toggle.vue"
import AutomationCaseSelector from "./AutomationCaseSelector.vue"
import NotificationChannelPicker from "./NotificationChannelPicker.vue"
import { useWorkbenchRequestCases } from "~/composables/workbenchRequestCases"
import {
  collectionCaseChoices,
  rawRequestChoices,
  rawRequestKey,
  snapshotCases,
  type AutomationCaseGroup,
  type RequestCaseSummary,
} from "~/helpers/request-cases/automation"
import {
  AutomationConfigSchema,
  validScheduleInterval,
  getAutomationConfig,
  type HoppCollection,
} from "@apirequest/data"
import { useService } from "dioc/vue"
import { useI18n } from "~/composables/i18n"
import { useReadonlyStream } from "~/composables/stream"
import { useWorkbenchCollections } from "~/composables/workbenchCollections"
import {
  buildRemoteCollectionTree,
  type RemoteCollectionIndex,
} from "~/helpers/remote-collections"
import { platform } from "~/platform"
import {
  workbenchMcpAPI,
  workbenchSchedulesAvailable,
  automationCatalogSelection as catalogSelection,
  type AutomationCaseCatalog,
  type AutomationSchedule,
  type AutomationScheduleRule,
  type SavedWorkbenchPlan,
} from "~/helpers/workbench-mcp"
import { environments$ } from "~/newstore/environments"
import { CurrentValueService } from "~/services/current-environment-value.service"

const props = defineProps<{
  plan?: SavedWorkbenchPlan
  schedule?: AutomationSchedule
  initialCatalog?: Promise<AutomationCaseCatalog>
  verifyPlan?: (
    id: string,
    signal: AbortSignal
  ) => Promise<{ plan: SavedWorkbenchPlan; schedule?: AutomationSchedule }>
  embedded?: boolean
}>()
const emit = defineEmits<{ (e: "close"): void; (e: "saved"): void }>()
const plan = shallowRef(props.plan)
const t = useI18n()
const schedulingAvailable = workbenchSchedulesAvailable()
const automationLimits = ref({
  iterations: serviceLimits.value.automationMaxIterations,
  delay: serviceLimits.value.automationMaxDelaySeconds * 1000,
})
onMounted(() => {
  if (!schedulingAvailable) return
  void readServiceCapacity()
    .then(({ values }) => {
      automationLimits.value = {
        iterations: values.automationMaxIterations,
        delay: values.automationMaxDelaySeconds * 1000,
      }
    })
    .catch(console.error)
})
const { collections } = useWorkbenchCollections()
const nativeCases = !!(
  import.meta.env.VITE_WORKBENCH_NATIVE || platform.localDesktop
)
const editorCollections = shallowRef<HoppCollection[]>([])
const catalogCases = shallowRef<Record<string, RequestCaseSummary[]>>({})
const catalogRevisions = shallowRef<Record<string, number>>({})
const planLoading = ref(!!(props.plan && props.verifyPlan))
const planError = ref("")
const catalogLoading = ref(!nativeCases)
const catalogReady = ref(nativeCases)
const catalogComplete = ref(false)
const catalogError = ref("")
const catalogBrowseError = ref("")
const catalogSearch = ref("")
const catalogSearching = ref(false)
const loadedFolders = shallowRef(new Set<string>())
const loadedRequests = shallowRef(new Set<string>())
const loadingFolders = ref(new Set<string>())
const failedFolders = ref(new Set<string>())
const selectingCaseGroup = ref(false)
const failedCaseGroup = shallowRef<AutomationCaseGroup>()
const caseGroupError = ref("")
const requestsByID = new Map<
  string,
  RemoteCollectionIndex["requests"][number]
>()
const catalogController = new AbortController()
let preparedCatalog = props.initialCatalog
const selectorCollections = computed(() =>
  nativeCases ? collections.value : editorCollections.value
)
type CatalogScope =
  | { type: "selection"; caseIDs?: string[] }
  | { type: "folder"; collectionID: string; recursive?: boolean }
  | { type: "search"; query: string }

function fetchCatalog(
  selectedRequestIDs: string[],
  scope?: CatalogScope,
  signal = catalogController.signal
) {
  return workbenchMcpAPI<AutomationCaseCatalog>("request-cases/catalog", { selectedRequestIDs, scope }, signal)
}

function applyCatalog(
  result: Awaited<ReturnType<typeof fetchCatalog>>,
  scope?: CatalogScope
) {
  const cases = { ...catalogCases.value }
  const revisions = { ...catalogRevisions.value }
  const coveredRequests = new Set(result.coverage?.requestIDs)
  if (result.coverage) {
    const coveredFolders = new Set(result.coverage.folderIDs)
    const completeRequests = new Set([...loadedRequests.value, ...coveredRequests])
    for (const [id, request] of requestsByID) {
      if (coveredFolders.has(request.collectionID) && !coveredRequests.has(id)) {
        requestsByID.delete(id)
        completeRequests.delete(id)
        delete cases[id]
        delete revisions[id]
      }
    }
    loadedFolders.value = new Set([...loadedFolders.value, ...coveredFolders])
    loadedRequests.value = completeRequests
  }
  for (const request of result.index.requests)
    requestsByID.set(request.id, request)
  const partial = scope?.type === "search" ||
    (scope?.type === "selection" && scope.caseIDs !== undefined)
  for (const id of new Set([...coveredRequests, ...Object.keys(result.revisions), ...Object.keys(result.cases)])) {
    const incoming = result.cases[id] ?? []
    const prior = revisions[id]
    const revision = result.revisions[id] ?? 0
    if (prior !== undefined && prior > revision) continue
    if (scope?.type === "search" && prior !== undefined && prior !== revision) continue
    if (partial && prior === revision) {
      cases[id] = [
        ...new Map(
          [...(cases[id] ?? []), ...incoming].map((entry) => [entry.id, entry])
        ).values(),
      ]
    } else {
      cases[id] = incoming
      if (partial && prior !== undefined) {
        loadedRequests.value = new Set([...loadedRequests.value].filter((requestID) => requestID !== id))
        const folderID = requestsByID.get(id)?.collectionID
        loadedFolders.value = new Set([...loadedFolders.value].filter((id) => id !== folderID))
      }
    }
    revisions[id] = revision
  }
  editorCollections.value = buildRemoteCollectionTree({
    ...result.index,
    requests: [...requestsByID.values()],
  })
  catalogCases.value = cases
  catalogRevisions.value = revisions
}

async function readCatalog(
  selectedRequestIDs: string[],
  scope: CatalogScope,
  signal = catalogController.signal
) {
  const result = await fetchCatalog(selectedRequestIDs, scope, signal)
  if (signal.aborted || catalogController.signal.aborted) return
  applyCatalog(result, scope)
  return result
}

async function loadFolder(collectionID: string) {
  if (loadedFolders.value.has(collectionID) || loadingFolders.value.has(collectionID))
    return
  loadingFolders.value.add(collectionID)
  failedFolders.value.delete(collectionID)
  catalogBrowseError.value = ""
  try {
    await readCatalog([], { type: "folder", collectionID })
  } catch (cause) {
    if (!catalogController.signal.aborted) {
      failedFolders.value.add(collectionID)
      catalogBrowseError.value = (cause as Error).message
    }
  } finally {
    loadingFolders.value.delete(collectionID)
  }
}

async function selectCaseGroup(group: AutomationCaseGroup) {
  if (selectingCaseGroup.value) return
  selectingCaseGroup.value = true
  failedCaseGroup.value = undefined
  const signal = catalogController.signal
  try {
    const scope: CatalogScope = group.kind === "folder"
      ? { type: "folder", collectionID: group.id, recursive: true }
      : { type: "selection" }
    const result = await fetchCatalog(group.kind === "request" ? [group.id] : [], scope)
    if (signal.aborted) return
    const { coverage } = result
    if (!coverage || (group.kind === "request" && !result.index.requests.some(({ id }) => id === group.id)))
      throw new Error(t("workbench_schedule.request_missing"))
    applyCatalog(result, scope)
    const selected = new Set(selectedKeys.value)
    for (const requestID of coverage.requestIDs) {
      if (rawRequestIDs.value.has(requestID)) selected.add(rawRequestKey(requestID))
      for (const entry of catalogCases.value[requestID] ?? []) selected.add(entry.id)
    }
    updateSelection([...selected])
  } catch (cause) {
    if (!signal.aborted) {
      failedCaseGroup.value = group
      caseGroupError.value = (cause as Error).message || t("workbench.load_failed")
    }
  } finally {
    selectingCaseGroup.value = false
  }
}
watch(catalogSearch, (query, _, onCleanup) => {
  catalogBrowseError.value = ""
  catalogSearching.value = false
  if (!query) return
  catalogSearching.value = true
  const searchController = new AbortController()
  const timer = setTimeout(async () => {
    try {
      await readCatalog(
        [],
        { type: "search", query },
        searchController.signal
      )
    } catch (cause) {
      if (!searchController.signal.aborted)
        catalogBrowseError.value = (cause as Error).message
    } finally {
      if (!searchController.signal.aborted) catalogSearching.value = false
    }
  }, 250)
  onCleanup(() => {
    clearTimeout(timer)
    searchController.abort()
  })
})
onBeforeUnmount(() => catalogController.abort())
const environments = useReadonlyStream(environments$, [])
const currentValues = useService(CurrentValueService)
const schedule = shallowRef(props.schedule)
const rule = computed(() => schedule.value?.rule ?? schedule.value?.draftRule)
const type = ref<"off" | AutomationScheduleRule["type"]>(
  props.schedule?.rule?.type ?? "off"
)
const draftType = ref<AutomationScheduleRule["type"]>(rule.value?.type ?? "interval")
watch(
  type,
  (value) => {
    if (value !== "off") draftType.value = value
  },
  { flush: "sync" }
)
function editorConfig(plan?: SavedWorkbenchPlan) {
  return getAutomationConfig(plan?.config)
}
const config = ref(editorConfig(props.plan))
const initialConfig = editorConfig(props.plan)
function setWebhook(key: "enabled" | "includeErrorDetails", value: boolean) {
  config.value.webhook = {
    enabled: false,
    includeErrorDetails: false,
    ...config.value.webhook,
    [key]: value,
  }
}
const notificationPicker = ref<{ validate: () => Promise<boolean> }>()
function setNotificationChannels(channelIDs: string[]) {
  config.value.webhook = {
    enabled: true,
    includeErrorDetails: false,
    ...config.value.webhook,
    channelIDs,
  }
}
const storedCases = useWorkbenchRequestCases()
void storedCases.ready.catch(() => {})
const availableCases = computed(() => {
  const result: Record<string, readonly RequestCaseSummary[]> = {
    ...(nativeCases ? storedCases.cases.value : catalogCases.value),
  }
  for (const [requestID, entries] of Object.entries(
    nativeCases ? (config.value.requestCases ?? {}) : {}
  )) {
    const merged = new Map(
      (result[requestID] ?? []).map((entry) => [entry.id, entry])
    )
    for (const entry of entries) merged.set(entry.id, entry)
    result[requestID] = [...merged.values()]
  }
  return result
})
const allChoices = computed(() =>
  collectionCaseChoices(selectorCollections.value, availableCases.value)
)
const rawChoices = computed(() =>
  rawRequestChoices(selectorCollections.value, availableCases.value,
    nativeCases || catalogComplete.value ? undefined : loadedRequests.value)
)
const rawRequestIDs = computed(() => new Set(rawChoices.value.map(c => c.requestID)))
// 回读时仅把已确认无用例且属于计划的接口标记为原始请求，避免把未加载的用例当作直接执行。
const editedRaw = ref<string[]>()
const selectedRaw = computed(() => {
  if (editedRaw.value) return editedRaw.value
  const saved = plan.value?.config
  if (saved?.casesOnly !== false) return []
  return (saved.selectedRequestIDs ?? []).filter(id => rawRequestIDs.value.has(id))
})
const selectedCaseIDs = ref<string[]>(props.plan?.config?.selectedCaseIDs ?? [])
const selectedKeys = computed(() => [
  ...selectedCaseIDs.value, ...selectedRaw.value.map(rawRequestKey),
])
const missingSelectedCases = computed(() => {
  if (planLoading.value || catalogLoading.value || catalogError.value) return []
  const available = new Set(allChoices.value.map(({ entry }) => entry.id))
  return [
    ...selectedCaseIDs.value.filter(id => !available.has(id)),
    ...selectedRaw.value.filter(id => !rawRequestIDs.value.has(id)),
  ]
})
let initializedSelection = !!props.plan?.config?.selectedCaseIDs
let selectionEdited = false
function updateSelection(ids: string[]) {
  selectionEdited = true
  initializedSelection = true
  const keys = new Set(ids)
  editedRaw.value = rawChoices.value.filter(c => keys.has(c.entry.id)).map(c => c.requestID)
  const raw = new Set(editedRaw.value.map(rawRequestKey))
  selectedCaseIDs.value = ids.filter(id => !raw.has(id))
}
watch(
  [allChoices, catalogLoading, planLoading],
  ([choices, loading, verifying]) => {
    if (loading || verifying || initializedSelection || !choices.length) return
    initializedSelection = true
    const current = plan.value
    if (!current) return
    if (current.config?.selectedRequestIDs) {
      selectedCaseIDs.value = choices
        .filter((choice) =>
          current.config!.selectedRequestIDs!.includes(choice.requestID)
        )
        .map(({ entry }) => entry.id)
      return
    }
    const find = (items: HoppCollection[]): HoppCollection | undefined => {
      for (const item of items) {
        if ((item.id ?? item._ref_id) === current.collectionID) return item
        const nested = find(item.folders)
        if (nested) return nested
      }
    }
    const group = find(selectorCollections.value)
    const scoped = current.requestID
      ? choices.filter((choice) => choice.requestID === current.requestID)
      : group
        ? collectionCaseChoices([group], availableCases.value)
        : []
    selectedCaseIDs.value = scoped.map(({ entry }) => entry.id)
  },
  { immediate: true }
)
const selectedChoices = computed(() => {
  const keys = new Set(selectedKeys.value)
  return [...allChoices.value, ...rawChoices.value].filter(({ entry }) => keys.has(entry.id))
})
const selectedTarget = computed(() => {
  const first = selectedChoices.value[0]
  if (!first) return undefined
  const requests = new Set(
    selectedChoices.value.map((choice) => choice.requestID)
  )
  return {
    id: requests.size === 1 ? first.requestID : first.collectionID,
    collectionID: first.collectionID,
    kind: requests.size === 1 ? ("request" as const) : ("group" as const),
  }
})
// 目录异步载入时只更新默认名，保留手动输入及已有计划名称。
const editedName = ref<string>()
const planName = computed({
  get() {
    if (editedName.value !== undefined) return editedName.value
    if (plan.value) return plan.value.name
    const target = selectedTarget.value
    if (!target) return ""
    const ids = new Set(selectedChoices.value.map(choice => choice.requestID))
    let suggestion = ""
    // 使用目录树中的真实名称，避免按斜杠拆分带路径字符的接口名。
    function visit(group: HoppCollection): number {
      let count = 0
      for (const request of group.requests) {
        if (!ids.has(request.id || request._ref_id || "")) continue
        if (target?.kind === "request") suggestion = request.name
        count++
      }
      for (const child of group.folders) count += visit(child)
      if (!suggestion && count === ids.size) suggestion = group.name
      return count
    }
    for (const group of selectorCollections.value) {
      if (visit(group) && !suggestion) return group.name
      if (suggestion) return suggestion
    }
    return ""
  },
  set(value: string) {
    editedName.value = value
  },
})
const minutes = ref(rule.value?.type === "interval" ? rule.value.minutes : 30)
const time = ref(rule.value && rule.value.type !== "interval" ? rule.value.time : "09:00")
const weekday = ref(rule.value?.type === "weekly" ? rule.value.weekday : 1)
const timezone = ref(
  rule.value && rule.value.type !== "interval"
    ? rule.value.timezone
    : Intl.DateTimeFormat().resolvedOptions().timeZone
)
const draftRule = computed<AutomationScheduleRule | null>(() => {
  if (draftType.value === "interval") {
    return validScheduleInterval(minutes.value)
      ? { type: "interval", minutes: minutes.value }
      : (rule.value ?? null)
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time.value)) return rule.value ?? null
  return draftType.value === "weekly"
    ? { type: "weekly", time: time.value, weekday: weekday.value, timezone: timezone.value }
    : { type: "daily", time: time.value, timezone: timezone.value }
})
const weekdays = Array.from({ length: 7 }, (_, day) => ({
  value: day,
  label: new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2026, 0, 4 + day))),
}))
const environmentID = ref(
  props.schedule
    ? (props.schedule.environmentID ?? "")
    : (props.plan?.environmentID ?? "")
)

function scheduleFields(currentPlan?: SavedWorkbenchPlan, currentSchedule?: AutomationSchedule) {
  const fallback = currentSchedule?.rule ?? currentSchedule?.draftRule
  return {
    rule: {
      type: currentSchedule?.rule?.type ?? ("off" as const),
      draftType: fallback?.type ?? ("interval" as const),
      minutes: fallback?.type === "interval" ? fallback.minutes : 30,
      time: fallback && fallback.type !== "interval" ? fallback.time : "09:00",
      weekday: fallback?.type === "weekly" ? fallback.weekday : 1,
      timezone: fallback && fallback.type !== "interval"
        ? fallback.timezone
        : Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    environmentID: currentSchedule
      ? (currentSchedule.environmentID ?? "")
      : (currentPlan?.environmentID ?? ""),
  }
}
const initialScheduleFields = scheduleFields(props.plan, props.schedule)

// Verification can finish after editing begins. Only replace untouched fields.
function mergeUnedited<T extends object>(current: T, initial: T, latest: T): T {
  return {
    ...latest,
    ...Object.fromEntries(
      Object.entries(current).filter(([key, value]) => !isEqual(value, initial[key as keyof T]))
    ),
  }
}

let catalogLoad = 0
async function loadSelectedCatalog(selection: ReturnType<typeof catalogSelection>) {
  if (nativeCases) return
  const load = ++catalogLoad
  catalogLoading.value = true
  catalogError.value = ""
  try {
    const pending = preparedCatalog
    preparedCatalog = undefined
    const result = await (pending ?? fetchCatalog(...selection))
    if (catalogController.signal.aborted || load !== catalogLoad) return
    applyCatalog(result, selection[1])
    catalogComplete.value = selection[1] === undefined
    catalogReady.value = true
  } catch (cause) {
    if (!catalogController.signal.aborted && load === catalogLoad)
      catalogError.value = (cause as Error).message || t("workbench.load_failed")
  } finally {
    if (!catalogController.signal.aborted && load === catalogLoad)
      catalogLoading.value = false
  }
}

async function loadCatalog() {
  const verify = planLoading.value || !!planError.value
  if (nativeCases && !verify) return
  planLoading.value = verify
  planError.value = ""
  const signal = catalogController.signal
  const initial: ReturnType<typeof catalogSelection> = selectionEdited
    ? [[...new Set(selectedChoices.value.map(({ requestID }) => requestID))],
        { type: "selection", caseIDs: selectedCaseIDs.value }]
    : catalogSelection(plan.value)
  let catalog = loadSelectedCatalog(initial)
  try {
    if (verify && props.plan && props.verifyPlan) {
      const verified = await props.verifyPlan(props.plan.id, signal)
      if (signal.aborted) return
      plan.value = verified.plan
      schedule.value = verified.schedule
      config.value = mergeUnedited(config.value, initialConfig, editorConfig(verified.plan))
      const fields = mergeUnedited({
        rule: {
          type: type.value,
          draftType: draftType.value,
          minutes: minutes.value,
          time: time.value,
          weekday: weekday.value,
          timezone: timezone.value,
        },
        environmentID: environmentID.value,
      }, initialScheduleFields, scheduleFields(verified.plan, verified.schedule))
      type.value = fields.rule.type
      draftType.value = fields.rule.draftType
      minutes.value = fields.rule.minutes
      time.value = fields.rule.time
      weekday.value = fields.rule.weekday
      timezone.value = fields.rule.timezone
      environmentID.value = fields.environmentID
      if (!selectionEdited && !selectingCaseGroup.value) {
        selectedCaseIDs.value = verified.plan.config?.selectedCaseIDs ?? []
        initializedSelection = verified.plan.config?.selectedCaseIDs !== undefined
        const current = catalogSelection(verified.plan)
        if (!isEqual(initial, current)) catalog = loadSelectedCatalog(current)
      }
    }
  } catch (cause) {
    if (!signal.aborted)
      planError.value = (cause as Error).message || t("workbench.load_failed")
  } finally {
    if (!signal.aborted) planLoading.value = false
  }
  await catalog
}
onMounted(loadCatalog)

const saving = ref(false)
const ruleOptions = computed(() => [
  { value: "off" as const, label: t("workbench_schedule.off") },
  ...(["interval", "daily", "weekly"] as const).map((value) => ({
    value,
    label: t(`workbench_schedule.${value}`),
  })),
])
const environmentOptions = computed(() => [
  { value: "", label: t("environment.no_environment") },
  ...(environmentID.value &&
  !environments.value.some(({ id }) => id === environmentID.value)
    ? [
        {
          value: environmentID.value,
          label: t("workbench_mcp.environment_missing"),
        },
      ]
    : []),
  ...environments.value.map((environment) => ({
    value: environment.id,
    label: environment.name,
  })),
])
const error = ref("")
const form = ref<HTMLFormElement>()

const save = async () => {
  const target = selectedTarget.value
  if (
    saving.value ||
    planLoading.value ||
    planError.value ||
    catalogLoading.value ||
    catalogError.value ||
    selectingCaseGroup.value ||
    missingSelectedCases.value.length ||
    !target ||
    !form.value?.reportValidity() ||
    !planName.value.trim()
  )
    return false
  try {
    if (nativeCases) await storedCases.ready
  } catch {
    error.value = t("request_case.load_failed")
    return false
  }
  if (!selectedChoices.value.length) {
    error.value = t("automation_cases.empty")
    return false
  }
  saving.value = true
  error.value = ""
  try {
    if (
      config.value.webhook?.enabled &&
      !(await notificationPicker.value?.validate())
    ) {
      error.value = t("automation_webhook.choose_channels")
      return false
    }
    const submitConfig = { ...config.value }
    if (!nativeCases) delete submitConfig.requestCases
    const parsed = AutomationConfigSchema.safeParse({
      ...submitConfig,
      ...(nativeCases
        ? {
            requestCases: snapshotCases(
              allChoices.value.filter((choice) =>
                selectedChoices.value.some(
                  (selected) => selected.requestID === choice.requestID
                )
              )
            ),
          }
        : {}),
      selectedCaseIDs: selectedCaseIDs.value,
      selectedRequestIDs: [
        ...new Set(selectedChoices.value.map((choice) => choice.requestID)),
      ],
      // 编辑范围时才切换到混合模式；只修改时间或通知不能扩大旧计划的跟随范围。
      casesOnly: plan.value && !selectionEdited ? (plan.value.config?.casesOnly ?? true) : false,
      keepVariableValues: false,
    })
    if (!parsed.success) {
      error.value = t("workbench_schedule.invalid_config")
      return false
    }
    const rule: AutomationScheduleRule | null =
      !schedulingAvailable || type.value === "off" ? null : draftRule.value
    const environment = environments.value.find(
      ({ id }) => id === environmentID.value
    )
    // 仅复制选中环境的本机当前值到该计划，后台不会写回调试环境。
    const overrides = rule
      ? environment?.variables.flatMap((variable, index) => {
          const value = currentValues.getEnvironmentVariableValue(environment.id, index)
          return variable.key && value ? [{ key: variable.key, value }] : []
        })
      : undefined
    if (!schedulingAvailable) {
      await workbenchMcpAPI(
        plan.value
          ? `configs/automation/${encodeURIComponent(plan.value.id)}`
          : "configs/automation",
        {
          name: planName.value.trim(),
          collectionID: target.collectionID,
          requestID: target.kind === "request" ? target.id : null,
          environmentID: environmentID.value || undefined,
          config: parsed.data,
        }
      )
    } else
      await workbenchMcpAPI(
        plan.value
          ? `automation/schedules/${encodeURIComponent(plan.value.id)}`
          : "automation/schedules",
        {
          name: planName.value.trim(),
          ...(target?.kind === "request" ? { requestID: target.id } : {}),
          ...(target?.kind === "group" ? { collectionID: target.id } : {}),
          environmentID: environmentID.value || null,
          rule,
          draftRule: draftRule.value,
          caseRevisions: Object.fromEntries(
            parsed.data.selectedRequestIDs!.map((id) => [
              id,
              catalogRevisions.value[id] ?? 0,
            ])
          ),
          overrides,
          config: parsed.data,
        }
      )
    emit("saved")
    return true
  } catch (e) {
    error.value = (e as Error).message
    return false
  } finally {
    saving.value = false
  }
}
defineExpose({ save })
</script>
