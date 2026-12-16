<template>
  <div
    class="sticky top-0 flex items-center border-b border-dividerLight bg-primary px-4 py-2"
    :class="editing ? 'z-50' : 'z-20'"
  >
    <WorkbenchSelect
      class="w-32 shrink-0"
      :class="{ 'hidden sm:block': editing }"
      :model-value="currentProtocolLabel"
      :options="protocolOptions"
      :label="t('request.switch_protocol')"
      @update:model-value="switchProtocol"
    />

    <div
      v-if="editing"
      ref="editor"
      class="relative ml-3 flex min-w-0 flex-1 items-center gap-2"
      @keydown.esc.stop.prevent="cancelEdit"
    >
      <input
        ref="address"
        v-model="query"
        :aria-label="t('workbench.request_path')"
        :placeholder="t('workbench.request_path')"
        :aria-invalid="!!error"
        :readonly="loading"
        autocomplete="off"
        spellcheck="false"
        class="h-9 min-w-0 flex-1 rounded-md border bg-primary px-3 text-secondaryDark outline-none"
        :class="error ? 'border-red-500' : 'border-accent'"
        @input="resetSelection"
        @keydown.down.prevent="highlight(1)"
        @keydown.up.prevent="highlight(-1)"
        @keydown.enter="onEnter"
      />
      <button
        type="button"
        class="shrink-0 rounded-md bg-accent p-2 text-accentContrast"
        :disabled="loading"
        :aria-label="t('workbench.go_to_path')"
        :title="t('workbench.go_to_path')"
        @click="navigate()"
      >
        <IconArrowRight class="svg-icons" />
      </button>
      <button
        type="button"
        class="shrink-0 p-1 text-secondary hover:text-accent"
        :aria-label="t('action.cancel')"
        @click="cancelEdit"
      >
        <IconX class="svg-icons" />
      </button>
      <div
        v-if="!loading && (showSuggestions || error)"
        ref="choices"
        class="absolute inset-x-0 top-full z-30 mt-1 max-h-60 overflow-auto rounded-lg border border-divider bg-primary p-1 shadow-lg"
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
            index === highlighted || entry.key === selected?.key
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
          <IconFolder v-else class="svg-icons shrink-0 text-secondaryLight" />
          <span class="min-w-0 flex-1 break-words">{{
            entry.label.slice(entry.label.lastIndexOf("/") + 1)
          }}</span>
          <IconCheck
            v-if="entry.label === currentPath"
            class="svg-icons shrink-0 text-accent"
          />
        </button>
        <p v-if="!suggestions.length && !error" class="p-3 text-secondaryLight">
          {{ t("state.nothing_found") }}
        </p>
      </div>
    </div>
    <button
      v-else-if="!isWebSocket"
      type="button"
      class="ml-3 flex min-w-0 flex-1 items-center rounded px-2 py-1 text-tiny text-secondaryLight hover:bg-primaryLight hover:text-accent"
      :aria-label="t('workbench.go_to_path') + ' · ' + currentPath"
      :title="currentPath || t('workbench.request_path')"
      @click="editPath"
    >
      <template v-for="(segment, i) in displayFolderPath" :key="i">
        <span class="max-w-[10rem] truncate">{{ segment }}</span>
        <IconChevronRight class="mx-0.5 h-3 w-3 shrink-0 opacity-50" />
      </template>
      <span class="min-w-0 truncate font-medium text-secondaryDark">{{
        requestName || t("ui_detail.untitled")
      }}</span>
    </button>
    <div v-else class="ml-4 flex min-w-0 flex-1 items-center">
      <HoppSmartInput
        v-model="socketName"
        :autofocus="false"
        styles=""
        input-styles="border border-transparent bg-transparent text-tiny text-secondaryDark focus:border-divider focus:bg-primaryLight rounded px-2 py-0.5 outline-none transition-colors"
        :placeholder="t('ui_detail.untitled')"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { serviceLimits } from "~/helpers/service-limits"
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from "vue"
import { onClickOutside } from "@vueuse/core"
import IconCheck from "~icons/lucide/check"
import IconX from "~icons/lucide/x"
import IconFolder from "~icons/lucide/folder"
import IconArrowRight from "~icons/lucide/arrow-right"
import {
  ensureRemoteFolder,
  ensureRemoteRequest,
  isRemoteFolderLoaded,
  remoteFolderHasMore,
  rememberRemoteRequestFolder,
  searchRemoteRequests,
  usesLazyRemoteCollections,
  type RemoteCollectionIndex,
} from "~/helpers/remote-collections"
import {
  exactFolder,
  listAddresses,
  listFolderPaths,
  matchingAddresses,
  normalizeFolderPath,
  type AddressEntry,
} from "~/helpers/collection/paths"
import { openCollectionTab } from "~/helpers/collection/open-tab"
import { useService } from "dioc/vue"
import { useI18n } from "@composables/i18n"
import { useReadonlyStream } from "@composables/stream"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { GQLTabConnectionService } from "~/services/gql-tab-connection.service"
import { ScrollService } from "~/services/scroll.service"
import {
  switchActiveTabToGQL,
  switchActiveTabToREST,
  switchActiveTabToWebSocket,
} from "~/helpers/tab/protocol-switch"
import { defineActionHandler, invokeAction } from "~/helpers/actions"
import {
  isRootRequestCollection,
  restCollections$,
} from "~/newstore/collections"
import IconChevronRight from "~icons/lucide/chevron-right"
import IconGlobe from "~icons/lucide/globe"
import IconGraphql from "~icons/hopp/graphql"
import IconWebsocket from "~icons/hopp/websocket"
import { isLocalWorkbench } from "~/platform"

const t = useI18n()

const tabs = useService(WorkspaceTabsService)
const gqlTabConn = useService(GQLTabConnectionService)
const scrollService = useService(ScrollService)

const collections = useReadonlyStream(restCollections$, [])

const currentDoc = computed(() => tabs.currentActiveTab.value?.document)

const isGQL = computed(() => currentDoc.value?.type === "gql-request")

const isWebSocket = computed(() => currentDoc.value?.type === "websocket")

const currentProtocolLabel = computed(() =>
  isWebSocket.value ? "WebSocket" : isGQL.value ? "GraphQL" : "REST"
)

type Protocol = "REST" | "GraphQL" | "WebSocket"
const protocolOptions = computed(() => [
  { value: "REST" as const, label: "REST", icon: IconGlobe },
  { value: "GraphQL" as const, label: "GraphQL", icon: IconGraphql },
  ...(isLocalWorkbench()
    ? [{ value: "WebSocket" as const, label: "WebSocket", icon: IconWebsocket }]
    : []),
])
const switchProtocol = (protocol: Protocol) => {
  if (protocol === "REST") switchToREST()
  else if (protocol === "GraphQL") switchToGQL()
  else switchToWebSocket()
}

const socketName = computed({
  get: () => {
    const doc = currentDoc.value
    return doc?.type === "websocket" && doc.name !== "Untitled" ? doc.name : ""
  },
  set: (name: string) => {
    const doc = currentDoc.value
    if (doc?.type === "websocket") doc.name = name
  },
})

const requestName = computed(() => {
  const doc = currentDoc.value
  if (doc?.type === "request" || doc?.type === "gql-request")
    return !doc.saveContext && doc.request.name === "Untitled"
      ? ""
      : doc.request.name
  return ""
})
const sourcePath = computed(() => {
  const doc = currentDoc.value
  if (doc?.type === "request" || doc?.type === "gql-request")
    return doc.saveContext?.folderPath
})
const entries = computed(() =>
  listFolderPaths(collections.value).map((entry) =>
    isRootRequestCollection(entry.folder)
      ? { ...entry, label: t("workbench.root_directory") }
      : entry
  )
)
const folderPath = computed(
  () => entries.value.find((entry) => entry.path === sourcePath.value)?.label
)
const currentPath = computed(() =>
  folderPath.value ? folderPath.value + "/" + requestName.value : ""
)
const displayFolderPath = computed(() => {
  const parts = folderPath.value?.split("/") ?? []
  return parts.length > 3 ? [parts[0], "…", parts.at(-1)] : parts
})
const editing = ref(false)
const loading = ref(false)
const error = ref("")
const editor = ref<HTMLElement>()
const address = ref<HTMLInputElement>()
const choices = ref<HTMLElement>()
const query = ref("")
const selected = shallowRef<AddressEntry>()
const manualSuggestions = ref(false)
const showSuggestions = computed(
  () =>
    editing.value &&
    (manualSuggestions.value || query.value !== currentPath.value)
)
const highlighted = ref(-1)
const addresses = computed(() => listAddresses(entries.value))
const remoteMatches = shallowRef<RemoteCollectionIndex["requests"]>([])
const browsing = computed(() => /[\\/]$/.test(query.value.trim()))

// Only the last segment filters names. Everything before it identifies the directory.
const scope = computed(() => {
  const path = normalizeFolderPath(query.value)
  if (browsing.value) return { parent: path, term: "" }
  const slash = path.lastIndexOf("/")
  return {
    parent: path.substring(0, slash),
    term: query.value === currentPath.value ? "" : path.slice(slash + 1),
  }
})

watch([showSuggestions, scope], ([active, { parent, term }], _, onCleanup) => {
  remoteMatches.value = []
  if (!active || !parent || !usesLazyRemoteCollections()) return
  const id = (selected.value?.directory ?? exactFolder(entries.value, parent))
    ?.folder.id
  if (!id || isRemoteFolderLoaded(id)) return
  let cancelled = false
  const timer = setTimeout(async () => {
    try {
      if (!term) {
        if (!remoteFolderHasMore(id)) await ensureRemoteFolder(id)
      } else {
        if (term.length > serviceLimits.value.searchQueryChars) return
        const rows = await searchRemoteRequests(term)
        if (!cancelled)
          remoteMatches.value = rows.filter((row) => row.collectionID === id)
      }
    } catch {
      // Exact navigation below still resolves against the target folder.
      if (!cancelled && !error.value && !loading.value)
        error.value = t("workbench.path_load_failed")
    }
  }, 180)
  onCleanup(() => {
    cancelled = true
    clearTimeout(timer)
  })
})

const suggestions = computed(() => {
  const text = normalizeFolderPath(query.value)
  const { parent, term } = scope.value
  const matches = addresses.value.filter((entry) => {
    const label = normalizeFolderPath(entry.label)
    const slash = label.lastIndexOf("/")
    return (
      label.substring(0, slash) === parent &&
      label.slice(slash + 1).includes(term)
    )
  })
  if (remoteMatches.value.length) {
    const keys = new Set(matches.map((entry) => entry.key))
    const folders = new Map(
      entries.value.map((entry) => [entry.folder.id, entry])
    )
    for (const row of remoteMatches.value) {
      const directory = folders.get(row.collectionID)
      const key = "request:" + row.id
      if (!directory || keys.has(key)) continue
      const label = directory.label + "/" + row.title
      if (normalizeFolderPath(row.title).includes(term))
        matches.push({
          directory,
          key,
          label,
          method: row.gql ? "GQL" : row.method || "GET",
        })
    }
  }
  return matches
    .sort(
      (a, b) =>
        Number(normalizeFolderPath(b.label) === text) -
        Number(normalizeFolderPath(a.label) === text)
    )
    .slice(0, serviceLimits.value.pathSuggestions)
})

let navigation = 0
function resetSelection() {
  manualSuggestions.value = false
  if (choices.value) choices.value.scrollTop = 0
  selected.value = undefined
  highlighted.value = -1
  error.value = ""
}
async function editPath() {
  query.value = currentPath.value
  resetSelection()
  editing.value = true
  await nextTick()
  address.value?.select()
}
function cancelEdit() {
  navigation++
  loading.value = false
  editing.value = false
}
onClickOutside(editor, cancelEdit)
onBeforeUnmount(cancelEdit)
watch(() => tabs.currentActiveTab.value?.id, cancelEdit)

async function choose(entry: AddressEntry) {
  if (entry.method) return navigate(entry)
  resetSelection()
  selected.value = entry
  query.value = entry.label + "/"
  await nextTick()
  address.value?.focus()
}
async function highlight(direction: number) {
  manualSuggestions.value = true
  const count = suggestions.value.length
  if (!count) return
  highlighted.value =
    highlighted.value < 0
      ? direction > 0
        ? 0
        : count - 1
      : (highlighted.value + count + direction) % count
  await nextTick()
  choices.value
    ?.querySelectorAll("button")
    [highlighted.value]?.scrollIntoView?.({
      block: "nearest",
    })
}
function onEnter(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  void navigate()
}

async function navigate(
  choice = suggestions.value[highlighted.value] ?? selected.value
) {
  if (loading.value) return
  const run = ++navigation
  const text = choice?.label ?? query.value
  loading.value = true
  error.value = ""
  try {
    // Resolve against the live tree, never a partial search response or a stale index.
    if (
      usesLazyRemoteCollections() &&
      (choice ? choice.method : !browsing.value)
    ) {
      const parentPath = normalizeFolderPath(text)
        .split("/")
        .slice(0, -1)
        .join("/")
      const parents = choice
        ? [choice.directory]
        : entries.value.filter(
            (entry) => normalizeFolderPath(entry.label) === parentPath
          )
      for (const { folder } of parents) {
        if (folder.id && !isRemoteFolderLoaded(folder.id))
          await ensureRemoteFolder(folder.id, true)
        if (run !== navigation) return
      }
    }
    const matches = matchingAddresses(addresses.value, text).filter(
      (entry) => !choice || entry.key === choice.key
    )
    if (matches.length !== 1) {
      error.value = t(
        matches.length ? "workbench.path_ambiguous" : "workbench.path_not_found"
      )
      return
    }
    const target = matches[0]
    if (target.requestIndex === undefined) {
      invokeAction("collection.reveal-folder", { path: target.directory.path })
    } else {
      // 建议列表与输入可能在同一轮更新，取消导航后不再发起详情请求。
      await nextTick()
      if (run !== navigation) return
      const request = await ensureRemoteRequest(
        target.directory.folder.requests[target.requestIndex]
      )
      if (run !== navigation) return
      const live = addresses.value.find(
        (entry) => entry.key === target.key && entry.label === target.label
      )
      if (
        live?.requestIndex === undefined ||
        request.name !== live.directory.folder.requests[live.requestIndex].name
      ) {
        error.value = t("workbench.path_not_found")
        return
      }
      openCollectionTab(tabs, {
        request,
        folderPath: live.directory.path,
        requestIndex: String(live.requestIndex),
      })
      if (request.id) rememberRemoteRequestFolder(request.id)
    }
    editing.value = false
  } catch {
    if (run === navigation) error.value = t("workbench.path_load_failed")
  } finally {
    if (run === navigation) {
      loading.value = false
      await nextTick()
      if (error.value) address.value?.focus()
    }
  }
}

// The switch flow (draft snapshots, teardown ordering) is shared with the AI
// chat's `switch_protocol` tool — see `~/helpers/tab/protocol-switch`.
const switchToGQL = () => {
  switchActiveTabToGQL({ tabs, gqlTabConn, scrollService })
}

const switchToREST = () => {
  switchActiveTabToREST({ tabs, gqlTabConn, scrollService })
}

const switchToWebSocket = () => {
  if (isLocalWorkbench())
    switchActiveTabToWebSocket({ tabs, gqlTabConn, scrollService })
}

// Keyboard shortcut (Alt/⌥ T) and Spotlight route through this action —
// without a payload it toggles, with one it targets that protocol.
defineActionHandler("tab.switch-protocol", (payload) => {
  const target = payload?.protocol
  if (target === "rest") switchToREST()
  else if (target === "graphql") switchToGQL()
  else if (target === "websocket") switchToWebSocket()
  else if (isGQL.value || isWebSocket.value) switchToREST()
  else switchToGQL()
})
</script>
