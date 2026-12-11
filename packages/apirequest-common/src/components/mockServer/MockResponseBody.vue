<template>
  <StoredResponseBody
    v-if="recorded"
    :label="t('response.body')"
    :body="recorded.body"
    :encoding="recorded.encoding"
    :incomplete="incomplete"
    :content-type="contentType"
  />
  <LogPayload v-else :label="t('response.body')" :value="t('mock_tools.no_recording')" />
</template>

<script setup lang="ts">
import { computed } from "vue"
import { useI18n } from "~/composables/i18n"
import StoredResponseBody from "~/components/lenses/StoredResponseBody.vue"
import LogPayload from "./LogPayload.vue"

const props = defineProps<{
  value?: unknown
  headers?: Record<string, string | string[] | undefined>
  incomplete?: boolean
}>()
const t = useI18n()
const recorded = computed(() => {
  const value = props.value
  if (props.incomplete) return { body: "" }
  if (value == null) return
  if (typeof value === "string") return { body: value }
  if (typeof value === "object" && "encoding" in value && value.encoding === "base64" &&
      "data" in value && typeof value.data === "string") {
    return { body: value.data, encoding: "base64" as const }
  }
  return { body: JSON.stringify(value) }
})
const contentType = computed(() => {
  if (props.headers?.["content-encoding"]) return
  const value = props.headers?.["content-type"]
  return Array.isArray(value) ? value[0] : value
})
</script>
