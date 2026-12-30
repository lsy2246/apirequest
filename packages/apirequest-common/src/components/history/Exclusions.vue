<template>
  <div class="flex min-w-0 flex-col gap-2">
    <label class="flex flex-col gap-2">
      <span :class="compact ? 'sr-only' : 'font-medium'">{{
        t(manual ? "retention.specify" : "history_results.excluded_requests")
      }}</span>
      <input
        v-model="search"
        type="search"
        class="min-w-0 rounded border border-divider bg-primary px-3 h-9"
        :placeholder="t('action.search')"
      />
    </label>
    <p v-if="loading" class="text-secondaryLight" role="status">
      {{ t("state.loading") }}
    </p>
    <div
      v-else-if="failed"
      class="flex items-center justify-between"
      role="alert"
    >
      {{ t("history_results.error") }}
      <button type="button" class="text-accent" @click="loadIndex">
        {{ t("action.retry") }}
      </button>
    </div>
    <template v-else>
      <div class="text-tiny text-secondaryLight" aria-live="polite">
        {{ t("workbench_publications.selected", { count: selectedCount }) }}
      </div>
      <ul
        ref="list"
        class="request-tree overflow-y-auto rounded border border-divider"
      >
        <li
          v-for="row in rows"
          :key="row.key"
          class="flex min-h-9 items-center gap-1 border-b border-dividerLight pr-2 last:border-0 hover:bg-primaryLight"
          :style="{
            paddingInlineStart: 4 + Math.min(row.depth, 7) * 14 + 'px',
          }"
        >
          <button
            v-if="row.children"
            type="button"
            class="flex h-8 w-6 shrink-0 items-center justify-center rounded text-secondaryLight hover:text-accent"
            :aria-label="row.name"
            :aria-expanded="row.open"
            @click="toggleFolder(row.key)"
          >
            <IconChevronRight
              class="h-4 w-4"
              :class="{ 'rotate-90': row.open }"
            />
          </button>
          <span v-else aria-hidden="true" class="w-6 shrink-0" />
          <label
            class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5"
          >
            <input
              type="checkbox"
              class="shrink-0 accent-accent"
              :aria-label="row.name"
              :checked="row.count === row.requests.length"
              :indeterminate="row.count > 0 && row.count < row.requests.length"
              @change="
                toggleExclusion(
                  row,
                  ($event.target as HTMLInputElement).checked
                )
              "
            />
            <IconFolder
              v-if="row.children"
              class="h-4 w-4 shrink-0 text-secondaryLight"
            />
            <span
              v-else-if="row.method"
              class="font-mono text-tiny text-secondaryLight"
              >{{ row.method }}</span
            >
            <span
              class="min-w-0 break-words"
              :class="{ 'font-medium': row.children }"
              :title="row.title"
            >
              {{ row.name }}
            </span>
            <span
              v-if="row.children && row.followed"
              class="shrink-0 text-accent"
              :title="t('retention.follow')"
            >
              <IconRefresh
                class="h-3.5 w-3.5"
                :aria-label="t('retention.follow')"
              />
            </span>
            <span
              v-if="row.children"
              class="ml-auto shrink-0 text-tiny tabular-nums text-secondaryLight"
            >
              {{ row.count }} / {{ row.requests.length }}
            </span>
          </label>
        </li>
        <li v-if="!rows.length" class="p-3 text-secondaryLight">
          {{ t("state.nothing_found") }}
        </li>
      </ul>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue"
import IconRefresh from "~icons/lucide/refresh-cw"
import type { HistoryExclusions, HoppCollection } from "@apirequest/data"
import IconChevronRight from "~icons/lucide/chevron-right"
import IconFolder from "~icons/lucide/folder"
import { useI18n } from "~/composables/i18n"
import { useWorkbenchCollections } from "~/composables/workbenchCollections"
import { isRootRequestCollection } from "~/newstore/collections"
import {
  buildRemoteCollectionTree,
  usesRemoteCollectionIndex,
  type RemoteCollectionIndex,
} from "~/helpers/remote-collections"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"

defineProps<{ compact?: boolean; manual?: boolean }>()
const follow = defineModel<HistoryExclusions>("follow")
const t = useI18n()
const excluded = defineModel<string[]>({ default: () => [] })
const { collections } = useWorkbenchCollections()
const remote = shallowRef<HoppCollection[]>()
const loading = ref(false)
const failed = ref(false)
const controller = new AbortController()

// 接口管理只加载展开过的目录。排除项需要完整索引，单独读取摘要，避免改动接口页的加载状态。
async function loadIndex() {
  loading.value = true
  failed.value = false
  try {
    const index = await workbenchMcpAPI<RemoteCollectionIndex>(
      "collections/index",
      undefined,
      controller.signal
    )
    if (index.lazyRequests) throw new Error("接口索引不完整")
    remote.value = buildRemoteCollectionTree(index)
  } catch {
    if (!controller.signal.aborted) failed.value = true
  } finally {
    loading.value = false
  }
}
if (usesRemoteCollectionIndex()) void loadIndex()
onBeforeUnmount(() => controller.abort())

type Item = {
  key: string
  name: string
  title: string
  folderId?: string
  inherited?: boolean
  followed?: boolean
  method?: string
  children?: Item[]
  requests: string[][]
}
const search = ref("")
const query = computed(() => search.value.trim().toLowerCase())
const list = ref<HTMLElement>()
const expanded = ref(new Set<string>())
const collapsedMatches = ref(new Set<string>())
watch(query, () => {
  collapsedMatches.value.clear()
  if (list.value) list.value.scrollTop = 0
})

function toggleFolder(key: string) {
  const toggled = query.value ? collapsedMatches.value : expanded.value
  if (toggled.has(key)) toggled.delete(key)
  else toggled.add(key)
}

const tree = computed(() => {
  const seen = new Set<string>()
  const folders = new Set(follow.value?.folders)
  const blocked = new Set(follow.value?.blocked)
  function visit(
    folder: HoppCollection,
    parent: string,
    inherited = false
  ): Item[] {
    const folderId = folder.id || folder._ref_id
    const followed =
      !!folderId &&
      (folders.has(folderId) || (inherited && !blocked.has(folderId)))
    const root = isRootRequestCollection(folder)
    const title = root ? parent : parent + folder.name + " / "
    const children = folder.folders.flatMap((child) =>
      visit(child, title, followed)
    )
    for (const request of folder.requests) {
      const id = request.id || request._ref_id
      if (!id || seen.has(id)) continue
      seen.add(id)
      // 旧历史可能只保存其中一个标识，勾选时两个标识始终作为同一个接口处理。
      const ids = [
        ...new Set([id, request._ref_id].filter((v): v is string => !!v)),
      ]
      children.push({
        key: "request:" + id,
        followed,
        name: request.name,
        title: title + request.name,
        method: "method" in request ? request.method : "GQL",
        requests: [ids],
      })
    }
    if (root || !children.length) return children
    return [
      {
        folderId,
        inherited,
        followed,
        key: "folder:" + (folder.id || folder._ref_id || title),
        name: folder.name,
        title: parent + folder.name,
        children,
        requests: children.flatMap((child) => child.requests),
      },
    ]
  }
  return (remote.value ?? collections.value).flatMap((folder) =>
    visit(folder, "")
  )
})
const inheritedIDs = computed(() => {
  const ids = new Set<string>()
  function collect(item: Item) {
    if (item.children) item.children.forEach(collect)
    else if (item.followed) item.requests[0].forEach((id) => ids.add(id))
  }
  tree.value.forEach(collect)
  return ids
})
const selected = computed(() => {
  const scope = follow.value
  if (!scope) return new Set(excluded.value)
  const ids = new Set(scope.ids)
  const except = new Set(scope.except)
  for (const item of tree.value)
    for (const aliases of item.requests) {
      if (
        inheritedIDs.value.has(aliases[0]) &&
        !aliases.some((id) => except.has(id))
      )
        ids.add(aliases[0])
    }
  return ids
})
const checked = (ids: string[]) => ids.some((id) => selected.value.has(id))
const selectedCount = computed(() =>
  tree.value.reduce((n, item) => n + item.requests.filter(checked).length, 0)
)

// 搜索只对命中的接口做批量选择，清空搜索后恢复原来的展开位置。
const matches = computed(() => {
  if (!query.value) return tree.value
  function filter(item: Item): Item[] {
    if (!item.children)
      return item.title.toLowerCase().includes(query.value) ? [item] : []
    const children = item.children.flatMap(filter)
    return children.length
      ? [
          {
            ...item,
            children,
            requests: children.flatMap((child) => child.requests),
          },
        ]
      : []
  }
  return tree.value.flatMap(filter)
})
const rows = computed(() => {
  const result: (Item & { depth: number; open: boolean; count: number })[] = []
  function visit(item: Item, depth: number) {
    const open = query.value
      ? !collapsedMatches.value.has(item.key)
      : expanded.value.has(item.key)
    result.push({
      ...item,
      depth,
      open,
      count: item.requests.filter(checked).length,
    })
    if (open) item.children?.forEach((child) => visit(child, depth + 1))
  }
  matches.value.forEach((item) => visit(item, 0))
  return result
})

function toggleExclusion(item: Item, checked: boolean) {
  const scope = follow.value
  const ids = new Set(scope?.ids ?? excluded.value)
  const folders = new Set(scope?.folders)
  const blocked = new Set(scope?.blocked)
  const except = new Set(scope?.except)
  // 仅排除树的完整目录可订阅未来接口。搜索和手动清理均限定到当前可见的匹配集合。
  const folderId = scope && !query.value && item.children && item.folderId
  if (folderId) {
    function reset(node: Item) {
      if (node.folderId) {
        folders.delete(node.folderId)
        blocked.delete(node.folderId)
      }
      node.children?.forEach(reset)
    }
    reset(item)
    if (checked && !item.inherited) folders.add(folderId)
    if (!checked && item.inherited) blocked.add(folderId)
  }
  for (const aliases of item.requests) {
    const inherited = inheritedIDs.value.has(aliases[0])
    for (const id of aliases) {
      ids.delete(id)
      except.delete(id)
      if (folderId) continue
      if (checked && !inherited) ids.add(id)
      if (!checked && inherited) except.add(id)
    }
  }
  if (scope)
    follow.value = {
      ids: [...ids],
      folders: [...folders],
      except: [...except],
      blocked: [...blocked],
    }
  else excluded.value = [...ids]
}
</script>

<style scoped>
.request-tree {
  max-height: min(22rem, 44vh);
  overscroll-behavior: contain;
}
</style>
