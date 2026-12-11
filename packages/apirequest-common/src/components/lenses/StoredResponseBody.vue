<template>
  <div class="min-w-0">
    <h4 v-if="label" class="mb-2 text-xs font-medium text-secondaryLight">{{ label }}</h4>
    <p v-if="incomplete" role="status" class="text-sm text-secondaryLight">
      {{ t("history_results.incomplete_body") }}
    </p>
    <div v-else-if="checkingPreviewLimit || downloadOnly || formattedBody === undefined" class="space-y-2">
      <p role="status" class="text-sm text-secondaryLight">
        {{
          checkingPreviewLimit
            ? t("state.loading")
            : downloadOnly
              ? t("history_results.preview_too_large", { limit: previewLimitKiB })
              : t("history_results.download_to_view")
        }}
      </p>
      <HoppButtonSecondary
        :label="t('action.download_file')"
        :icon="downloadIcon"
        outline
        @click="downloadResponse"
      />
    </div>
    <pre
      v-else-if="formattedBody"
      data-testid="stored-response-preview"
      class="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-divider bg-primaryLight p-3 font-mono text-xs text-secondaryDark [overflow-wrap:anywhere]"
    >{{ formattedBody }}</pre>
    <p v-else class="text-secondaryLight">{{ t("history_results.empty_body") }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue"
import { useI18n } from "~/composables/i18n"
import { useDownloadResponse } from "~/composables/lens-actions"
import { decodeExecutionBody } from "~/helpers/backend-request"
import { prettifyJSONC } from "~/helpers/editor/linting/jsoncPretty"
import { useResponsePreviewLimit } from "~/helpers/service-capacity"
import { isJSONContentType } from "~/helpers/utils/contenttypes"

const props = defineProps<{
  body: string
  encoding?: "base64"
  incomplete?: boolean
  label?: string
  contentType?: string
}>()
const t = useI18n()
const { previewLimitKiB, checkingPreviewLimit } = useResponsePreviewLimit(
  () => props.incomplete ? null : props.body
)
const byteLength = computed(() => {
  if (props.encoding !== "base64") return new TextEncoder().encode(props.body).byteLength
  const padding = props.body.endsWith("==") ? 2 : props.body.endsWith("=") ? 1 : 0
  return Math.floor(props.body.length * 3 / 4) - padding
})
const downloadOnly = computed(() => byteLength.value > previewLimitKiB.value * 1024)
const bytes = computed(() =>
  props.encoding === "base64" ? decodeExecutionBody(props.body) : undefined
)
const formattedBody = computed(() => {
  let text = props.body
  if (bytes.value) {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.value)
      if (text.includes("\0")) return
    } catch {
      return
    }
  }
  try {
    JSON.parse(text)
    return prettifyJSONC(text)
  } catch {
    return text
  }
})
const { downloadIcon, downloadResponse } = useDownloadResponse(
  () => props.contentType || (props.encoding === "base64" ? "application/octet-stream" : "text/plain;charset=utf-8"),
  computed(() => bytes.value ? bytes.value.buffer as ArrayBuffer : props.body),
  () => isJSONContentType(props.contentType ?? "")
    ? "response.json"
    : props.encoding === "base64" ? "response.bin" : "response.txt"
)
</script>
