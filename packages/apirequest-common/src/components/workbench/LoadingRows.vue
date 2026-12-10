<template>
  <div
    :class="{ 'workbench-panel mb-6 p-5': panel }"
    role="status"
    aria-busy="true"
  >
    <span class="sr-only">{{ t("state.loading") }}</span>
    <div aria-hidden="true" data-testid="loading-rows">
      <div
        v-for="row in rows ?? (kind === 'automation' ? 4 : 2)"
        :key="row"
        class="flex flex-col items-stretch gap-3 border-b border-dividerLight py-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="min-w-0 flex-1">
          <div class="h-[var(--line-height-body)] w-36 max-w-full rounded bg-primaryLight" />
          <div class="mt-1 h-4 w-52 max-w-full rounded bg-primaryLight" />
          <div v-if="kind === 'automation'" class="mt-1 h-4" />
        </div>
        <div class="h-9 w-20 shrink-0 rounded bg-primaryLight" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from "~/composables/i18n"

withDefaults(defineProps<{ panel?: boolean; rows?: number; kind?: string }>(), { panel: true })
const t = useI18n()
</script>
