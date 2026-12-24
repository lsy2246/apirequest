<template>
  <AppPaneLayout layout-id="gql-in-rest-primary">
    <template #primary>
      <div class="flex flex-wrap items-center gap-3 border-b border-divider px-4 py-2">
        <button v-for="mode in modes" :key="mode" type="button" class="rounded px-3 py-1.5"
          :class="(tab.document.requestModePreference ?? 'debug') === mode ? 'bg-primaryLight text-accent' : 'text-secondary'"
          @click="tab.document.requestModePreference = mode">{{ t('workbench.' + mode) }}</button>
      </div>
      <GqlRequest v-model="tab" />
      <GqlRequestOptions
        :model-value="active"
        :show-run-actions="!design"
        @sent="tab.document.sentRequest = $event"
        v-model:response="tab.document.response"
        v-model:test-results="tab.document.testResults"
        v-model:option-tab="tab.document.optionTabPreference"
        :inherited-properties="tab.document.inheritedProperties"
        :tab-id="tab.id"
        :url="active.url"
        @cursor-position="(pos) => (tab.document.cursorPosition = pos)"
      />
    </template>
    <template #secondary>
      <div v-if="design" class="h-full overflow-auto px-3">
        <ExpectedResponses :model-value="tab.document.request" :example-intent="tab.document.exampleIntent" @consumed="tab.document.exampleIntent = undefined" />
      </div>
      <GqlResponse
        v-else
        v-model:document="tab.document"
        :response="tab.document.response ?? null"
        :tab-id="tab.id"
      />
    </template>
  </AppPaneLayout>
</template>

<script setup lang="ts">
import { inheritExamples, inheritInput } from "~/helpers/tab/request-inheritance"
import { useVModel } from "@vueuse/core";
import { cloneDeep } from "lodash-es";
import { computed, watch } from "vue"
import type { HoppGQLRequest } from "@apirequest/data"
import ExpectedResponses from "~/components/workbench/ExpectedResponses.vue"
import { useI18n } from "~/composables/i18n"
import { isEqualHoppGQLRequest } from "~/helpers/graphql";
import { HoppGQLRequestDocument } from "~/helpers/tab/document";
import { HoppTab } from "~/services/tab";

const props = defineProps<{ modelValue: HoppTab<HoppGQLRequestDocument> }>()

const emit = defineEmits<{
  (e: "update:modelValue", val: HoppTab<HoppGQLRequestDocument>): void
}>()

const tab = useVModel(props, "modelValue", emit)

const t = useI18n()
const modes = ["debug", "design"] as const
const design = computed(() => tab.value.document.requestModePreference === "design")
const active = computed(() => design.value ? tab.value.document.request : tab.value.document.debugRequest!)
function draft(request: HoppGQLRequest): HoppGQLRequest {
  return cloneDeep({ ...request, responses: {}, description: null })
}
watch(() => tab.value.document, doc => {
  if (doc.type === "gql-request" && !doc.debugRequest) {
    doc.debugRequest = draft(doc.request)
  }
}, { immediate: true, flush: "sync" })
// 修改设计时只刷新仍和旧设计一致的调试草稿。
let oldRequest = cloneDeep(tab.value.document.request)
// 切换标签时重置比较基准，避免将上一接口的输入传到当前接口。
watch(() => tab.value.document, doc => {
  oldRequest = cloneDeep(doc.request)
}, {flush:"sync"})
watch(
  () => tab.value.document.request,
  (updatedValue) => {
    if (tab.value.document.type !== "gql-request") return
    if (
      !tab.value.document.isDirty &&
      !isEqualHoppGQLRequest(oldRequest, updatedValue)
    ) {
      tab.value.document.isDirty = true
    }
    const doc = tab.value.document
    inheritExamples(oldRequest, updatedValue)
    if (doc.debugRequest) inheritInput(oldRequest, updatedValue, doc.debugRequest)
    oldRequest = cloneDeep(updatedValue)
  },
  { deep: true }
)
</script>
