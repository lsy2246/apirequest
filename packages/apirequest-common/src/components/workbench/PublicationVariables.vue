<template>
  <fieldset :disabled="loading" :aria-busy="loading" class="min-w-0 space-y-2">
    <div class="flex items-baseline justify-between gap-2">
      <h3 class="font-medium">{{ t("workbench_publications.variables") }}</h3>
      <span class="text-xs text-secondaryLight" aria-live="polite">
        {{
          t("workbench_publications.variables_selected", {
            selected: selectedCount,
            total: variables.length,
          })
        }}
      </span>
    </div>

    <input
      v-model="search"
      type="search"
      class="w-full rounded border border-divider bg-primary px-3 py-2 text-secondaryDark"
      :aria-label="t('workbench_publications.search_variables')"
      :placeholder="t('workbench_publications.search_variables')"
    />

    <div
      ref="scroll"
      class="variable-table max-h-72 overflow-y-auto rounded border border-dividerLight [scrollbar-gutter:stable] [scroll-padding-top:2rem]"
      role="region"
      :aria-label="t('workbench_publications.variables')"
    >
      <div
        class="variable-columns sticky top-0 z-10 border-b border-dividerLight bg-primaryLight px-2 py-2 text-xs text-secondaryLight"
      >
        <label class="flex min-w-0 items-center gap-1.5">
          <input
            type="checkbox"
            class="accent-accent"
            :checked="allVisible"
            :indeterminate="someVisible && !allVisible"
            :disabled="!visible.length"
            @change="toggleVisible(($event.target as HTMLInputElement).checked)"
          />
          {{
            t(
              search.trim()
                ? "workbench_publications.matching_variables"
                : "workbench_publications.select_all"
            )
          }}
        </label>
        <span class="px-2">{{
          t("workbench_publications.published_value")
        }}</span>
        <span class="pr-5 text-right">{{
          t("workbench_publications.using_requests")
        }}</span>
      </div>

      <div
        v-for="variable in visible"
        :key="variable.key"
        class="variable-row border-b border-dividerLight last:border-b-0"
      >
        <div class="variable-columns min-h-10 px-2 py-1.5">
          <label class="flex min-w-0 items-center gap-1.5">
            <input
              type="checkbox"
              class="shrink-0 accent-accent"
              :checked="isEnabled(variable.key)"
              @change="
                setEnabled(
                  variable.key,
                  ($event.target as HTMLInputElement).checked
                )
              "
            />
            <code class="min-w-0 break-all text-xs">{{ variable.key }}</code>
          </label>
          <input
            type="text"
            maxlength="16384"
            class="min-w-0 rounded border border-divider bg-primary px-2 py-1 font-mono text-xs disabled:bg-primaryLight disabled:text-secondaryLight"
            :aria-label="
              t('workbench_publications.variable_override', {
                key: variable.key,
              })
            "
            :disabled="variable.secret || !isEnabled(variable.key)"
            :value="overrideValue(variable)"
            :placeholder="placeholder(variable)"
            @input="
              editValue(variable.key, ($event.target as HTMLInputElement).value)
            "
          />
          <button
            type="button"
            class="inline-flex min-h-8 shrink-0 items-center justify-end gap-1 rounded px-0.5 text-xs text-secondary hover:bg-primaryLight"
            :aria-label="
              t('workbench_publications.variable_uses', {
                key: variable.key,
                count: variable.uses.length,
              })
            "
            :aria-expanded="expanded === variable.key"
            @click="expanded = expanded === variable.key ? '' : variable.key"
          >
            {{
              t("workbench_publications.request_count", {
                count: variable.uses.length,
              })
            }}
            <IconChevronRight
              class="h-3.5 w-3.5 shrink-0"
              :class="{ 'rotate-90': expanded === variable.key }"
              aria-hidden="true"
            />
          </button>
        </div>
        <div
          v-if="expanded === variable.key"
          class="col-span-full mb-2 ml-7 mr-2 space-y-2 rounded bg-primaryLight p-2"
        >
          <label
            v-for="use in variable.uses"
            :key="use.id"
            class="grid items-center gap-1.5 sm:grid-cols-2 sm:gap-2"
          >
            <span
              class="min-w-0 break-words text-xs"
              :title="requestLabels.get(use.id)"
              >{{ requestLabels.get(use.id) || use.id }}</span
            >
            <input
              type="text"
              maxlength="16384"
              class="min-w-0 rounded border border-divider bg-primary px-2 py-1 font-mono text-xs disabled:bg-primaryLight disabled:text-secondaryLight"
              :disabled="variable.secret || !isEnabled(variable.key)"
              :value="overrideValue(variable, use.id)"
              :placeholder="placeholder(variable, use)"
              @input="
                editValue(
                  variable.key,
                  ($event.target as HTMLInputElement).value,
                  use.id
                )
              "
            />
          </label>
        </div>
      </div>
      <p
        v-if="!visible.length"
        class="col-span-full px-2 py-4 text-center text-xs text-secondaryLight"
        role="status"
      >
        {{
          t(
            loading
              ? "state.loading"
              : search.trim()
                ? "state.nothing_found"
                : "workbench_publications.no_variables"
          )
        }}
      </p>
    </div>
  </fieldset>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue"
import type {
  PublicationVariable,
  PublicationVariableSetting,
} from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import IconChevronRight from "~icons/lucide/chevron-right"

const props = defineProps<{
  variables: PublicationVariable[]
  requestLabels: ReadonlyMap<string, string>
  loading: boolean
}>()
const model = defineModel<PublicationVariableSetting[]>({ required: true })
const t = useI18n()
const scroll = ref<HTMLElement | null>(null)
const search = ref("")
const expanded = ref("")
const rules = computed(
  () => new Map(model.value.map((setting) => [setting.key, setting]))
)
const requestsByKey = computed(
  () =>
    new Map(
      model.value.map(({ key, requests }) => [
        key,
        new Map(requests?.map(({ id, value }) => [id, value])),
      ])
    )
)
const visible = computed(() => {
  const query = search.value.trim().toLowerCase()
  return props.variables.filter(({ key }) => key.toLowerCase().includes(query))
})
const selectedCount = computed(
  () => props.variables.filter(({ key }) => isEnabled(key)).length
)
const allVisible = computed(
  () =>
    !!visible.value.length && visible.value.every(({ key }) => isEnabled(key))
)
const someVisible = computed(() =>
  visible.value.some(({ key }) => isEnabled(key))
)

watch(search, () => {
  expanded.value = ""
  if (scroll.value) scroll.value.scrollTop = 0
})

function isEnabled(key: string) {
  return rules.value.get(key)?.enabled !== false
}

function overrideValue(variable: PublicationVariable, requestID?: string) {
  const { key, secret } = variable
  if (secret || !isEnabled(key)) return ""
  return (
    (requestID
      ? requestsByKey.value.get(key)?.get(requestID)
      : rules.value.get(key)?.value) ?? ""
  )
}

function effectiveValue(key: string, use: PublicationVariable["uses"][number]) {
  return (
    requestsByKey.value.get(key)?.get(use.id) ||
    rules.value.get(key)?.value ||
    use.value ||
    ""
  )
}

const defaultsByKey = computed(
  () =>
    new Map(
      props.variables.map((variable) => [
        variable.key,
        new Set(variable.uses.map((use) => effectiveValue(variable.key, use))),
      ])
    )
)

function placeholder(
  variable: PublicationVariable,
  use?: PublicationVariable["uses"][number]
) {
  if (variable.secret) return t("workbench_publications.secret_placeholder")
  if (!isEnabled(variable.key)) return t("state.disabled")
  if (use)
    return effectiveValue(variable.key, use) || t("documentation.not_set")
  const defaults = defaultsByKey.value.get(variable.key)
  if (defaults && defaults.size > 1)
    return t("workbench_publications.per_request_values")
  return defaults?.values().next().value || t("documentation.not_set")
}

function update(
  settings: Map<string, PublicationVariableSetting>,
  key: string,
  patch: Partial<PublicationVariableSetting>
) {
  const rule = { ...settings.get(key), ...patch, key }
  if (rule.enabled !== false && !rule.value && !rule.requests?.length)
    settings.delete(key)
  else settings.set(key, rule)
}

function change(key: string, patch: Partial<PublicationVariableSetting>) {
  const settings = new Map(rules.value)
  update(settings, key, patch)
  model.value = [...settings.values()]
}

function setEnabled(key: string, enabled: boolean) {
  change(key, { enabled: enabled ? undefined : false })
}

function toggleVisible(enabled: boolean) {
  const settings = new Map(rules.value)
  for (const { key } of visible.value)
    update(settings, key, { enabled: enabled ? undefined : false })
  model.value = [...settings.values()]
}

function editValue(key: string, value: string, requestID?: string) {
  if (!requestID) {
    change(key, { value: value || undefined })
    return
  }
  const requests = new Map(requestsByKey.value.get(key))
  if (value) requests.set(requestID, value)
  else requests.delete(requestID)
  change(key, { requests: [...requests].map(([id, value]) => ({ id, value })) })
}
</script>

<style scoped>
.variable-table {
  display: grid;
  grid-template-columns: minmax(4.5rem, 0.85fr) minmax(0, 1fr) max-content;
  column-gap: 0.375rem;
}

.variable-row,
.variable-columns {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
}

.variable-columns {
  align-items: center;
}
</style>
