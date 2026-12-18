<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <WorkbenchRequestModes
      :model-value="mode"
      :id-prefix="`request-mode-${tab.id}`"
      @prepare="preloadMode"
      @update:model-value="selectMode"
    />
    <div
      :id="`request-mode-${tab.id}-panel`"
      role="tabpanel"
      :aria-labelledby="`request-mode-${tab.id}-${mode}`"
      :aria-busy="switchingMode"
      class="flex min-h-0 flex-1 flex-col"
    >
      <HttpRequest v-model="tab" :envs="resolvedEnvs" />
      <WorkbenchRequestDesign
        v-if="mode === 'design'"
        v-model="tab.document.request"
        :inherited="tab.document.inheritedProperties"
        :envs="resolvedEnvs"
        :rows="designRows"
        :variable-environment="variableEnvironment"
        class="request-detail-panes min-h-0 flex-1 overflow-auto"
      />
      <WorkbenchRequestCases
        v-else-if="mode === 'cases'"
        :key="tab.id"
        :request="tab.document.request"
        :request-id="caseRequestId"
        :initial-load="initialCases?.id === caseRequestId ? initialCases?.result : undefined"
        :inherited="tab.document.inheritedProperties"
        class="overflow-auto"
      />
      <div v-else-if="mode === 'load'" class="min-h-0 overflow-auto">
        <WorkbenchLoadTestPanel
          :key="loadRequestId ?? tab.id"
          :request-id="loadRequestId"
          :request="tab.document.request"
          :inherited="tab.document.inheritedProperties"
        />
        <WorkbenchReports kind="load" :initial-load="initialLoadReports" class="mx-5 mb-5" />
      </div>
      <WorkbenchRequestSettings
        v-else-if="mode === 'settings'"
        v-model="tab.document.request"
        class="min-h-0 flex-1 overflow-auto"
      />
      <AppPaneLayout
        v-else
        layout-id="rest-primary"
        class="request-detail-panes"
      >
        <template #primary>
          <HttpRequestOptions
            v-model="tab.document.request"
            v-model:option-tab="tab.document.optionTabPreference!"
            :variable-environment="variableEnvironment"
            v-model:inherited-properties="tab.document.inheritedProperties"
            sync-query
            :envs="resolvedEnvs"
            :scoped-envs="resolvedEnvs"
          />
        </template>
        <template #secondary>
          <HttpResponse
            v-model:document="tab.document"
            :tab-id="tab.id"
            :is-embed="false"
          />
        </template>
      </AppPaneLayout>
    </div>
  </div>
</template>

<script lang="ts">
import { defineAsyncComponent, type Component } from "vue"

function lazyPanel(loader: () => Promise<{ default: Component }>) {
  let pending: Promise<Component> | undefined
  const load = () => (pending ??= loader().then(({ default: panel }) => panel).catch((error) => {
    pending = undefined
    throw error
  }))
  return { load, component: defineAsyncComponent(load) }
}

const design = lazyPanel(() => import("~/components/workbench/RequestDesign.vue"))
const cases = lazyPanel(() => import("~/components/workbench/RequestCases.vue"))
const loadTest = lazyPanel(() => import("~/components/workbench/LoadTestPanel.vue"))
const reports = lazyPanel(() => import("~/components/workbench/Reports.vue"))
const settings = lazyPanel(() => import("~/components/workbench/RequestSettings.vue"))
const panelLoaders = {
  design: design.load,
  cases: cases.load,
  load: () => Promise.all([loadTest.load(), reports.load()]),
  settings: settings.load,
}
</script>

<script setup lang="ts">
import { watch, computed, ref, shallowRef, onMounted, onBeforeUnmount } from "vue"
import type { RequestMode } from "~/components/workbench/RequestModes.vue"
import { useVModel } from "@vueuse/core"
import { cloneDeep } from "lodash-es"
import { designVariables, isEqualHoppRESTRequest } from "@apirequest/data"
import { HoppTab } from "~/services/tab"
import { HoppRequestDocument } from "~/helpers/tab/document"
import { useReadonlyStream } from "@composables/stream"
import {
  aggregateEnvsWithCurrentValue$, environments$,
  getAggregateEnvsWithCurrentValue,
} from "~/newstore/environments"
import { getEffectiveVariablesForRequest } from "~/helpers/utils/environments"
import { debugEnvironmentID, requestEnvironment } from "~/helpers/request-environment"
import { platform } from "~/platform"
import { prepareRequestOption } from "~/helpers/request-option-components"
import { useI18n } from "~/composables/i18n"
import { useToast } from "~/composables/toast"
import { useWorkbenchRequestCases } from "~/composables/workbenchRequestCases"
import { useWorkbenchReports, type WorkbenchLoadReportPage } from "~/composables/workbenchReports"
import { workbenchMcpAPI, workbenchSchedulesAvailable } from "~/helpers/workbench-mcp"

const WorkbenchRequestDesign = design.component
const WorkbenchRequestCases = cases.component
const WorkbenchLoadTestPanel = loadTest.component
const WorkbenchReports = reports.component
const WorkbenchRequestSettings = settings.component

const nativeCases = !!(
  import.meta.env.VITE_WORKBENCH_NATIVE || platform.localDesktop
)

const props = defineProps<{ modelValue: HoppTab<HoppRequestDocument> }>()

const emit = defineEmits<{
  (e: "update:modelValue", val: HoppTab<HoppRequestDocument>): void
}>()

const tab = useVModel(props, "modelValue", emit)
const mode = computed(() => tab.value.document.requestModePreference ?? "debug")
const loadRequestId = computed(() => {
  const { request, saveContext } = tab.value.document
  if (saveContext && !saveContext.exampleID) return request.id ?? request._ref_id
})
const caseRequestId = computed(() => {
  const { request, saveContext } = tab.value.document
  if (!saveContext || saveContext.exampleID) return undefined
  return nativeCases ? request._ref_id ?? request.id : request.id
})
const t = useI18n()
const toast = useToast()
const switchingMode = ref(false)
let switchSequence = 0

// Reuse the read started by pointer/focus intent for the ensuing click.
function prepareRead<T>(load: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController()
  const read = { controller, expiresAt: Infinity }
  const result = Promise.allSettled([load(controller.signal)] as const)
    .then(([result]) => {
      read.expiresAt = performance.now() + 1500
      return result
    })
  return Object.assign(read, { result })
}

let preparedCases: (ReturnType<typeof prepareRead<unknown>> & { id: string }) | undefined
let preparedReports: ReturnType<typeof prepareRead<WorkbenchLoadReportPage>> | undefined
const initialCases = shallowRef<{ id: string; result: PromiseSettledResult<unknown> }>()
const initialLoadReports = shallowRef<PromiseSettledResult<WorkbenchLoadReportPage>>()

function prepareCases(id: string) {
  if (preparedCases?.id === id && performance.now() < preparedCases.expiresAt)
    return preparedCases
  preparedCases?.controller.abort()
  preparedCases = Object.assign(
    prepareRead((signal) => useWorkbenchRequestCases().loadRequest(id, signal)),
    { id }
  )
  return preparedCases
}

function prepareReports() {
  if (preparedReports && performance.now() < preparedReports.expiresAt)
    return preparedReports
  preparedReports = prepareRead(async (signal) => {
    const local = useWorkbenchReports().ready.catch(() => {})
    const remote = workbenchSchedulesAvailable()
      ? workbenchMcpAPI<WorkbenchLoadReportPage>("execution/load", undefined, signal)
      : Promise.resolve({ items: [], nextCursor: null })
    const [reports] = await Promise.all([remote, local])
    return reports
  })
  return preparedReports
}

async function prepareMode(target: RequestMode) {
  if (target === "debug") {
    await prepareRequestOption(tab.value.document.optionTabPreference)
  } else {
    await panelLoaders[target]()
  }
}

function preloadMode(target: RequestMode) {
  if (target === mode.value) return
  void prepareMode(target).catch(() => {})
  if (target === "cases" && caseRequestId.value) prepareCases(caseRequestId.value)
  if (target === "load") prepareReports()
}

async function selectMode(target: RequestMode) {
  const sequence = ++switchSequence
  switchingMode.value = target !== mode.value
  if (!switchingMode.value) return

  try {
    const id = caseRequestId.value
    const caseRead = target === "cases" && id ? prepareCases(id) : undefined
    const reportRead = target === "load" ? prepareReports() : undefined
    const [, caseResult, reportResult] = await Promise.all([
      prepareMode(target), caseRead?.result, reportRead?.result,
    ])
    if (sequence !== switchSequence) return
    initialCases.value = id && caseResult ? { id, result: caseResult } : undefined
    initialLoadReports.value = reportResult
    if (caseRead) preparedCases = undefined
    if (reportRead) preparedReports = undefined
    tab.value.document.requestModePreference = target
  } catch {
    if (sequence === switchSequence) toast.error(t("workbench.load_failed"))
  } finally {
    if (sequence === switchSequence) switchingMode.value = false
  }
}

let cancelPreload: (() => void) | undefined
let disposed = false
onMounted(() => {
  const preload = async () => {
    for (const target of ["design", "debug", "cases", "settings", "load"] as const) {
      if (disposed) break
      if (target !== mode.value) await prepareMode(target).catch(() => {})
    }
  }
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(() => void preload(), { timeout: 500 })
    cancelPreload = () => cancelIdleCallback(id)
  } else {
    const id = setTimeout(() => void preload(), 0)
    cancelPreload = () => clearTimeout(id)
  }
})
onBeforeUnmount(() => {
  disposed = true
  switchSequence++
  cancelPreload?.()
  preparedCases?.controller.abort()
  preparedReports?.controller.abort()
})
watch(() => tab.value.id, () => {
  switchSequence++
  switchingMode.value = false
})
watch(caseRequestId, () => {
  preparedCases?.controller.abort()
  preparedCases = undefined
  initialCases.value = undefined
})
const environments = useReadonlyStream(environments$, [])
const customDebug = computed(() => mode.value === "debug" && debugEnvironmentID(tab.value.document.request) !== undefined)
const envs = useReadonlyStream(
  aggregateEnvsWithCurrentValue$,
  getAggregateEnvsWithCurrentValue()
)

const designEnvironment = computed(() => requestEnvironment(tab.value.document.request.designEnvironmentID ?? "", environments.value))
const variableEnvironment = computed(() => {
  const document = tab.value.document
  const id = debugEnvironmentID(document.request)
  const name = mode.value === "design"
    ? designEnvironment.value.name
    : id === undefined
      ? ""
      : requestEnvironment(id, environments.value).name || t("environment.no_environment")
  return { document, name }
})
const designRows = computed(() => {
  const { request, inheritedProperties } = tab.value.document
  return designVariables(request, designEnvironment.value.variables, inheritedProperties?.headers?.map(h => h.inheritedHeader))
})
const resolvedEnvs = computed(() => {
  const { request } = tab.value.document
  if (mode.value === "design") {
    const selected = designEnvironment.value
    const keys = new Set(designRows.value.map(row => row.key))
    const unused = selected.variables.filter(v => !keys.has(v.key)).map(v => ({
      ...v, initialValue: v.secret ? "" : v.initialValue, currentValue: "",
    }))
    return [...designRows.value, ...unused].map(v => ({
      ...v, sourceEnv: selected.name || t("workbench.design_environment"), sourceEnvID: "",
    }))
  }
  const id = customDebug.value ? debugEnvironmentID(request) : undefined
  return getEffectiveVariablesForRequest(
    tab.value.document.request.requestVariables,
    tab.value.document.inheritedProperties?.variables,
    id === undefined ? envs.value : getAggregateEnvsWithCurrentValue(requestEnvironment(id, environments.value)),
    false
  )
})

// TODO: Come up with a better dirty check
let oldRequest = cloneDeep(tab.value.document.request)
watch(
  () => tab.value.document.request,
  (updatedValue) => {
    if (
      !tab.value.document.isDirty &&
      !isEqualHoppRESTRequest(oldRequest, updatedValue)
    ) {
      tab.value.document.isDirty = true
    }

    oldRequest = cloneDeep(updatedValue)
  },
  { deep: true }
)
</script>

<style scoped>
/* 请求地址已移到分栏外，内层滚动区从选项标签开始，不能继续预留原来的地址栏高度。 */
.request-detail-panes {
  --upper-primary-sticky-fold: 0px;
  --upper-mobile-primary-sticky-fold: 0px;
  --upper-secondary-sticky-fold: 2.063rem;
  --upper-mobile-secondary-sticky-fold: 2.063rem;
  --upper-tertiary-sticky-fold: 4.126rem;
  --upper-fourth-sticky-fold: 6.189rem;
  --upper-mobile-sticky-fold: 4.126rem;
  --upper-mobile-tertiary-sticky-fold: 4.126rem;
}
</style>
