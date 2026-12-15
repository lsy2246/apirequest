<template>
  <div v-if="responseExamples.length" class="max-w-2xl space-y-2">
    <h2
      class="text-sm font-semibold text-secondaryDark flex items-end px-4 p-2 border-b border-divider"
    >
      {{ t("documentation.response.title") }}
    </h2>

    <div class="border border-divider">
      <HoppSmartTabs
        v-model="selectedResponseTab"
        styles="sticky overflow-x-auto flex-shrink-0 z-10 bg-primary "
      >
        <HoppSmartTab
          v-for="(example, index) in responseExamples"
          :id="`response-${index}`"
          :key="index"
          :label="
            example.name
              ? example.statusCode + ' · ' + example.name
              : String(example.statusCode)
          "
          class="flex h-full w-full flex-1 flex-col"
        >
          <div class="rounded-md overflow-hidden my-4">
            <HoppSmartTabs
              v-model="selectedContentTabs[index]"
              styles="sticky overflow-x-auto flex-shrink-0 z-10 bg-primary"
            >
              <HoppSmartTab
                v-if="example.body"
                id="body"
                :label="t('documentation.response.body')"
                class="flex h-full w-full flex-1 flex-col"
              >
                <div class="p-4">
                  <pre
                    class="bg-primaryLight p-3 rounded my-2 overflow-auto max-h-64 text-sm font-mono text-secondaryLight"
                    >{{ formatJSON(example.body) }}</pre>
                </div>
              </HoppSmartTab>

              <HoppSmartTab
                v-if="example.headers && example.headers.length > 0"
                id="headers"
                :label="t('documentation.response.headers')"
                :info="`${example.headers.length}`"
                class="flex h-full w-full flex-1 flex-col"
              >
                <div class="p-4">
                  <table class="w-full border-collapse text-sm">
                    <thead class="bg-divider/20">
                      <tr>
                        <th
                          class="text-left py-2 px-3 font-semibold text-secondaryDark text-xs"
                        >
                          {{ t("documentation.key") }}
                        </th>
                        <th
                          class="text-left py-2 px-3 font-semibold text-secondaryDark text-xs"
                        >
                          {{ t("documentation.value") }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr
                        v-for="(header, headerIndex) in example.headers"
                        :key="headerIndex"
                        class="border-t border-divider"
                      >
                        <td class="py-2 px-3 text-xs">
                          {{ header.key }}
                        </td>
                        <td class="py-2 px-3 text-secondaryLight text-xs">
                          {{ header.value }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </HoppSmartTab>

              <template #actions>
                <div
                  v-if="example.statusCode"
                  class="flex items-center gap-2 px-4"
                >
                  <span
                    class="max-w-64 whitespace-normal break-words px-1 py-.5 text-tiny rounded"
                    :class="getStatusCodeClass(example.statusCode)"
                  >
                    {{ example.statusLabel }}
                  </span>
                  <HoppSmartItem
                    v-if="example.body"
                    :icon="IconCopy"
                    :title="t('documentation.response.copy')"
                    @click="copyText(example.body)"
                  />
                </div>
              </template>
            </HoppSmartTabs>
          </div>
        </HoppSmartTab>
      </HoppSmartTabs>
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { HoppRESTRequest, HoppGQLRequest } from "@apirequest/data"
import { LATEST_RESPONSE_NAME } from "~/helpers/tab/saved-response"
import { useClipboard } from "~/composables/clipboard"
import { computed, ref, watch } from "vue"
import IconCopy from "~icons/lucide/copy"
import { useI18n } from "~/composables/i18n"

const { copy: copyText } = useClipboard()
const t = useI18n()

const props = defineProps<{
  responses?: HoppRESTRequest["responses"] | HoppGQLRequest["responses"]
}>()

const responseExamples = computed(() =>
  Object.entries(props.responses ?? {}).flatMap(([name, response]) => {
    if (!response || typeof response !== "object") return []
    const latest = name === LATEST_RESPONSE_NAME
    const statusCode = response.code ?? 200
    return [
      {
        name: latest ? t("response.latest") : (response.name ?? name).trim(),
        statusCode,
        statusLabel: [statusCode, response.status?.trim()]
          .filter(Boolean)
          .join(" - "),
        headers: response.headers ?? [],
        body: response.body ?? "",
      },
    ]
  })
)

const selectedResponseTab = ref<string>("response-0")
const selectedContentTabs = ref<Record<number, string>>({})

// Initialize tabs when responseExamples change
watch(
  responseExamples,
  (newExamples) => {
    if (newExamples && newExamples.length > 0) {
      // Set default response tab to the first example
      selectedResponseTab.value = "response-0"

      // Initialize content tabs for each response example
      const newSelectedTabs: Record<number, string> = {}
      newExamples.forEach((example, index) => {
        // Default to "body" tab if body exists, otherwise "headers"
        newSelectedTabs[index] = example.body ? "body" : "headers"
      })
      selectedContentTabs.value = newSelectedTabs
    }
  },
  { immediate: true }
)

/**
 * Returns the appropriate CSS class for styling the status code badge
 * @param statusCode The HTTP status code
 * @returns CSS class string for the status code badge
 */
function getStatusCodeClass(statusCode: number): string {
  if (statusCode >= 200 && statusCode < 300) {
    return "bg-green-500/10 text-green-500 "
  } else if (statusCode >= 300 && statusCode < 400) {
    return "bg-yellow-500/10 text-yellow-500"
  } else if (statusCode >= 400 && statusCode < 500) {
    return "bg-orange-500/10 text-orange-500"
  } else if (statusCode >= 500) {
    return "bg-red-500/10 text-red-500"
  }
  return "bg-secondaryLight/20 text-secondaryLight"
}

/**
 * Format JSON string for display
 * @param jsonString String to format
 * @returns Formatted JSON string
 */
function formatJSON(jsonString: string): string {
  try {
    const parsed = JSON.parse(jsonString || "{}")
    return JSON.stringify(parsed, null, 2)
  } catch (_e) {
    return jsonString || ""
  }
}
</script>
