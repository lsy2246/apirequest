<template>
  <fieldset
    class="min-w-0 space-y-3"
    data-testid="automation-case-selector"
    :aria-busy="selectingGroup"
  >
    <legend class="font-semibold">{{ t("automation_cases.title") }}</legend>
    <div class="flex flex-wrap items-center gap-2">
      <label class="min-w-0 flex-1">
        <span class="sr-only">{{ t("automation_cases.search") }}</span>
        <input
          v-model="search"
          type="search"
          class="input w-full"
          :placeholder="t('automation_cases.search')"
        />
      </label>
      <label class="flex items-center gap-2 text-xs text-secondaryLight">
        <input v-model="onlySelected" type="checkbox" />{{
          t("automation_cases.only_selected")
        }}
      </label>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <label class="flex items-center gap-2">
        <input
          type="checkbox"
          :checked="
            selectableIDs.length > 0 &&
            selectedVisibleCount === selectableIDs.length
          "
          :indeterminate="
            selectedVisibleCount > 0 &&
            selectedVisibleCount < selectableIDs.length
          "
          :disabled="!selectableIDs.length"
          :aria-label="remote && !filtering ? t('automation_cases.select_loaded') : undefined"
          :aria-disabled="selectingGroup || undefined"
          @click="preventSelectionWhilePending"
          @change="toggleIDs(selectableIDs)"
        />
        <span data-testid="automation-case-selection-count">
          <template v-if="filtering || !remote">
            {{ t(filtering ? "automation_cases.select_filtered" : "collection_runner.select_all") }} ·
          </template>
          {{ selectedVisibleCount }} / {{ selectableIDs.length }}
        </span>
      </label>
      <div class="flex gap-3 text-secondaryLight">
        <button v-if="!remote" type="button" @click="expandAll">
          {{ t("automation_cases.expand_all") }}
        </button>
        <button type="button" @click="collapseAll">
          {{ t("automation_cases.collapse_all") }}
        </button>
      </div>
    </div>
    <div
      class="max-h-80 overflow-auto rounded border border-divider"
      data-testid="case-tree"
    >
      <ul v-if="rows.length" class="py-1">
        <li
          v-for="row in rows"
          :key="row.node.key"
          class="flex min-w-0 items-center gap-2 pr-3 hover:bg-primaryLight"
          :style="{ paddingInlineStart: `${8 + row.depth * 18}px` }"
        >
          <button
            v-if="
              row.node.children.length || canLoadFolder(row.node.key)
            "
            type="button"
            class="flex h-8 w-6 shrink-0 items-center justify-center text-secondaryLight"
            :aria-label="row.node.name"
            :aria-expanded="isExpanded(row.node.key)"
            :aria-busy="row.node.kind === 'folder' && loadingFolders?.has(folderID(row.node.key))"
            @click="toggleExpanded(row.node.key)"
          >
            <IconChevronRight
              class="svg-icons transition-transform"
              :class="{ 'rotate-90': isExpanded(row.node.key) }"
            />
          </button>
          <span v-else class="w-6 shrink-0" />
          <label
            class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-2"
            :class="{
              'cursor-default text-secondaryLight': !row.node.caseIDs.length && !canSelectGroup(row),
            }"
          >
            <input
              type="checkbox"
              :aria-label="row.node.name"
              :data-node-key="row.node.key"
              :checked="groupChecked(row)"
              :indeterminate="selectedCount(row.node) > 0 && !groupChecked(row)"
              :disabled="!canSelectGroup(row) && !caseIDsForNode(row.node).length"
              :aria-disabled="selectingGroup || undefined"
              @click="selectIncompleteGroup($event, row)"
              @change="!canSelectGroup(row) && toggleIDs(caseIDsForNode(row.node))"
            />
            <IconFolder
              v-if="row.node.kind === 'folder'"
              class="svg-icons shrink-0 text-secondaryLight"
            />
            <span
              v-else-if="row.node.kind === 'request'"
              class="shrink-0 font-mono text-tiny"
              :style="{ color: getMethodLabelColor(row.node.method ?? '') }"
              >{{ row.node.method }}</span
            >
            <IconFlaskConical
              v-else
              class="svg-icons shrink-0 text-secondaryLight"
            />
            <span
              class="min-w-0 flex-1 break-words"
              :class="{ 'font-medium': row.node.kind === 'folder' }"
              >{{ row.node.name }}</span
            >
            <span
              v-if="planEditor && row.node.kind !== 'case' && !filtering && groupChecked(row)"
              :title="t('automation_cases.help')"
            >
              <IconRefreshCw class="svg-icons shrink-0 text-accent" />
            </span>
            <span
              v-if="row.node.timeoutMs"
              class="shrink-0 text-tiny text-secondaryLight"
              >{{ row.node.timeoutMs }} ms</span
            >
            <span
              v-if="row.node.kind !== 'case' && (row.node.caseIDs.length || row.complete)"
              class="shrink-0 text-tiny text-secondaryLight"
              >{{
                row.node.raw
                  ? t("automation_cases.raw_request")
                  : row.node.caseIDs.length
                  ? `${selectedCount(row.node)} / ${caseIDsForNode(row.node).length}`
                  : t("automation_cases.no_cases")
              }}</span
            >
          </label>
        </li>
      </ul>
      <p v-else-if="!searching" class="p-4 text-sm text-secondaryLight">
        {{ t("automation_cases.no_matches") }}
      </p>
    </div>
    <p v-if="planEditor" class="text-xs leading-relaxed text-secondaryLight">
      {{ t("automation_cases.help") }}
    </p>
    <p role="status" class="min-h-5 text-xs leading-5 text-secondaryLight">
      <template v-if="selectingGroup">
        {{ t("automation_cases.selecting_group") }}
      </template>
      <template v-else-if="searching">{{ t("state.loading") }}</template>
      <template v-else-if="!selected.length">
        {{ t("automation_cases.empty") }}
      </template>
    </p>
  </fieldset>
</template>

<script setup lang="ts">
import { getMethodLabelColor } from "~/helpers/rest/labelColoring"
import { computed, ref, watch } from "vue"
import type { AutomationConfig, HoppCollection } from "@apirequest/data"
import {
  automationCaseTree,
  type AutomationCaseGroup,
  type RequestCaseSummary,
  type AutomationCaseNode,
} from "~/helpers/request-cases/automation"
import { useI18n } from "~/composables/i18n"
import IconChevronRight from "~icons/lucide/chevron-right"
import IconRefreshCw from "~icons/lucide/refresh-cw"
import IconFolder from "~icons/lucide/folder"
import IconFlaskConical from "~icons/lucide/flask-conical"

const props = defineProps<{
  collections: HoppCollection[]
  cases: Readonly<Record<string, readonly RequestCaseSummary[]>>
  modelValue?: string[]
  rawRequests?: ReadonlySet<string>
  remote?: boolean
  complete?: boolean
  planEditor?: boolean
  followSelection?: AutomationConfig["followSelection"]
  loadedFolders?: ReadonlySet<string>
  loadedRequests?: ReadonlySet<string>
  loadingFolders?: ReadonlySet<string>
  failedFolders?: ReadonlySet<string>
  searching?: boolean
  selectingGroup?: boolean
}>()
const emit = defineEmits<{
  (e: "update:modelValue", ids: string[]): void
  (e: "browse-folder", id: string): void
  (e: "search", query: string): void
  (e: "select-group", group: AutomationCaseGroup): void
}>()
const t = useI18n()
const search = ref("")
const onlySelected = ref(false)
const expanded = ref(new Set<string>())
const filterCollapsed = ref(new Set<string>())
const tree = computed(() => automationCaseTree(props.collections, props.cases, props.rawRequests))
const allIDs = computed(() => tree.value.flatMap((node) => node.caseIDs))
const selected = computed(() =>
  allIDs.value.filter(
    (id) => !props.modelValue || props.modelValue.includes(id)
  )
)
const selection = computed(() => new Set(selected.value))
const selectableIDSet = computed(() => new Set(selectableIDs.value))
const caseIDsForNode = (node: AutomationCaseNode) =>
  filtering.value
    ? node.caseIDs.filter((id) => selectableIDSet.value.has(id))
    : node.caseIDs
const selectedCount = (node: AutomationCaseNode) =>
  caseIDsForNode(node).filter((id) => selection.value.has(id)).length
const allSelected = (node: AutomationCaseNode) =>
  caseIDsForNode(node).length > 0 &&
  selectedCount(node) === caseIDsForNode(node).length
const query = computed(() => search.value.trim().toLocaleLowerCase())
const matchesQuery = (node: AutomationCaseNode) =>
  !!query.value && node.name.toLocaleLowerCase().includes(query.value)
const filtering = computed(() => !!query.value || onlySelected.value)
type CaseRow = {
  node: AutomationCaseNode
  depth: number
  complete: boolean
  groupMatch: boolean
}
// On reopening a plan the server initially sends only selected cases.
const followed = computed(() => new Set([
  ...(props.followSelection?.folderIDs ?? []).map(id => "folder:" + id),
  ...(props.followSelection?.requestIDs ?? []).map(id => "request:" + id),
]))
const canSelectGroup = (row: CaseRow) =>
  !!props.remote && !row.complete && !onlySelected.value &&
  (!query.value || row.groupMatch) &&
  (filtering.value || !followed.value.has(row.node.key) || !allSelected(row.node))
const groupChecked = (row: CaseRow) =>
  !canSelectGroup(row) && allSelected(row.node)
function preventSelectionWhilePending(event: MouseEvent) {
  if (props.selectingGroup) event.preventDefault()
}
function selectIncompleteGroup(event: MouseEvent, row: CaseRow) {
  preventSelectionWhilePending(event)
  const { kind, key } = row.node
  if (event.defaultPrevented || !canSelectGroup(row) || kind === "case") return
  event.preventDefault()
  emit("select-group", { kind, id: key.slice(kind.length + 1) })
}
const isExpanded = (key: string) =>
  filtering.value ? !filterCollapsed.value.has(key) : expanded.value.has(key)
const folderID = (key: string) => key.slice("folder:".length)
const canLoadFolder = (key: string) =>
  props.remote && !props.complete && key.startsWith("folder:") &&
  !props.loadedFolders?.has(folderID(key))
function toggleExpanded(key: string) {
  if (canLoadFolder(key) && props.failedFolders?.has(folderID(key)) && isExpanded(key)) {
    emit("browse-folder", folderID(key))
    return
  }
  if (canLoadFolder(key) && !isExpanded(key))
    emit("browse-folder", folderID(key))
  if (filtering.value) {
    const next = new Set(filterCollapsed.value)
    if (!next.delete(key)) next.add(key)
    filterCollapsed.value = next
    return
  }
  const next = new Set(expanded.value)
  if (!next.delete(key)) next.add(key)
  expanded.value = next
}
function expandAll() {
  if (filtering.value) {
    filterCollapsed.value = new Set()
    return
  }
  const next = new Set<string>()
  const visit = (nodes: AutomationCaseNode[]) =>
    nodes.forEach((node) => {
      if (node.children.length) next.add(node.key)
      visit(node.children)
    })
  visit(tree.value)
  expanded.value = next
}
function collapseAll() {
  if (filtering.value) {
    filterCollapsed.value = new Set(
      rows.value
        .filter(({ node }) => node.children.length)
        .map(({ node }) => node.key)
    )
  } else expanded.value = new Set()
}
watch([search, onlySelected], () => {
  filterCollapsed.value = new Set()
})
watch(search, (value) => {
  if (props.remote && !props.complete) emit("search", value.trim())
})
watch(
  () => props.collections,
  () => {
    if ((!props.remote || props.complete) && !expanded.value.size)
      expanded.value = new Set(tree.value.map((node) => node.key))
  },
  { immediate: true }
)
const matches = (node: AutomationCaseNode, ancestorMatch = false): boolean => {
  if (onlySelected.value && !node.caseIDs.some((id) => selection.value.has(id)))
    return false
  return (
    !query.value ||
    ancestorMatch ||
    matchesQuery(node) ||
    node.children.some((child) => matches(child))
  )
}
const completeFolders = computed(() => {
  const complete = new Set<string>()
  const visit = (node: AutomationCaseNode): boolean => {
    const children = node.children.filter(({ kind }) => kind === "folder")
    const childrenLoaded = children.map(visit).every(Boolean)
    if (props.loadedFolders?.has(folderID(node.key)) && childrenLoaded) {
      complete.add(node.key)
      return true
    }
    return false
  }
  if (props.remote && !props.complete) tree.value.forEach(visit)
  return complete
})
const rows = computed(() => {
  const result: CaseRow[] = []
  const visit = (
    nodes: AutomationCaseNode[],
    depth: number,
    ancestorMatch = false,
    parentLoaded = false
  ) => {
    for (const node of nodes) {
      if (!matches(node, ancestorMatch)) continue
      const groupMatch = ancestorMatch || matchesQuery(node)
      result.push({
        node,
        depth,
        groupMatch,
        complete: node.kind === "case" || !props.remote || !!props.complete ||
          (node.kind === "folder"
            ? completeFolders.value.has(node.key)
            : parentLoaded || !!props.loadedRequests?.has(node.key.slice("request:".length))),
      })
      if (isExpanded(node.key))
        visit(
          node.children,
          depth + 1,
          groupMatch,
          props.loadedFolders?.has(folderID(node.key))
        )
    }
  }
  visit(tree.value, 0)
  return result
})
const selectableIDs = computed(() =>
  filtering.value
    ? (() => {
        const result: string[] = []
        const visit = (nodes: AutomationCaseNode[], ancestorMatch = false) => {
          for (const node of nodes) {
            if (!matches(node, ancestorMatch)) continue
            if (node.kind === "case" || node.raw) result.push(...node.caseIDs)
            visit(node.children, ancestorMatch || matchesQuery(node))
          }
        }
        visit(tree.value)
        return [...new Set(result)]
      })()
    : allIDs.value
)
const selectedVisibleCount = computed(
  () => selectableIDs.value.filter((id) => selection.value.has(id)).length
)
function toggleIDs(ids: string[]) {
  if (props.selectingGroup) return
  const next = new Set(selected.value)
  const remove = ids.length > 0 && ids.every((id) => next.has(id))
  ids.forEach((id) => (remove ? next.delete(id) : next.add(id)))
  emit("update:modelValue", [...next])
}
</script>
