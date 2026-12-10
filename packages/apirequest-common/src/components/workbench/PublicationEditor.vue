<template>
  <HoppSmartModal
    dialog
    :title="
      t(
        publication
          ? 'workbench_publications.settings'
          : 'workbench_publications.new'
      )
    "
    @close="close"
  >
    <template #body>
      <form
        id="documentation-publication-form"
        class="space-y-4"
        @submit.prevent="save"
      >
        <fieldset :disabled="saving" class="space-y-4">
          <div class="grid gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <label class="block space-y-1">
              <span>{{ t("workbench_publications.title") }}</span>
              <input
                v-model="title"
                required
                maxlength="300"
                class="w-full rounded border border-divider bg-primary px-3 py-2 text-secondaryDark"
              />
            </label>
            <div class="min-w-0 space-y-1">
              <span>{{ t("documentation.publish.environment") }}</span>
              <WorkbenchSelect
                :model-value="environmentID"
                :options="environmentOptions"
                :label="t('documentation.publish.environment')"
                @update:model-value="changeEnvironment"
              />
            </div>
          </div>
          <p v-if="!scope.folders.length" class="text-secondaryLight">
            {{ t("workbench.no_collections") }}
          </p>
          <div v-else class="space-y-2">
            <PublicationScope
              :model-value="selected"
              :catalog="scope"
              @update:model-value="changeSelection"
            />
          </div>
          <PublicationVariables
            v-if="selected.size"
            v-model="variableSettings"
            :variables="variables"
            :request-labels="requestLabels"
            :loading="loadingVariables || !!variableError"
          />
          <div
            v-if="variableError"
            class="flex flex-wrap items-center gap-2"
            role="alert"
          >
            <p class="text-red-500">{{ variableError }}</p>
            <HoppButtonSecondary
              type="button"
              :label="t('action.retry')"
              @click="prepareVariables(0)"
            />
          </div>
        </fieldset>
        <p v-if="saveError" role="alert" class="text-red-500">
          {{ saveError }}
        </p>
      </form>
    </template>
    <template #footer>
      <HoppButtonSecondary
        :label="t('action.cancel')"
        :disabled="saving"
        @click="close"
      />
      <HoppButtonPrimary
        type="submit"
        form="documentation-publication-form"
        :label="t(publication ? 'action.save' : 'documentation.publish.button')"
        :disabled="saving || !canSave"
        :loading="saving"
      />
    </template>
  </HoppSmartModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from "vue"
import {
  publicationRequests,
  type PublicationDetails,
  type PublicationFolder,
  type PublicationVariable,
  type PublicationVariableSetting,
} from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import { useReadonlyStream } from "~/composables/stream"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import { environments$ } from "~/newstore/environments"
import IconLayers from "~icons/lucide/layers"
import IconMinus from "~icons/lucide/minus"
import PublicationScope from "./PublicationScope.vue"
import PublicationVariables from "./PublicationVariables.vue"

const props = defineProps<{
  scope: PublicationFolder
  publication?: PublicationDetails
}>()
const emit = defineEmits<{ close: []; saved: [PublicationDetails] }>()
const t = useI18n()
const previous = props.publication
const requests = publicationRequests(props.scope)
const title = ref(previous?.title ?? "")
const publishedIDs = new Set(previous?.requests.map(({ id }) => id))
const selected = shallowRef(
  new Set(requests.filter(({ id }) => publishedIDs.has(id)).map(({ id }) => id))
)
const saving = ref(false)
const saveError = ref("")
const environments = useReadonlyStream(environments$, [])
const environmentID = ref(previous?.environmentID ?? "")
const variables = shallowRef<PublicationVariable[]>(
  (previous?.variables ?? []).flatMap((variable) => {
    const uses = variable.uses.filter(({ id }) => selected.value.has(id))
    return uses.length ? [{ ...variable, uses }] : []
  })
)
const variableSettings = shallowRef<PublicationVariableSetting[]>(
  previous?.variableSettings ?? []
)
const loadingVariables = ref(false)
const variableError = ref("")
const requestLabels = new Map(
  requests.map(({ id, path, name }) => [id, [...path, name].join(" / ")])
)
const canSave = computed(
  () =>
    !!title.value.trim() &&
    !!selected.value.size &&
    !loadingVariables.value &&
    !variableError.value
)
const environmentOptions = computed(() => {
  const options = [
    { value: "", label: t("environment.no_environment"), icon: IconMinus },
    ...environments.value.flatMap(({ id, name }) =>
      id ? [{ value: id, label: name, icon: IconLayers }] : []
    ),
  ]
  const savedID = previous?.environmentID
  if (savedID && !options.some(({ value }) => value === savedID))
    options.push({
      value: savedID,
      label: previous.environmentName || savedID,
      icon: IconLayers,
    })
  return options
})
let variableRequest: AbortController | undefined
let variableTimer: ReturnType<typeof setTimeout> | undefined
let disposed = false

function close() {
  if (!saving.value) emit("close")
}

onBeforeUnmount(() => {
  disposed = true
  variableRequest?.abort()
  clearTimeout(variableTimer)
})

function prepareVariables(delay = 140) {
  variableRequest?.abort()
  clearTimeout(variableTimer)
  variableError.value = ""
  if (!selected.value.size) {
    variables.value = []
    loadingVariables.value = false
    return
  }

  const request = new AbortController()
  variableRequest = request
  loadingVariables.value = true
  const input = {
    requestIDs: [...selected.value],
    environmentID: environmentID.value || null,
  }
  variableTimer = setTimeout(async () => {
    try {
      const result = await workbenchMcpAPI<PublicationVariable[]>(
        "publications/variables",
        input,
        request.signal
      )
      if (!request.signal.aborted) variables.value = result
    } catch {
      if (!request.signal.aborted)
        variableError.value = t("workbench_publications.variables_load_failed")
    } finally {
      if (!request.signal.aborted) loadingVariables.value = false
    }
  }, delay)
}

function changeEnvironment(id: string) {
  if (id === environmentID.value) return
  environmentID.value = id
  prepareVariables()
}

function changeSelection(selection: Set<string>) {
  selected.value = selection
  prepareVariables()
}

async function save() {
  if (saving.value || !canSave.value) return
  saving.value = true
  saveError.value = ""
  try {
    const path = props.publication
      ? `publications/${encodeURIComponent(props.publication.id)}`
      : "publications"
    const saved = await workbenchMcpAPI<PublicationDetails>(path, {
      title: title.value.trim(),
      requestIDs: [...selected.value],
      environmentID: environmentID.value || null,
      variableSettings: variableSettings.value,
    })
    if (!disposed) emit("saved", saved)
  } catch (cause) {
    if (!disposed)
      saveError.value =
        cause instanceof Error
          ? cause.message
          : t("documentation.publish.publish_error")
  } finally {
    saving.value = false
  }
}
</script>
