<template>
  <section class="min-w-0 space-y-2">
    <h3 class="font-medium">{{ t("workbench_publications.publish_variables") }}</h3>
    <WorkbenchSelect
      :model-value="environmentID ?? ''"
      :options="environmentOptions"
      :label="t('documentation.publish.environment')"
      :placeholder="t('workbench_publications.missing_environment')"
      @update:model-value="environmentID = $event || null"
    />
    <p class="text-xs leading-relaxed" :class="environmentID ? 'text-amber-600' : 'text-secondaryLight'">
      {{ t(environmentID ? "workbench_publications.default_warning" : "workbench_publications.placeholder_help") }}
    </p>
    <div v-if="failed" role="alert" class="flex items-center gap-2 text-red-500">
      {{ t("workbench_publications.variables_load_failed") }}
      <button type="button" class="text-accent" @click="emit('retry')">{{ t("action.retry") }}</button>
    </div>
    <p v-else-if="loading" role="status" class="text-secondaryLight">{{ t("state.loading") }}</p>
    <p v-else-if="!variables.length" class="text-secondaryLight">
      {{ t("workbench_publications.no_variables") }}
    </p>
    <div v-else class="max-h-64 overflow-y-auto rounded border border-divider">
      <div class="variable-row sticky top-0 bg-primaryLight text-xs font-medium text-secondaryDark">
        <span>{{ t("ui_detail.variable_name") }}</span>
        <span>{{ t("workbench_publications.published_value") }}</span>
      </div>
      <label v-for="variable in variables" :key="variable.key" class="variable-row border-t border-dividerLight">
        <code class="break-all text-xs text-secondaryDark">{{ variable.key }}</code>
        <input
          class="min-w-0 rounded border border-divider bg-primary px-2 py-1.5 text-secondaryDark placeholder:text-secondaryLight focus:border-accent focus:outline-none"
          :aria-label="t('workbench_publications.variable_override', { key: variable.key })"
          :value="overrides.get(variable.key) ?? ''"
          :placeholder="variable.uses[0]?.value || '<<' + variable.key + '>>'"
          :title="variable.uses[0]?.value"
          autocomplete="off"
          spellcheck="false"
          @input="emit('override', variable.key, ($event.target as HTMLInputElement).value)"
        />
      </label>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue"
import type { PublicationVariable } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import { useReadonlyStream } from "~/composables/stream"
import { environments$ } from "~/newstore/environments"
import WorkbenchSelect from "./Select.vue"

const t = useI18n()
const environmentID = defineModel<string | null>({ required: true })
defineProps<{
  variables: PublicationVariable[]
  overrides: ReadonlyMap<string, string>
  loading: boolean
  failed: boolean
}>()
const emit = defineEmits<{
  retry: []
  override: [key: string, value: string]
}>()
const environments = useReadonlyStream(environments$, [])
const environmentOptions = computed(() => [
  { value: "", label: t("environment.no_environment") },
  ...environments.value.map((env) => ({ value: env.id, label: env.name })),
])
</script>

<style scoped>
.variable-row {
  display: grid;
  grid-template-columns: minmax(0, 30%) minmax(0, 1fr);
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem 0.75rem;
}
</style>
