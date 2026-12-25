<template>
  <div v-if="examples.length" class="space-y-2">
    <h2
      class="text-sm font-semibold text-secondaryDark flex items-end px-4 p-2 border-b border-divider"
    >
      {{ t("documentation.response.title") }}
    </h2>

    <div class="border border-divider">
      <div
        v-if="examples.length > 1"
        role="group"
        :aria-label="t('documentation.response.title')"
        class="flex flex-wrap gap-x-1 border-b border-divider bg-primaryLight px-1"
      >
        <button
          v-for="[key, item] in examples"
          :key="key"
          type="button"
          class="example-option"
          :aria-pressed="selected?.[0] === key"
          @click="selection = key"
        >
          <span :class="getStatusCodeClass(item.code ?? 200)">{{ statusLabel(item) }}</span> · {{ item.name?.trim() || key }}
        </button>
      </div>
      <div v-else-if="selected" class="border-b border-divider bg-primaryLight px-4 py-2">
        <span :class="getStatusCodeClass(selected[1].code ?? 200)">{{ statusLabel(selected[1]) }}</span> · {{ selected[1].name?.trim() || selected[0] }}
      </div>
      <div v-if="example" :key="selected?.[0]" class="mb-4">
        <HoppSmartTabs
          v-model="selectedContentTab"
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
                >{{ example.body }}</pre>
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
                    <th
                      v-if="hasHeaderDescription"
                      class="text-left py-2 px-3 font-semibold text-secondaryDark text-xs"
                    >
                      {{ t("documentation.description") }}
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
                    <td v-if="hasHeaderDescription" class="py-2 px-3 text-secondaryLight text-xs">
                      {{ header.description }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </HoppSmartTab>

          <template #actions>
            <div v-if="example.body" class="px-4">
              <HoppSmartItem
                :icon="IconCopy"
                :title="t('documentation.response.copy')"
                @click="copyText(example.body)"
              />
            </div>
          </template>
        </HoppSmartTabs>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { HoppRESTRequest, HoppGQLRequest } from "@apirequest/data"
import { namedExamples } from "@apirequest/data"
import { useClipboard } from "~/composables/clipboard"
import { statusCodes } from "~/helpers/utils/statusCodes"
import { computed, ref, watch } from "vue"
import IconCopy from "~icons/lucide/copy"
import { useI18n } from "~/composables/i18n"

const { copy: copyText } = useClipboard()
const t = useI18n()

type Example = (HoppRESTRequest | HoppGQLRequest)["responses"][string]
function statusLabel(item: Example) {
  const code = item.code ?? 200
  const status = item.status?.trim()
  return status && status !== statusCodes[code] ? `${code} - ${status}` : String(code)
}

const props = defineProps<{ responses: Record<string, Example> }>()
const examples = computed(() => namedExamples(props.responses))
const selection = ref<string>()
const selected = computed(() =>
  examples.value.find(([key]) => key === selection.value) ??
  examples.value.find(([, item]) => (item.code ?? 200) >= 200 && (item.code ?? 200) < 300) ??
  examples.value[0]
)
const example = computed(() => selected.value?.[1])
// 当前示例按行决定是否有说明列，与发布的 Markdown 表格保持一致。
const hasHeaderDescription = computed(() =>
  example.value?.headers?.some((header) => header.description !== undefined)
)
const selectedContentTab = ref("body")
watch(
  example,
  (item) => {
    selectedContentTab.value = item?.body ? "body" : "headers"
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
    return "text-green-600"
  } else if (statusCode >= 300 && statusCode < 400) {
    return "text-yellow-600"
  } else if (statusCode >= 400 && statusCode < 500) {
    return "text-orange-600"
  } else if (statusCode >= 500) {
    return "text-red-600"
  }
  return "bg-secondaryLight/20 text-secondaryLight"
}
</script>

<style scoped>
.example-option {
  @apply max-w-full break-words border-b-2 border-transparent px-2 py-2 text-secondary hover:text-secondaryDark;
}

.example-option[aria-pressed="true"] {
  @apply border-accent text-accent;
}
</style>
