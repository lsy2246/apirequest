<template>
  <HoppSmartTabs
    v-if="doc.response"
    v-model="selectedLensTab"
    styles="sticky overflow-x-auto flex-shrink-0 z-10 bg-primary top-lowerPrimaryStickyFold"
  >
    <HoppSmartTab
      v-if="showDownloadTab || bodyLens"
      id="body"
      :label="t('response.body')"
      class="flex flex-1 flex-col"
    >
      <div v-if="showDownloadTab" class="flex flex-col items-start gap-3 p-4">
        <p v-if="bodyIncomplete" role="status" class="text-secondaryLight">
          {{ t("history_results.incomplete_body") }}
        </p>
        <p v-else-if="checkingPreviewLimit" role="status" class="text-secondaryLight">
          {{ t("state.loading") }}
        </p>
        <p v-else role="status" class="text-secondaryLight">
          {{ t("history_results.preview_too_large", { limit: previewLimitKiB }) }}
        </p>
        <HoppButtonSecondary
          v-if="!bodyIncomplete"
          :label="t('action.download_file')"
          :icon="downloadIcon"
          outline
          @click="downloadResponse"
        />
      </div>
      <component
        v-else-if="bodyLens"
        :is="allLensRenderers[bodyLens.renderer]"
        v-model:response="doc.response"
        :is-savable="isSavable"
        :is-editable="isEditable"
        :tab-id="props.tabId"
        :is-test-runner="props.isTestRunner"
        @save-as-example="$emit('save-as-example')"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="maybeHeaders"
      id="headers"
      :label="t('response.headers')"
      class="flex flex-1 flex-col"
    >
      <LensesHeadersRenderer v-model="maybeHeaders" :is-editable="false" />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="showResultsTab"
      id="results"
      :label="t('test.results')"
      :indicator="showIndicator"
      class="flex flex-1 flex-col"
    >
      <HttpTestResult
        v-model="doc.testResults"
        :is-loading="doc.response?.type === 'loading'"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="requestHeaders"
      id="req-headers"
      :label="t('response.request_headers')"
      :info="`${requestHeaders?.length}`"
      class="flex flex-1 flex-col"
    >
      <LensesHeadersRenderer
        :model-value="requestHeaders"
        :is-editable="false"
      />
    </HoppSmartTab>
    <HoppSmartTab
      v-if="showConsoleTab"
      id="console"
      :label="t('response.console')"
      class="flex flex-1 flex-col"
    >
      <ConsolePanel :messages="consoleEntries" />
    </HoppSmartTab>
  </HoppSmartTabs>
</template>

<script setup lang="ts">
import { useI18n } from "@composables/i18n"
import { useDownloadResponse } from "~/composables/lens-actions"
import { useVModel } from "@vueuse/core"
import { computed, ref } from "vue"
import { getLensRenderers, getSuitableLenses } from "~/helpers/lenses/lenses"
import { HoppRequestDocument } from "~/helpers/tab/document"
import { useResponsePreviewLimit } from "~/helpers/service-capacity"
import { ConsoleEntry } from "../console/Panel.vue"

const props = defineProps<{
  document: HoppRequestDocument
  isEditable: boolean
  tabId: string
  isTestRunner?: boolean
  bodyIncomplete?: boolean
}>()

const emit = defineEmits<{
  (e: "update:document", document: HoppRequestDocument): void
  (e: "save-as-example"): void
}>()

const doc = useVModel(props, "document", emit)
const t = useI18n()

// Boolean() wrap — `saveContext` is undefined for documents that never came
// from a collection (e.g. test-runner result rows), and `"success" &&
// undefined` would leak `undefined` into the lens renderers' Boolean prop.
const isSavable = computed(() =>
  Boolean(
    (doc.value.response?.type === "success" ||
      doc.value.response?.type === "fail") &&
    doc.value.saveContext
  )
)

const showIndicator = computed(() => {
  if (!doc.value.testResults) return false

  const { expectResults, tests, envDiff } = doc.value.testResults
  return Boolean(
    expectResults.length ||
    tests.length ||
    envDiff.selected.additions.length ||
    envDiff.selected.updations.length ||
    envDiff.global.updations.length
  )
})

const allLensRenderers = getLensRenderers()

const maybeHeaders = computed(() => {
  if (
    !doc.value.response ||
    !(
      doc.value.response.type === "success" ||
      doc.value.response.type === "fail"
    )
  )
    return null
  return doc.value.response.headers
})

const requestHeaders = computed(() => {
  if (
    !props.isTestRunner ||
    !doc.value.response ||
    !(
      doc.value.response.type === "success" ||
      doc.value.response.type === "fail" ||
      doc.value.response.type === "network_fail"
    )
  )
    return null
  return doc.value.response?.req.headers || doc.value.request.headers
})

const completedResponse = computed(() => {
  const response = doc.value.response
  return response?.type === "success" || response?.type === "fail" ? response : undefined
})
const { previewLimitKiB, checkingPreviewLimit } = useResponsePreviewLimit(completedResponse)
const responseBody = computed(() => completedResponse.value?.body ?? "")
const contentType = computed(() =>
  completedResponse.value?.headers.find(({ key }) => key.toLowerCase() === "content-type")?.value ??
    "application/octet-stream"
)
const showDownloadTab = computed(() =>
  !!completedResponse.value && (props.bodyIncomplete || checkingPreviewLimit.value ||
    completedResponse.value.body.byteLength > previewLimitKiB.value * 1024)
)
const { downloadIcon, downloadResponse } = useDownloadResponse(
  contentType,
  responseBody,
  () => t("filename.lens", { request_name: completedResponse.value?.req.name ?? doc.value.request.name })
)
const bodyLens = computed(() => {
  if (!doc.value.response || showDownloadTab.value) return
  const available = getSuitableLenses(doc.value.response)
  return available.find(({ renderer }) => renderer === "json") ?? available[0]
})

const showResultsTab = computed(() =>
  doc.value.response?.type !== "network_fail" && !props.isEditable
)

const showConsoleTab = computed(
  () => (doc.value.testResults?.consoleEntries?.length ?? 0) > 0
)

const consoleEntries = computed(() => {
  if (!doc.value.testResults?.consoleEntries) {
    return []
  }

  return doc.value.testResults?.consoleEntries.filter(({ type }) =>
    ["log", "warn", "debug", "error", "info"].includes(type)
  ) as ConsoleEntry[]
})

const visibleTabs = computed(() => [
  ...(bodyLens.value || showDownloadTab.value ? ["body"] : []),
  ...(maybeHeaders.value ? ["headers"] : []),
  ...(showResultsTab.value ? ["results"] : []),
  ...(requestHeaders.value ? ["req-headers"] : []),
  ...(showConsoleTab.value ? ["console"] : []),
])

const runnerTab = ref("")
const selectedLensTab = computed({
  get: () => {
    const preferred = props.isTestRunner ? runnerTab.value : doc.value.responseTabPreference
    return preferred && visibleTabs.value.includes(preferred) ? preferred : visibleTabs.value[0] ?? ""
  },
  set: (tab) => {
    if (props.isTestRunner) runnerTab.value = tab
    else doc.value.responseTabPreference = tab
  },
})
</script>
