<template>
  <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    <h3 class="font-medium">
      {{ title ?? t("workbench_publications.scope") }}
    </h3>
    <div class="flex items-center gap-3">
      <span class="text-tiny text-secondaryLight" aria-live="polite">
        {{ t("workbench_publications.selected", { count: modelValue.size }) }}
      </span>
      <label
        class="flex cursor-pointer items-center gap-1.5 text-secondaryDark"
      >
        <input
          type="checkbox"
          class="accent-accent"
          :checked="scope.all.checked"
          :indeterminate="scope.all.mixed"
          :disabled="!scope.all.ids.length"
          @change="
            toggleSelection(
              scope.all.ids,
              ($event.target as HTMLInputElement).checked
            )
          "
        />
        {{ t("workbench_publications.select_all") }}
      </label>
    </div>
  </div>
  <ul
    class="max-h-72 overflow-auto rounded border border-dividerLight bg-primary"
  >
    <li
      v-for="row in scope.rows"
      :key="`${row.kind}:${row.id}`"
      class="flex min-h-9 items-center gap-0.5 border-b border-dividerLight pr-2 last:border-0"
      :style="{
        paddingInlineStart: `${0.25 + Math.min(row.depth, 6) * 0.75}rem`,
      }"
    >
      <button
        v-if="row.kind === 'folder' && row.ids.length"
        type="button"
        class="inline-flex h-8 w-6 shrink-0 items-center justify-center rounded text-secondaryLight hover:bg-primaryLight"
        :aria-label="row.name"
        :aria-expanded="expanded.has(row.id)"
        @click="toggleFolder(row.id)"
      >
        <IconChevronRight
          class="h-4 w-4"
          :class="{ 'rotate-90': expanded.has(row.id) }"
        />
      </button>
      <span v-else class="w-6 shrink-0" aria-hidden="true" />
      <label class="flex min-w-0 flex-1 items-center gap-2 py-1.5">
        <input
          type="checkbox"
          class="shrink-0 accent-accent"
          :checked="row.checked"
          :indeterminate="row.mixed"
          :disabled="!row.ids.length"
          @change="
            toggleSelection(
              row.ids,
              ($event.target as HTMLInputElement).checked
            )
          "
        />
        <IconFolder
          v-if="row.kind === 'folder'"
          class="h-4 w-4 shrink-0 text-secondaryLight"
        />
        <span
          v-else-if="row.method"
          class="shrink-0 font-mono text-tiny text-secondaryLight"
        >
          {{ row.method }}
        </span>
        <span
          class="min-w-0 break-words"
          :class="{ 'font-medium': row.kind === 'folder' }"
        >
          {{ row.name }}
        </span>
        <span
          v-if="row.kind === 'folder' && row.checked"
          :title="t('workbench_publications.follow_folders')"
        >
          <IconRefreshCw class="svg-icons shrink-0 text-accent" />
        </span>
        <span
          v-if="row.kind === 'folder'"
          class="ml-auto shrink-0 text-tiny text-secondaryLight"
        >
          {{ row.ids.length }}
        </span>
      </label>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { computed, ref } from "vue"
import type { PublicationFolder } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import IconChevronRight from "~icons/lucide/chevron-right"
import IconRefreshCw from "~icons/lucide/refresh-cw"
import IconFolder from "~icons/lucide/folder"

const props = defineProps<{
  title?: string
  catalog: PublicationFolder
  modelValue: ReadonlySet<string>
}>()
const emit = defineEmits<{ "update:modelValue": [Set<string>] }>()
const t = useI18n()
const expanded = ref(new Set<string>())

type Row = {
  kind: "folder" | "request"
  id: string
  name: string
  method?: string
  depth: number
  ids: string[]
  checked: boolean
  mixed: boolean
}

const scope = computed(() => {
  const rows: Row[] = []
  function visit(
    folder: PublicationFolder,
    depth: number,
    visible: boolean
  ): Row {
    const row: Row = {
      kind: "folder",
      id: folder.id,
      name: folder.name,
      depth,
      ids: [],
      checked: false,
      mixed: false,
    }
    if (visible && depth >= 0) rows.push(row)
    const showChildren = visible && (depth < 0 || expanded.value.has(folder.id))
    for (const child of folder.folders)
      row.ids.push(...visit(child, depth + 1, showChildren).ids)
    for (const request of folder.requests) {
      row.ids.push(request.id)
      if (showChildren)
        rows.push({
          ...request,
          kind: "request",
          depth: depth + 1,
          ids: [request.id],
          checked: props.modelValue.has(request.id),
          mixed: false,
        })
    }
    const count = row.ids.filter((id) => props.modelValue.has(id)).length
    row.checked = count > 0 && count === row.ids.length
    row.mixed = count > 0 && count < row.ids.length
    return row
  }
  const all = visit(props.catalog, -1, true)
  return { all, rows }
})

function toggleFolder(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id)
  else expanded.value.add(id)
}

function toggleSelection(ids: string[], checked: boolean) {
  const next = new Set(props.modelValue)
  for (const id of ids) {
    if (checked) next.add(id)
    else next.delete(id)
  }
  emit("update:modelValue", next)
}
</script>
