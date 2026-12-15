<template>
  <HoppSmartTabs
    v-model="selectedOptionTab"
    render-inactive-tabs
    :aria-busy="requestedOptionTab !== displayedOptionTab"
    styles="sticky overflow-x-auto flex-shrink-0 bg-primary top-upperMobilePrimaryStickyFold sm:top-upperPrimaryStickyFold z-10"
  >
    <HoppSmartTab
      v-if="showTab('params')"
      :id="'params'"
      :label="`${t('tab.parameters')}`"
      :info="`${newActiveParamsCount}`"
    >
      <HttpParameters
        v-if="renderedOptions.has('params')"
        @vue:mounted="optionReady('params')"
        v-model="queryParams"
        :envs="envs"
        :scoped-envs="scopedEnvs"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="showTab('bodyParams')"
      :id="'bodyParams'"
      :label="`${t('tab.body')}`"
      :indicator="isBodyFilled"
    >
      <HttpBody
        v-if="renderedOptions.has('bodyParams')"
        @vue:mounted="optionReady('bodyParams')"
        v-model:headers="request.headers"
        v-model:body="request.body"
        :envs="envs"
        :scoped-envs="scopedEnvs"
        @change-tab="changeOptionTab"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="showTab('headers')"
      :id="'headers'"
      :label="`${t('tab.headers')}`"
      :info="`${newActiveHeadersCount}`"
    >
      <HttpHeaders
        v-if="renderedOptions.has('headers')"
        @vue:mounted="optionReady('headers')"
        v-model="request"
        :inherited-properties="inheritedProperties"
        :envs="envs"
        :scoped-envs="scopedEnvs"
        @change-tab="changeOptionTab"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="showPreRequestScriptTab"
      :id="'preRequestScript'"
      :label="`${t('tab.pre_request_script')}`"
      :indicator="
        ('preRequestScript' in request &&
          hasActualScript(request.preRequestScript)) ||
        hasInheritedPreRequestScripts
      "
    >
      <HttpPreRequestScript
        v-if="renderedOptions.has('preRequestScript') && 'preRequestScript' in request"
        @ready="optionReady('preRequestScript')"
        v-model="request.preRequestScript"
        :is-active="selectedOptionTab === 'preRequestScript'"
        :inherited-properties="inheritedProperties"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="showTestsTab"
      :id="'tests'"
      :label="`${t('tab.post_request_script')}`"
      :indicator="
        ('testScript' in request && hasActualScript(request.testScript)) ||
        hasInheritedTestScripts
      "
    >
      <HttpTests
        v-if="renderedOptions.has('tests') && 'testScript' in request"
        @ready="optionReady('tests')"
        v-model="request.testScript"
        :is-active="selectedOptionTab === 'tests'"
        :inherited-properties="inheritedProperties"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="showTab('requestVariables')"
      :id="'requestVariables'"
      :label="variableEnvironment?.name
        ? t('tab.variables') + ' · ' + variableEnvironment.name
        : t('tab.variables')"
      :info="`${newActiveRequestVariablesCount}`"
    >
      <div
        v-if="variableEnvironment && renderedOptions.has('requestVariables')"
        class="flex shrink-0 items-center border-b border-dividerLight px-4 py-2"
      >
        <EnvironmentsSelector :request-document="variableEnvironment.document" />
      </div>
      <div v-if="$slots.variables && renderedOptions.has('requestVariables')" @vue:mounted="optionReady('requestVariables')">
        <slot name="variables" />
      </div>
      <HttpRequestVariables
        v-else-if="renderedOptions.has('requestVariables')"
        v-model="request.requestVariables"
        @vue:mounted="optionReady('requestVariables')"
      />
    </HoppSmartTab>
  </HoppSmartTabs>
</template>

<script setup lang="ts">
import type { HoppRequestDocument } from "~/helpers/tab/document"
import { useI18n } from "@composables/i18n";
import { HoppRESTRequest, HoppRESTResponseOriginalRequest } from "@apirequest/data";
import { useVModel } from "@vueuse/core";
import { splitRequestQuery } from "~/helpers/rest/request-query";
import { computed, reactive, ref, watch } from "vue";

import { defineActionHandler } from "~/helpers/actions";
import { hasActualScript } from "@apirequest/js-sandbox/scripting";
import { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties";
import { AggregateEnvironment } from "~/newstore/environments";
import { getRequestOptionComponent } from "~/helpers/request-option-components"

const HttpBody = getRequestOptionComponent("bodyParams")
const HttpHeaders = getRequestOptionComponent("headers")
const HttpPreRequestScript = getRequestOptionComponent("preRequestScript")
const HttpTests = getRequestOptionComponent("tests")
const HttpRequestVariables = getRequestOptionComponent("requestVariables")

const validOptionTabs = [
  "params",
  "bodyParams",
  "headers",
  "preRequestScript",
  "tests",
  "requestVariables",
] as const

export type VariableEnvironment = { document: HoppRequestDocument; name: string }
export type RESTOptionTabs = (typeof validOptionTabs)[number]

const t = useI18n()

// v-model integration with props and emit
const props = withDefaults(
  defineProps<{
    modelValue: HoppRESTRequest | HoppRESTResponseOriginalRequest
    optionTab: RESTOptionTabs
    properties?: string[]
    variableCount?: number
    variableEnvironment?: VariableEnvironment
    inheritedProperties?: HoppInheritedProperty
    envs?: AggregateEnvironment[]
    // Explicit CodeMirror scope for request-local environments and embeds.
    scopedEnvs?: AggregateEnvironment[]
    syncQuery?: boolean
  }>(),
  {
    optionTab: "params",
    scopedEnvs: undefined,
  }
)

const emit = defineEmits<{
  (e: "update:modelValue", value: HoppRESTRequest): void
  (e: "update:optionTab", value: RESTOptionTabs): void
}>()

const request = useVModel(props, "modelValue", emit)
const queryParams = computed({
  get() {
    if (!props.syncQuery) return request.value.params
    const embedded = splitRequestQuery(request.value.endpoint).params
    return embedded.length
      ? [...embedded, ...request.value.params]
      : request.value.params
  },
  set(params) {
    if (props.syncQuery) {
      request.value.endpoint = splitRequestQuery(
        request.value.endpoint
      ).endpoint
    }
    request.value.params = params
  },
})
const displayedOptionTab = ref(props.optionTab)
const requestedOptionTab = ref(props.optionTab)
const renderedOptions = reactive(new Set<RESTOptionTabs>([props.optionTab]))
const readyOptions = new Set<RESTOptionTabs>()
function optionReady(tab: RESTOptionTabs) {
  readyOptions.add(tab)
  if (requestedOptionTab.value !== tab) return
  displayedOptionTab.value = tab
  if (props.optionTab !== tab) emit("update:optionTab", tab)
}
function selectOption(tab: RESTOptionTabs) {
  requestedOptionTab.value = tab
  renderedOptions.add(tab)
  if (readyOptions.has(tab)) optionReady(tab)
}
const selectedOptionTab = computed({
  get: () => displayedOptionTab.value,
  set: selectOption,
})
watch(() => props.optionTab, selectOption)

// Treat both `undefined` and `[]` as "no filter — show everything". The
// embed customize flow can persist an empty options array when the share-er
// disables all toggles; without this guard a `.includes()` returns false
// for every tab and the embed renders a blank options panel.
const hasPropertyFilter = computed(
  () => Array.isArray(props.properties) && props.properties.length > 0
)

const showTab = (id: RESTOptionTabs) => {
  if (!hasPropertyFilter.value) return true
  return props.properties!.includes(id)
}

const showPreRequestScriptTab = computed(() => {
  if (!hasPropertyFilter.value) return "preRequestScript" in request.value
  return props.properties!.includes("preRequestScript")
})

const showTestsTab = computed(() => {
  if (!hasPropertyFilter.value) return "testScript" in request.value
  return props.properties!.includes("tests")
})

const changeOptionTab = (e: RESTOptionTabs) => {
  selectedOptionTab.value = e
}

const newActiveParamsCount = computed(() => {
  const count = queryParams.value.filter(
    (x) => x.active && (x.key || x.value)
  ).length

  return count ? count : null
})

const newActiveHeadersCount = computed(() => {
  const count = request.value.headers.filter(
    (x) => x.active && (x.key || x.value)
  ).length

  return count ? count : null
})

const newActiveRequestVariablesCount = computed(() => {
  if (props.variableCount != null) return props.variableCount || null
  const count = request.value.requestVariables.filter(
    (x) => x.active && (x.key || x.value)
  ).length
  return count ? count : null
})

const isBodyFilled = computed(() => {
  const body = request.value.body.body
  return !!body && ("string" === typeof body || Array.isArray(body) ? body.length > 0 : body.size > 0)
})

const hasInheritedPreRequestScripts = computed(() => {
  return (
    props.inheritedProperties?.scripts?.some((script) =>
      hasActualScript(script.preRequestScript)
    ) ?? false
  )
})

const hasInheritedTestScripts = computed(() => {
  return (
    props.inheritedProperties?.scripts?.some((script) =>
      hasActualScript(script.testScript)
    ) ?? false
  )
})

defineActionHandler("request.open-tab", ({ tab }) => {
  const option = validOptionTabs.find((option) => option === tab)
  if (option && showTab(option)) selectOption(option)
})
</script>
