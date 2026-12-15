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
          <label class="block space-y-1">
            <span>{{ t("workbench_publications.title") }}</span>
            <input
              v-model="title"
              required
              maxlength="300"
              class="w-full rounded border border-divider bg-primary px-3 py-2 text-secondaryDark"
            />
          </label>
          <section v-if="!previous || previous.options" class="space-y-2">
            <h3 class="font-medium">分享与通知</h3>
            <PublicationOptions ref="options" :initial="previous?.options" />
          </section>
          <p v-if="!scope.folders.length" class="text-secondaryLight">
            {{ t("workbench.no_collections") }}
          </p>
          <div v-else class="space-y-2">
            <PublicationScope
              :model-value="selected"
              :catalog="scope"
              @update:model-value="selected = $event"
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
  type PublicationOptions as Options,
} from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import PublicationOptions from "./PublicationOptions.vue"
import PublicationScope from "./PublicationScope.vue"

const props = defineProps<{
  scope: PublicationFolder
  publication?: PublicationDetails
}>()
const emit = defineEmits<{
  close: []
  saved: [PublicationDetails]
  optionsSaved: [Options]
}>()
const t = useI18n()
const previous = props.publication
const options = ref<InstanceType<typeof PublicationOptions>>()
const requests = publicationRequests(props.scope)
const title = ref(previous?.title ?? "")
const publishedIDs = new Set(previous?.requests.map(({ id }) => id))
const initialSelection = new Set(
  requests.filter(({ id }) => publishedIDs.has(id)).map(({ id }) => id)
)
const selected = shallowRef(initialSelection)
const saving = ref(false)
const saveError = ref("")
const samePublication = computed(
  () =>
    title.value.trim() === previous?.title &&
    selected.value.size === initialSelection.size &&
    [...selected.value].every((id) => initialSelection.has(id))
)
const canSave = computed(
  () =>
    !!title.value.trim() &&
    (selected.value.size > 0 || (!!previous?.options && samePublication.value))
)
let disposed = false

function close() {
  if (!saving.value) emit("close")
}

onBeforeUnmount(() => {
  disposed = true
})

async function save() {
  if (saving.value || !canSave.value) return
  saving.value = true
  saveError.value = ""
  try {
    const path = props.publication
      ? `publications/${encodeURIComponent(props.publication.id)}`
      : "publications"
    const settings = await options.value?.readChanges()
    if (samePublication.value && settings) {
      await workbenchMcpAPI(`${path}/options`, settings)
      if (!disposed) emit("optionsSaved", settings)
      return
    }
    if (!selected.value.size) {
      if (!disposed) emit("close")
      return
    }
    const saved = await workbenchMcpAPI<PublicationDetails>(path, {
      ...(settings ? { options: settings } : {}),
      title: title.value.trim(),
      requestIDs: [...selected.value],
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
