<template>
  <fieldset class="min-w-0">
    <legend class="mb-2 font-medium">{{ t("retention.content") }}</legend>
    <div class="flex flex-wrap gap-x-5 gap-y-2">
      <label v-for="key in keys" :key="key" class="flex items-center gap-2">
        <input
          type="checkbox"
          class="accent-accent"
          :data-content="key"
          :checked="parts[key]"
          :disabled="key !== 'record' && parts.record"
          @change="update(key, ($event.target as HTMLInputElement).checked)"
        />
        {{ t(`retention.${key}`) }}
      </label>
    </div>
    <p
      v-if="!parts.body && !parts.attachments"
      class="mt-2 text-red-500"
      role="alert"
    >
      {{ t("retention.chooseContent") }}
    </p>
  </fieldset>
</template>
<script setup lang="ts">
import { historyDefaults, type HistoryContent } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
const t = useI18n()
const keys = ["record", "body", "attachments"] as const
const parts = defineModel<HistoryContent>({ required: true })
function update(key: keyof HistoryContent, checked: boolean) {
  // 删除记录会回收整份结果，不允许保留失去所属记录的文件。
  parts.value =
    key === "record"
      ? historyDefaults(checked)
      : { ...parts.value, [key]: checked }
}
</script>
