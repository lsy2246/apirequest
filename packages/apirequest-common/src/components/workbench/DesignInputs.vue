<template>
  <div class="design-inputs">
    <details ref="params" :open="initialParams" class="input-section">
      <summary>
        <IconChevronRight />{{ t("request.parameter_list") }}
        <span v-if="paramCount" class="section-count">{{ paramCount }}</span>
      </summary>
      <HttpParameters v-model="query" :envs="envs" :scoped-envs="envs" />
    </details>
    <details ref="headers" :open="initialHeaders" class="input-section">
      <summary>
        <IconChevronRight />{{ t("tab.headers") }}
        <span v-if="headerCount" class="section-count">{{ headerCount }}</span>
      </summary>
      <HttpHeaders
        v-model="request"
        :inherited-properties="inherited"
        :envs="envs"
        :scoped-envs="envs"
        @change-tab="reveal"
      />
    </details>
    <details ref="body" :open="initialBody" class="input-section body-section">
      <summary>
        <IconChevronRight />{{ t("tab.body") }}
        <span v-if="request.body.contentType" class="body-format">{{
          request.body.contentType
        }}</span>
      </summary>
      <HttpBody
        v-model:headers="request.headers"
        v-model:body="request.body"
        :envs="envs"
        :scoped-envs="envs"
        compact
        @change-tab="reveal"
      />
    </details>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue"
import { useVModel } from "@vueuse/core"
import IconChevronRight from "~icons/lucide/chevron-right"
import type { HoppRESTRequest } from "@apirequest/data"
import { defineActionHandler } from "~/helpers/actions"
import { getRequestOptionComponent } from "~/helpers/request-option-components"
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import type { AggregateEnvironment } from "~/newstore/environments"
import { useI18n } from "~/composables/i18n"
import { useRequestQuery } from "~/composables/requestQuery"

const props = defineProps<{
  modelValue: HoppRESTRequest
  inherited?: HoppInheritedProperty
  envs?: AggregateEnvironment[]
}>()
const emit = defineEmits<{ "update:modelValue": [HoppRESTRequest] }>()
const request = useVModel(props, "modelValue", emit)
const t = useI18n()
const HttpBody = getRequestOptionComponent("bodyParams")
const HttpHeaders = getRequestOptionComponent("headers")
const params = ref<HTMLDetailsElement>()
const headers = ref<HTMLDetailsElement>()
const body = ref<HTMLDetailsElement>()
const query = useRequestQuery(request, () => true)
// 分区只统计查询参数，路径占位符由地址栏直接管理。
const paramCount = computed(() => query.value.filter((p) => p.key).length)
const headerCount = computed(
  () => request.value.headers.filter((h) => h.key).length
)

// 首次打开按已有内容展开，删掉最后一个字段时仍然保留当前编辑位置。
const initialParams = !!paramCount.value
const initialHeaders = !!headerCount.value || !!props.inherited?.headers?.length
const initialBody = !!request.value.body.contentType
watch(paramCount, (count, old) => {
  if (count && !old && params.value) params.value.open = true
})

// 地址搜索及正文与请求头之间的互相定位，沿用工作台的跳转入口。
function reveal(tab: string) {
  const section =
    tab === "headers"
      ? headers.value
      : tab === "bodyParams"
        ? body.value
        : tab === "params"
          ? params.value
          : undefined
  if (!section) return
  section.open = true
  section.scrollIntoView({ block: "start" })
}
defineActionHandler("request.open-tab", ({ tab }) => reveal(tab))
</script>

<style scoped>
.design-inputs {
  container-type: inline-size;
  min-width: 0;
}
.input-section {
  @apply relative border-b border-dividerLight;
}
.input-section > summary {
  @apply flex cursor-pointer list-none items-center gap-2 px-4 font-semibold text-secondaryDark hover:bg-primaryLight;
  min-height: 2.5rem;
}
.input-section > summary::-webkit-details-marker {
  display: none;
}
.input-section > summary svg {
  @apply h-4 w-4 shrink-0 text-secondary;
}
.input-section[open] > summary svg {
  transform: rotate(90deg);
}
.section-count {
  @apply rounded bg-primaryDark px-1.5 text-xs font-medium tabular-nums text-secondary;
}
.body-format {
  @apply truncate text-xs font-normal text-secondary;
}
.body-section[open] .body-format {
  display: none;
}
.input-section[open] > summary {
  @apply bg-primaryLight;
}
/* 设计页的格式栏随正文展开，避免与分区标题和编辑工具重叠。 */
.input-section :deep(.sticky:not(.kv-tools)) {
  position: static;
}
.input-section :deep(.kv-tools) {
  position: absolute;
  inset: 0 0.5rem auto auto;
  height: 2.5rem;
  max-width: calc(100% - 9rem);
  padding: 0;
  background: transparent;
  border: 0;
}
.input-section :deep(.kv-tools > label) {
  display: none;
}
.input-section :deep(.relative:has(> .absolute.inset-0 > .cm-editor)) {
  min-height: clamp(12rem, 30vh, 24rem);
}
</style>
