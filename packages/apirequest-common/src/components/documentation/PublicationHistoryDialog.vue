<template>
  <HoppSmartModal
    placement="center"
    full-width-body
    styles="absolute inset-0 m-auto h-fit sm:!max-w-[72rem] sm:!w-[94vw]"
    aria-label="历史记录"
    @close="emit('close')"
  >
    <template #body>
      <header class="flex items-center gap-3 border-b border-divider px-5 py-4">
        <h2 class="text-base font-semibold text-secondaryDark">历史记录</h2>
        <span class="min-w-0 flex-1 truncate text-secondaryLight">{{
          tree.document?.name ?? title
        }}</span>
        <button class="text-accent" @click="emit('close')">
          {{ publicationId ? "关闭" : "返回最新版" }}
        </button>
      </header>
      <div v-if="error" class="p-5 text-red-500" role="alert">
        {{ error }}
        <button class="ml-2 text-accent" @click="load()">重试</button>
      </div>
      <div v-else-if="!rows.length" class="p-6" role="status">
        正在读取历史记录…
      </div>
      <div v-else class="history-layout">
        <nav
          aria-label="文档版本"
          class="overflow-auto border-r border-divider p-2"
        >
          <button
            v-for="(row, index) in rows"
            :key="row.revision"
            :aria-current="row.revision === selected"
            class="block w-full rounded p-3 text-left hover:bg-primaryLight"
            :class="row.revision === selected && 'bg-primaryLight text-accent'"
            @click="select(row.revision)"
          >
            <strong>V{{ row.revision }}</strong>
            <code v-if="row.hash" class="ml-2 text-xs">{{ row.hash.slice(0, 8) }}</code>
            <span v-if="!index" class="ml-2 text-xs text-accent">当前版</span>
            <span class="ml-2 text-xs">{{ labels[row.trigger] }}</span>
            <time
              v-if="row.createdOn"
              class="my-1 block text-xs text-secondaryLight"
              >{{ new Date(row.createdOn).toLocaleString() }}</time
            >
            <span class="text-xs">{{ revisionMessage(row.summary) }}</span>
          </button>
        </nav>
        <main class="min-w-0 overflow-auto px-5 pb-6">
          <div
            class="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-divider bg-primary py-4"
          >
            <strong class="text-secondaryDark">第 {{ selected }} 版</strong>
            <code v-if="active?.hash" class="select-all text-xs">{{ active.hash }}</code>
            <template v-if="active?.hash && documentUrl && historyShared">
              <button class="text-xs text-accent" @click="copy(documentUrl + '/' + active.hash)">复制 HTML 链接</button>
              <button class="text-xs text-accent" @click="copy(documentUrl + '.json/' + active.hash)">复制 JSON 链接</button>
            </template>
            <WorkbenchSelect
              class="w-44 max-w-full"
              label="对比版本"
              :model-value="String(before)"
              :options="comparisonOptions"
              @update:model-value="before = Number($event)"
            />
            <span v-if="before" class="text-xs text-secondaryLight"
              >V{{ before }} → V{{ selected }}</span
            >
          </div>
          <div
            v-if="publicationId && active?.deliveries?.length"
            class="space-y-1 border-b border-divider py-3 text-xs"
          >
            <p
              v-for="item in active.deliveries"
              :key="item.eventId"
              class="flex flex-wrap items-center gap-2"
            >
              <span>{{ names.get(item.channelID) ?? "已移除的渠道" }}</span>
              <span :class="item.status === 'failed' && 'text-red-500'"
                >{{ statuses[item.status] }} · {{ item.attempts }} 次</span
              >
              <span>{{ item.error }}</span>
              <button
                v-if="item.status === 'failed'"
                class="text-accent"
                :disabled="
                  busy || active.deliveries.some((d) => d.status === 'pending')
                "
                @click="retry(item.eventId)"
              >
                重发
              </button>
            </p>
          </div>
          <p v-if="pending" role="status" class="py-5">正在读取版本…</p>
          <dl
            v-if="tree.document && Object.keys(tree.document.fields).length"
            class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-b border-divider py-3"
          >
            <template v-for="(value, key) in tree.document.fields" :key="key">
              <dt class="text-secondaryLight">{{ key }}</dt>
              <dd class="min-w-0 whitespace-pre-wrap break-words">
                {{ value }}
              </dd>
            </template>
          </dl>
          <p
            v-if="
              !pending && before && !tree.entries.length && !tree.folders.size
            "
            class="py-5"
          >
            两个版本内容相同
          </p>
          <PublicationHistoryTree
            v-else-if="!pending"
            :key="selected + '-' + before"
            :node="tree"
            :selected="selected"
            :before="before"
          />
        </main>
      </div>
    </template>
  </HoppSmartModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue"
import {
  historyTree,
  revisionMessage,
  type PublicationHistory,
  type RevisionInfo,
  type RevisionContent,
} from "@apirequest/data"
import { useClipboard } from "@vueuse/core"
import WorkbenchSelect from "../workbench/Select.vue"
import PublicationHistoryTree from "./PublicationHistoryTree.vue"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import type { NotificationChannel } from "~/helpers/notification-channels"

const props = defineProps<{
  title: string
  documentUrl?: string
  publicationId?: string
  publicURL?: string
  initialRevision?: number
}>()
const emit = defineEmits<{ close: [] }>()
const { copy } = useClipboard()
const rows = shallowRef<RevisionInfo[]>([])
const historyShared = ref(false)
const selected = ref(0)
const before = ref(0)
const comparisonOptions = computed(() => [
  { value: "0", label: "查看全文" },
  ...rows.value
    .filter((row) => row.revision !== selected.value)
    .map((row) => ({
      value: String(row.revision),
      label: "与第 " + row.revision + " 版对比",
    })),
])
const active = computed(() =>
  rows.value.find((item) => item.revision === selected.value)
)
const names = shallowRef(new Map<string, string>())
const labels = {
  refresh: "更新快照",
  publish: "首次发布",
  settings: "修改发布",
}
const statuses = {
  pending: "待发送",
  sent: "已送达",
  failed: "发送失败",
  skipped: "已跳过",
}
const error = ref("")
const pending = ref(false)
const busy = ref(false)
const tree = shallowRef(historyTree([], [], false))
const base = "publications/" + encodeURIComponent(props.publicationId ?? "")
let timer: ReturnType<typeof setTimeout> | undefined
const lifetime = new AbortController()
let content: AbortController | undefined
async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  if (props.publicationId)
    return workbenchMcpAPI<T>(base + "/history" + path, undefined, signal)
  if (!props.publicURL) throw new Error("缺少文档地址")
  const response = await fetch(props.publicURL + "/history" + path, {
    signal,
    cache: "no-store",
    credentials: "omit",
  })
  if (!response.ok) throw new Error("无法访问历史版本")
  return response.json()
}
function select(revision: number) {
  selected.value = revision
  before.value = revision - 1
}
async function load(refresh = false) {
  clearTimeout(timer)
  error.value = ""
  try {
    const list = await read<PublicationHistory>("", lifetime.signal)
    if (lifetime.signal.aborted) return
    historyShared.value = !!list.options?.shareHistory
    rows.value = list.revisions
    if (!refresh) {
      if (selected.value) void loadContent()
      else
        select(
          rows.value.find((row) => row.revision === props.initialRevision)
            ?.revision ?? rows.value[0].revision
        )
    }
    if (
      props.publicationId &&
      rows.value.some((row) =>
        row.deliveries?.some((d) => d.status === "pending")
      )
    )
      timer = setTimeout(() => void load(true), 2500)
  } catch {
    error.value = "无法加载历史记录，请检查文档是否仍允许访问。"
  }
}
async function loadContent() {
  content?.abort()
  const request = new AbortController()
  content = request
  pending.value = true
  tree.value = historyTree([], [], false)
  try {
    const [old, current] = await Promise.all([
      before.value
        ? read<RevisionContent>("/" + before.value, request.signal)
        : [],
      read<RevisionContent>("/" + selected.value, request.signal),
    ])
    if (!request.signal.aborted) {
      tree.value = historyTree(old, current, before.value > 0)
      const summary = tree.value.summary
      if (summary && before.value === selected.value - 1 && before.value > 0)
        rows.value = rows.value.map((row) =>
          row.revision === selected.value ? { ...row, summary } : row
        )
    }
  } catch {
    if (!request.signal.aborted) error.value = "版本不可用或访问权限已关闭。"
  } finally {
    if (!request.signal.aborted) pending.value = false
  }
}
async function retry(eventId: string) {
  if (!props.publicationId || busy.value) return
  busy.value = true
  try {
    await workbenchMcpAPI(base + "/retry", {
      eventId,
      revision: selected.value,
    })
    await load(true)
  } catch {
    error.value = "通知重发失败，请稍后重试。"
  } finally {
    busy.value = false
  }
}
watch([selected, before], loadContent)
if (props.publicationId)
  void workbenchMcpAPI<NotificationChannel[]>(
    "automation/notification-channels",
    undefined,
    lifetime.signal
  )
    .then((list) => {
      names.value = new Map(list.map((item) => [item.id, item.name]))
    })
    .catch(() => {})
void load()
onBeforeUnmount(() => {
  lifetime.abort()
  content?.abort()
  clearTimeout(timer)
})
</script>

<style scoped>
.history-layout {
  display: grid;
  grid-template-columns: 16rem minmax(0, 1fr);
  height: min(68vh, 48rem);
}
@media (max-width: 680px) {
  .history-layout {
    grid-template-columns: 1fr;
    grid-template-rows: 9rem minmax(0, 1fr);
  }
}
</style>
