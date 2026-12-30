<template>
  <template v-for="item in node.entries" :key="item.key">
    <div
      v-if="item.inline"
      class="break-words border-b border-divider py-3 font-medium text-secondaryDark"
    >
      <span v-if="item.from" class="mr-2 text-xs text-blue-500">移动</span>
      <span
        v-if="before && item.method"
        class="mr-1 font-mono text-xs text-secondaryLight"
        >{{ item.method }}</span
      >
      {{ item.name }}
      <span
        v-if="item.from"
        class="block pt-1 text-xs font-normal text-secondaryLight"
        >原位置：{{ item.from }}</span
      >
      <span
        v-if="item.pathChange"
        class="ml-2 text-xs font-normal text-secondaryLight"
        >{{ item.pathChange }}</span
      >
    </div>
    <details
      v-else
      class="border-b border-divider"
      @toggle="toggle(item.key, $event)"
    >
      <summary
        class="cursor-pointer break-words py-3 font-medium text-secondaryDark hover:text-accent"
      >
        <span
          v-if="before"
          class="mr-2 text-xs"
          :class="
            !item.before
              ? 'text-green-600'
              : !item.after
                ? 'text-red-500'
                : item.from
                  ? 'text-blue-500'
                  : 'text-accent'
          "
          >{{ item.label }}</span
        >
        <span
          v-if="before && item.method"
          class="mr-1 font-mono text-xs text-secondaryLight"
          >{{ item.method }}</span
        >
        {{ item.name }}
        <span
          v-if="item.edits?.length"
          class="ml-2 text-xs font-normal text-secondaryLight"
          >{{ item.edits.join("、") }}</span
        >
        <span
          v-if="item.from"
          class="block pl-5 pt-1 text-xs font-normal text-secondaryLight"
          >原位置：{{ item.from }}</span
        >
      </summary>
      <div v-if="expanded.has(item.key)" class="pb-3">
        <div
          v-if="before"
          class="grid grid-cols-2 gap-3 pb-2 text-xs text-secondaryLight"
        >
          <p class="break-words">
            V{{ before }} · {{ item.before?.name ?? "—" }}
          </p>
          <p class="break-words">
            V{{ selected }} · {{ item.after?.name ?? "—" }}
          </p>
        </div>
        <dl class="space-y-2">
          <div
            v-for="row in historyFieldRows(item, before > 0)"
            :key="row.name"
            class="grid gap-x-3 gap-y-1"
            :class="before > 0 && 'grid-cols-2'"
          >
            <dt class="col-span-full text-xs text-secondaryLight">
              {{ row.name }}
            </dt>
            <dd
              v-for="(value, i) in row.values"
              :key="i"
              class="min-w-0 rounded bg-primaryLight px-3 py-2"
              :class="
                row.changed && value !== undefined && (i ? 'added' : 'removed')
              "
            >
              <span v-if="value === undefined" class="text-secondaryLight"
                >—</span
              >
              <pre v-else class="whitespace-pre-wrap text-secondaryDark">{{
                value
              }}</pre>
            </dd>
          </div>
        </dl>
        <p
          v-if="!before && item.after && !Object.keys(item.after.fields).length"
          class="text-secondaryLight"
        >
          暂无详细信息
        </p>
      </div>
    </details>
  </template>
  <component
    :is="hasDetails(folder) ? 'details' : 'div'"
    v-for="[key, folder] in node.folders"
    :key="'branch:' + key"
    class="border-b border-divider"
    @toggle="toggle('branch:' + key, $event)"
  >
    <component
      :is="hasDetails(folder) ? 'summary' : 'div'"
      class="break-words py-3 font-medium text-secondaryDark"
      :class="hasDetails(folder) && 'cursor-pointer hover:text-accent'"
    >
      <IconFolder
        class="mr-1 inline-block h-4 w-4 align-text-bottom text-secondaryLight"
      />
      <span
        v-if="folder.status"
        class="mr-1 text-xs"
        :class="
          folder.status === '新增'
            ? 'text-green-600'
            : folder.status === '移除'
              ? 'text-red-500'
              : folder.from
                ? 'text-blue-500'
                : 'text-accent'
        "
        >{{ folder.status }}</span
      >
      {{ folder.name }}
      <span
        v-if="folder.count"
        class="ml-2 text-xs font-normal text-secondaryLight"
        >{{ branchSummary(folder) }}</span
      >
      <span
        v-if="folder.from"
        class="block pl-5 pt-1 text-xs font-normal text-secondaryLight"
        >原位置：{{ folder.from }}</span
      >
    </component>
    <div
      v-if="expanded.has('branch:' + key)"
      :class="(depth ?? 0) < 5 && 'ml-1 border-l border-divider pl-3'"
    >
      <PublicationHistoryTree
        :node="folder"
        :selected="selected"
        :before="before"
        :depth="(depth ?? 0) + 1"
      />
    </div>
  </component>
</template>

<script setup lang="ts">
import { reactive } from "vue"
import { historyFieldRows } from "~/helpers/publication-history-fields"
import IconFolder from "~icons/lucide/folder"
import { branchSummary, type HistoryBranch } from "@apirequest/data"

defineProps<{
  node: HistoryBranch
  selected: number
  before: number
  depth?: number
}>()

function hasDetails(folder: HistoryBranch) {
  return folder.entries.length > 0 || folder.folders.size > 0
}

const expanded = reactive(new Set<string>())
function toggle(key: string, event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) expanded.add(key)
  else expanded.delete(key)
}
</script>

<style scoped>
pre {
  overflow-wrap: anywhere;
}
.added {
  background: #22c55e18;
  border-left: 2px solid #16a34a;
}
.removed {
  background: #ef444416;
  border-left: 2px solid #dc2626;
}
</style>
