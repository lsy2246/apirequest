<template>
  <div
    ref="editor"
    class="relative flex min-w-0 flex-1 items-center gap-2"
    @keydown.esc.stop.prevent.capture="emit('cancel')"
  >
    <input
      ref="address"
      v-model="query"
      :aria-label="t('workbench.request_path')"
      :placeholder="t('workbench.request_path')"
      :aria-invalid="!!error"
      autocomplete="off"
      spellcheck="false"
      class="h-8 min-w-0 flex-1 rounded-md border bg-primary px-3 text-secondaryDark outline-none"
      :class="error ? 'border-red-500' : 'border-accent'"
      @input="reset"
      @keydown.down.prevent="highlight(1)"
      @keydown.up.prevent="highlight(-1)"
      @keydown.enter="onEnter"
    />
    <button
      type="button"
      class="shrink-0 rounded-md bg-accent p-2 text-accentContrast"
      :aria-label="t('workbench.go_to_path')"
      :title="t('workbench.go_to_path')"
      @click="navigate"
    >
      <IconArrowRight class="h-4 w-4" />
    </button>
    <button
      type="button"
      class="shrink-0 p-1 text-secondary hover:text-accent"
      :aria-label="t('action.cancel')"
      @click="emit('cancel')"
    >
      <IconX class="h-4 w-4" />
    </button>
    <div
      v-if="showChoices || error"
      ref="choices"
      class="absolute inset-x-0 top-full mt-1 max-h-60 overflow-auto rounded-lg border border-divider bg-primary p-1 shadow-lg"
    >
      <p v-if="error" role="alert" class="px-3 py-2 text-red-500">
        {{ error }}
      </p>
      <button
        v-for="(entry, index) in suggestions"
        :key="entry.key"
        :title="entry.label"
        type="button"
        class="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-primaryLight"
        :class="
          index === highlighted
            ? 'bg-primaryLight text-accent'
            : 'text-secondaryDark'
        "
        @click="choose(entry)"
      >
        <span
          v-if="entry.method"
          class="shrink-0 text-tiny font-semibold text-accent"
          >{{ entry.method }}</span
        >
        <IconFolder v-else class="h-4 w-4 shrink-0 text-secondaryLight" />
        <span class="min-w-0 flex-1 break-words">{{ itemOf(entry).name }}</span>
        <IconCheck
          v-if="entry.label === currentPath"
          class="h-4 w-4 shrink-0 text-accent"
        />
      </button>
      <p v-if="!suggestions.length && !error" class="p-3 text-secondaryLight">
        {{ t("state.nothing_found") }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef } from "vue"
import { onClickOutside } from "@vueuse/core"
import { publicationID, type HoppCollection } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import {
  listAddresses,
  listFolderPaths,
  matchingAddresses,
  normalizeFolderPath,
  type AddressEntry,
} from "~/helpers/collection/paths"
import IconArrowRight from "~icons/lucide/arrow-right"
import IconCheck from "~icons/lucide/check"
import IconFolder from "~icons/lucide/folder"
import IconX from "~icons/lucide/x"

const props = defineProps<{ root: HoppCollection; currentPath: string }>()
const emit = defineEmits<{ cancel: []; select: [id: string] }>()
const t = useI18n()
const editor = ref<HTMLElement>()
const address = ref<HTMLInputElement>()
const choices = ref<HTMLElement>()
const query = ref(props.currentPath)
const error = ref("")
const highlighted = ref(-1)
const directory = shallowRef<AddressEntry>()
const showChoices = computed(
  () => query.value !== props.currentPath || highlighted.value >= 0
)

onMounted(() => address.value?.select())
onClickOutside(editor, () => emit("cancel"))

// 只使用当前发布版本的目录。文档标题不属于路径，根目录下的接口也能直接跳转。
const entries = computed(() => {
  const folders = listFolderPaths([props.root])
  return listAddresses(folders)
    .filter(
      (entry) =>
        entry.requestIndex !== undefined || entry.directory !== folders[0]
    )
    .map((entry) => ({
      ...entry,
      label: entry.label.slice(props.root.name.length + 1),
    }))
})
function itemOf(entry: AddressEntry) {
  const folder = entry.directory.folder
  return entry.requestIndex === undefined
    ? folder
    : folder.requests[entry.requestIndex]
}
const suggestions = computed(() => {
  const path = normalizeFolderPath(query.value)
  const slash = path.lastIndexOf("/")
  const browsing = /[\\/]$/.test(query.value.trim())
  const parent = browsing ? path : path.substring(0, slash)
  const term =
    browsing || query.value === props.currentPath ? "" : path.slice(slash + 1)
  return entries.value
    .filter((entry) => {
      const name = itemOf(entry).name
      const folder = entry.label.slice(0, entry.label.length - name.length)
      return (
        normalizeFolderPath(folder) === parent &&
        normalizeFolderPath(name).includes(term)
      )
    })
    .sort(
      (a, b) =>
        Number(normalizeFolderPath(b.label) === path) -
        Number(normalizeFolderPath(a.label) === path)
    )
})

function reset() {
  error.value = ""
  highlighted.value = -1
  directory.value = undefined
  if (choices.value) choices.value.scrollTop = 0
}
function choose(entry: AddressEntry) {
  if (entry.requestIndex !== undefined) {
    emit("select", publicationID(itemOf(entry)))
    return
  }
  reset()
  directory.value = entry
  query.value = entry.label + "/"
  address.value?.focus()
}
async function highlight(step: number) {
  const count = suggestions.value.length
  if (!count) return
  highlighted.value =
    highlighted.value < 0
      ? step > 0
        ? 0
        : count - 1
      : (highlighted.value + step + count) % count
  await nextTick()
  choices.value
    ?.querySelectorAll("button")
    [highlighted.value]?.scrollIntoView?.({ block: "nearest" })
}
function onEnter(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  navigate()
}
function navigate() {
  const choice = suggestions.value[highlighted.value] ?? directory.value
  const matches = choice
    ? [choice]
    : matchingAddresses(entries.value, query.value)
  if (matches.length === 1) {
    emit("select", publicationID(itemOf(matches[0])))
    return
  }
  error.value = t(
    matches.length ? "workbench.path_ambiguous" : "workbench.path_not_found"
  )
  address.value?.focus()
}
</script>
