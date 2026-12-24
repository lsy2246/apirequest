<template>
  <div class="body-formats" role="group" :aria-label="t('request.body_format')">
    <label
      v-for="item in formats"
      :key="item.key"
      class="format-choice"
      :class="{ selected: selected === item.value }"
    >
      <input
        type="radio"
        :name="group"
        :value="item.key"
        :checked="selected === item.value"
        @change="emit('update:modelValue', item.value)"
      />
      {{ item.label }}
    </label>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from "vue"
import type { HoppRESTReqBody } from "@apirequest/data"
import { useI18n } from "@composables/i18n"
import { knownContentTypes } from "~/helpers/utils/contenttypes"

type Format = HoppRESTReqBody["contentType"]
const props = defineProps<{ modelValue: Format }>()
const emit = defineEmits<{ "update:modelValue": [value: Format] }>()
const t = useI18n()
const group = useId()

const formats = computed(() => [
  { key: "none", value: null, label: t("request.no_body") },
  { key: "json", value: "application/json", label: "JSON" },
  { key: "xml", value: "application/xml", label: "XML" },
  { key: "text", value: "text/plain", label: "Text" },
  { key: "form", value: "multipart/form-data", label: "form-data" },
  { key: "encoded", value: "application/x-www-form-urlencoded", label: "urlencoded" },
  { key: "binary", value: "application/octet-stream", label: "binary" },
] as const)

// 只归类界面选中项，打开已有请求时保留其原始 MIME 和正文。
const selected = computed(() => {
  const type = props.modelValue
  if (!type) return null
  // 数据模型中的 binary 存的是字符串，文件上传使用 application/octet-stream。
  if (type === "binary") return "text/plain"
  switch (knownContentTypes[type]) {
    case "json": return "application/json"
    case "xml": return "application/xml"
    case "html": return "text/plain"
    default: return type
  }
})
</script>

<style scoped>
.body-formats {
  @apply flex min-w-0 flex-wrap items-center gap-x-3 text-secondary;
}
.format-choice {
  @apply flex cursor-pointer items-center gap-1.5 whitespace-nowrap hover:text-secondaryDark;
  min-height: 2.5rem;
}
.format-choice input {
  @apply m-0 cursor-pointer;
  accent-color: var(--accent-color);
}
.format-choice.selected {
  @apply font-medium text-accent;
}
</style>
