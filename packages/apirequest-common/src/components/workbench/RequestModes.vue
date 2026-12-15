<template>
  <div
    class="workbench-request-modes flex min-w-0 shrink-0 items-center justify-between gap-3 border-b border-dividerLight bg-primary px-4 py-2.5"
  >
    <div
      role="tablist"
      :aria-label="t('workbench.request_definition')"
      class="flex min-w-0 gap-1 overflow-x-auto"
      @keydown="navigateTabs"
    >
      <button
        v-for="mode in modes"
        :key="mode.id"
        type="button"
        role="tab"
        :aria-selected="modelValue === mode.id"
        :tabindex="modelValue === mode.id ? 0 : -1"
        :id="`${idPrefix}-${mode.id}`"
        :aria-controls="`${idPrefix}-panel`"
        class="shrink-0 rounded-md px-3 py-1.5 text-body transition hover:bg-primaryLight"
        :class="
          modelValue === mode.id
            ? 'bg-primaryLight font-medium text-accent'
            : 'text-secondary'
        "
        @pointerenter="$emit('prepare', mode.id)"
        @focus="$emit('prepare', mode.id)"
        @click="$emit('update:modelValue', mode.id)"
      >
        {{ t(mode.label) }}
      </button>
    </div>
    <button
      type="button"
      class="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-divider bg-primary px-3 py-1.5 font-medium text-accent transition hover:border-accent hover:bg-primaryLight"
      :title="t('action.save') + ' (' + getPlatformSpecialKey() + '+S)'"
      @click="invokeAction('request-response.save')"
    >
      <IconSave class="svg-icons" aria-hidden="true" />
      {{ t("action.save") }}
    </button>
  </div>
</template>
<script setup lang="ts">
import IconSave from "~icons/lucide/save"
import { invokeAction } from "~/helpers/actions"
import { getPlatformSpecialKey } from "~/helpers/platformutils"
import { navigateTabs } from "~/helpers/ui-states"
import { useI18n } from "~/composables/i18n"
export type RequestMode = "design" | "debug" | "cases" | "load" | "settings"
defineProps<{ modelValue: RequestMode; idPrefix: string }>()
defineEmits<{
  (event: "update:modelValue", value: RequestMode): void
  (event: "prepare", value: RequestMode): void
}>()
const t = useI18n()
const modes: { id: RequestMode; label: string }[] = [
  { id: "debug", label: "workbench.debug" },
  { id: "design", label: "workbench.design" },
  { id: "cases", label: "workbench.request_cases" },
  { id: "load", label: "workbench.load_test" },
  { id: "settings", label: "navigation.settings" },
]
</script>

<style scoped>
button:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}
</style>
