<template>
  <section ref="section" class="request-design">
    <HttpRequestOptions
      v-model="request"
      v-model:option-tab="optionTab"
      :properties="['params', 'bodyParams', 'headers', 'requestVariables']"
      :inherited-properties="inherited"
      :envs="envs"
      :variable-count="rows.length"
      :variable-environment="variableEnvironment"
      :scoped-envs="envs"
      class="design-options"
      sync-query
    >
      <template #variables>
        <div class="px-4 py-3">
          <p class="mb-2 text-secondaryLight">
            {{ t("workbench.design_values") }}
          </p>
          <label
            v-for="row in rows"
            :key="row.key"
            class="flex items-center gap-3 py-1"
          >
            <code class="w-1/3 break-all">{{ row.key }}</code>
            <input
              class="min-w-0 flex-1 rounded border border-divider bg-primary px-3 py-2 text-secondaryDark"
              :disabled="row.secret"
              :value="
                row.secret ? '' : (request.designVariables?.[row.key] ?? '')
              "
              :placeholder="
                row.secret
                  ? t('workbench.private_value')
                  : row.defaultValue || '<<' + row.key + '>>'
              "
              @input="
                setValue(row.key, ($event.target as HTMLInputElement).value)
              "
            />
          </label>
          <p v-if="!rows.length" class="py-3 text-center text-secondaryLight">
            {{ t("workbench_publications.no_variables") }}
          </p>
        </div>
      </template>
    </HttpRequestOptions>
    <div class="space-y-5 px-4 pb-5">
      <ExpectedResponses v-model="request" />
      <div>
        <h3 class="mb-3 font-semibold text-secondaryDark">
          {{ t("documentation.description") }}
        </h3>
        <CollectionsDocumentationMarkdownEditor v-model="description" />
      </div>
    </div>
  </section>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue"
import { useVModel } from "@vueuse/core"
import type { HoppRESTRequest } from "@apirequest/data"
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import type { AggregateEnvironment } from "~/newstore/environments"
import type { RESTOptionTabs, VariableEnvironment } from "~/components/http/RequestOptions.vue"
import { useI18n } from "~/composables/i18n"
import ExpectedResponses from "./ExpectedResponses.vue"

const props = withDefaults(
  defineProps<{
    modelValue: HoppRESTRequest
    variableEnvironment?: VariableEnvironment
    inherited?: HoppInheritedProperty
    envs: AggregateEnvironment[]
    rows?: { key: string; secret: boolean; defaultValue: string }[]
  }>(),
  { rows: () => [], inherited: undefined }
)
const emit = defineEmits<{ "update:modelValue": [HoppRESTRequest] }>()
const request = useVModel(props, "modelValue", emit)
const description = computed({
  get: () => request.value.description ?? "",
  set: (value) => {
    request.value.description = value
  },
})
function setValue(key: string, value: string) {
  const next = { ...request.value.designVariables, [key]: value }
  if (!value) delete next[key]
  request.value.designVariables = next
}
const section = ref<HTMLElement>()
const optionTab = ref<RESTOptionTabs>("params")
watch(
  optionTab,
  () => {
    if (section.value) section.value.scrollTop = 0
  },
  { flush: "post" }
)
const t = useI18n()
</script>
<style scoped>
.request-design :deep(> .design-options) {
  display: contents !important;
}
.request-design :deep(.tabs.sticky) {
  top: 0;
  z-index: 15;
}
/* The raw body and bulk editors are absolutely positioned inside their panes. */
.request-design
  :deep(.design-options .relative:has(> .absolute.inset-0 > .cm-editor)) {
  min-height: clamp(12rem, 30vh, 24rem);
}
</style>
