<template>
  <div class="flex items-stretch group ml-4 flex-col">
    <button
      type="button"
      :aria-pressed="isSelected"
      class="w-full rounded px-4 py-3 transition cursor-pointer focus:outline-none hover:bg-primaryLight hover:text-secondaryDark"
      :class="{ 'bg-primaryLight': isSelected }"
      @click="selectRequest()"
    >
      <p
        v-if="request.folderPath?.length"
        class="mb-1 truncate text-left text-xs text-secondaryLight"
        :title="request.folderPath.join(' / ')"
      >
        {{ request.folderPath.join(" / ") }}
      </p>
      <div class="flex gap-4 mb-1 items-center">
        <span
          v-if="requestChip.kind === 'rest'"
          class="flex items-center justify-center truncate pointer-events-none"
          :style="{ color: requestLabelColor }"
        >
          <span class="font-bold truncate">
            {{ requestChip.method }}
          </span>
        </span>
        <span
          v-else
          class="flex items-center justify-center pointer-events-none text-accent"
        >
          <component :is="IconGraphql" class="h-4 w-4" />
        </span>
        <span class="truncate text-sm text-secondaryDark">
          {{ request.name }}
        </span>

        <span class="flex-1" />

        <div class="flex flex-shrink-0 items-center gap-2">
          <span
            v-if="request.passedTests || request.failedTests"
            class="text-tiny tabular-nums text-secondaryLight"
          >
            {{ request.passedTests }} {{ t("collection_runner.passed") }} ·
            {{ request.failedTests }} {{ t("collection_runner.failed") }}
          </span>
          <span
            v-if="
              request.response &&
              'statusCode' in request.response &&
              request.response.statusCode
            "
            v-tippy="{ theme: 'tooltip' }"
            :title="statusTooltip"
            :class="statusCategory.className"
            class="outlined rounded px-1.5 py-0.5 text-tiny font-semibold tabular-nums leading-none flex items-center"
          >
            {{ request.response.statusCode }}
          </span>
          <span
            v-if="responseDuration !== null"
            class="text-tiny text-secondaryLight tabular-nums"
          >
            {{ `${responseDuration} ms` }}
          </span>
          <span
            v-if="responseSize !== null"
            class="text-tiny text-secondaryLight tabular-nums"
          >
            {{ responseSize }}
          </span>
          <span v-if="isLoading" class="flex items-center">
            <HoppSmartSpinner />
          </span>
        </div>
      </div>

      <p class="text-left text-secondaryLight text-sm">
        {{ requestTarget }}
      </p>
    </button>

    <div
      v-if="request.error"
      class="py-2 pl-4 ml-4 mb-2 border-l"
      :style="{
        color: 'var(--status-critical-error-color)',
        borderColor: 'var(--status-critical-error-color)',
      }"
    >
      <span> {{ timeoutMessage || request.error }} </span>
    </div>
    <HttpTestTestResult
      v-if="isSelected && request.testResults"
      :model-value="request.testResults"
      :show-test-type="showTestType"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue"
import findStatusGroup from "~/helpers/findStatusGroup"
import { getMethodLabelColorClassOf } from "~/helpers/rest/labelColoring"
import { isRESTRequest } from "~/helpers/request-type"
import { getStatusCodePhrase } from "~/helpers/utils/statusCodes"
import { TestRunnerRequest } from "~/services/test-runner/test-runner.service"
import IconGraphql from "~icons/hopp/graphql"
import { useI18n } from "~/composables/i18n"

const props = withDefaults(
  defineProps<{
    request: TestRunnerRequest
    requestID?: string
    parentID?: string | null
    isActive?: boolean
    isSelected?: boolean
    showTestType: "all" | "passed" | "failed"
  }>(),
  {
    parentID: null,
    isActive: false,
    isSelected: false,
    requestID: "",
  }
)

const isLoading = computed(() => props.request?.isLoading)
const t = useI18n()
const timeoutMessage = computed(() => {
  const detail = props.request.reportResponse?.errorDetails?.find(
    (error) => error.code === "CASE_TIMEOUT"
  )?.data
  if (
    !detail ||
    typeof detail !== "object" ||
    !("timeoutMs" in detail) ||
    !("elapsedMs" in detail)
  )
    return ""
  return t("request_case.timeout_detail", {
    limit: Number(detail.timeoutMs),
    elapsed: Number(detail.elapsedMs),
  })
})

const statusCategory = computed(() => {
  if (
    props.request?.response === null ||
    props.request?.response === undefined ||
    props.request?.response.type === "loading" ||
    props.request?.response.type === "network_fail" ||
    props.request?.response.type === "script_fail" ||
    props.request?.response.type === "fail" ||
    props.request?.response.type === "interceptor_error" ||
    props.request?.response.type === "extension_error"
  )
    return {
      name: "error",
      className: "critical-error-response",
    }
  return findStatusGroup(props.request?.response.statusCode)
})

// Only success/fail responses carry meta (duration + size).
const responseMeta = computed(() => {
  const response = props.request?.response
  if (response?.type === "success" || response?.type === "fail")
    return response.meta
  return null
})

const responseDuration = computed(
  () => responseMeta.value?.responseDuration ?? null
)

// The badge stays a bare code; the reason phrase rides along on hover.
const statusTooltip = computed(() => {
  const response = props.request?.response
  if (response?.type !== "success" && response?.type !== "fail") return ""

  return getStatusCodePhrase(response.statusCode, response.statusText)
})

const responseSize = computed(() => {
  const size = responseMeta.value?.responseSize
  if (size === undefined) return null
  if (size >= 100000) return `${(size / 1000000).toFixed(2)} MB`
  if (size >= 1000) return `${(size / 1000).toFixed(2)} KB`
  return `${size} B`
})

const emit = defineEmits<{
  (event: "select-request"): void
}>()

// Per-entry protocol discrimination — unified collections mix REST and
// GraphQL requests in the same run.
const requestChip = computed(() =>
  isRESTRequest(props.request)
    ? { kind: "rest" as const, method: props.request.method }
    : { kind: "gql" as const }
)

const requestTarget = computed(() =>
  isRESTRequest(props.request) ? props.request.endpoint : props.request.url
)

const requestLabelColor = computed(() =>
  requestChip.value.kind === "rest"
    ? getMethodLabelColorClassOf(requestChip.value.method)
    : ""
)

const selectRequest = () => {
  emit("select-request")
}
</script>

<style lang="scss" scoped>
.active {
  @apply after:bg-accentLight;
}
</style>
