<template>
  <div v-if="body && body.contentType" class="space-y-2">
    <h2
      class="text-sm font-semibold text-secondaryDark flex items-end px-4 p-2 border-b border-divider"
    >
      {{ t("documentation.body.title") }}
    </h2>
    <div class="px-4 py-2">
      <div class="flex flex-wrap items-center gap-2 mb-2">
        <span class="font-medium text-secondaryDark"
          >{{ t("documentation.body.content_type") }}:</span
        >
        <span class="px-2 py-1 text-xs rounded bg-divider text-secondaryDark">
          {{ body.contentType }}
        </span>
        <HoppSmartItem
          v-if="typeof body.body === 'string' && body.body"
          class="ml-auto"
          :icon="copied ? IconCheck : IconCopy"
          :title="t('documentation.copy_to_clipboard')"
          @click="copy(body.body)"
        />
      </div>

      <!-- Display body content based on type -->
      <pre
        v-if="highlightedJSON"
        class="doc-code max-h-64 overflow-auto rounded bg-primaryLight p-3 font-mono text-xs leading-relaxed text-secondaryDark"
        v-html="highlightedJSON"
      />

      <div v-else-if="body.contentType === 'application/x-www-form-urlencoded'">
        <table class="w-full border-collapse mt-2">
          <thead class="">
            <tr>
              <th class="text-left py-2 font-semibold text-secondaryDark">
                {{ t("documentation.key") }}
              </th>
              <th class="text-left py-2 font-semibold text-secondaryDark">
                {{ t("documentation.value") }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(item, index) in parseFormData(body.body)"
              :key="index"
              class="border-t border-divider"
            >
              <td class="py-2">
                {{ item.key }}
              </td>
              <td class="py-2 text-secondaryLight">
                {{ item.value }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else>
        <pre
          class="bg-primaryLight p-3 rounded my-2 overflow-auto max-h-64 font-mono text-secondaryLight"
          >{{ body.body }}</pre>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed } from "vue"
import hljs from "highlight.js/lib/core"
import json from "highlight.js/lib/languages/json"
import IconCheck from "~icons/lucide/check"
import IconCopy from "~icons/lucide/copy"
import { useClipboard } from "~/composables/clipboard"
import { HoppRESTReqBody, parseRawKeyValueEntries } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"

const t = useI18n()

const { copy, copied } = useClipboard()
const props = defineProps<{
  body: HoppRESTReqBody | null | undefined
}>()

const highlightedJSON = computed(() => {
  const body = props.body
  if (body?.contentType !== "application/json" || typeof body.body !== "string")
    return ""
  if (!hljs.getLanguage("json")) hljs.registerLanguage("json", json)
  return hljs.highlight(body.body, { language: "json" }).value
})

/**
 * Parse form data into key-value pairs
 * @param formData Form data string
 * @returns Array of key-value pairs
 */
function parseFormData(formData: string): { key: string; value: string }[] {
  try {
    return typeof formData === "string" ? parseRawKeyValueEntries(formData) : []
  } catch (_e) {
    return []
  }
}
</script>
