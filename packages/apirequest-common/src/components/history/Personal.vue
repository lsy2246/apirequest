<template>
  <div>
    <div
      class="sticky top-0 z-10 flex flex-shrink-0 flex-col overflow-x-auto border-b border-dividerLight bg-primary"
    >
      <div class="flex">
        <input
          v-model="filterText"
          type="search"
          autocomplete="off"
          class="flex w-full bg-transparent px-4 py-2 h-8"
          :placeholder="`${t('action.search')}`"
        />
        <div class="flex">
          <tippy interactive trigger="click" theme="popover">
            <HoppButtonSecondary
              v-tippy="{ theme: 'tooltip' }"
              :title="t('action.filter')"
              :icon="IconFilter"
            />
            <template #content="{ hide }">
              <div ref="tippyActions" class="flex flex-col focus:outline-none">
                <div class="pb-2 pl-4 text-tiny text-secondaryLight">
                  {{ t("action.filter") }}
                </div>
                <HoppSmartRadioGroup
                  v-model="filterSelection"
                  :radios="filters"
                  @update:model-value="hide()"
                />
                <hr />
                <div class="pb-2 pl-4 text-tiny text-secondaryLight">
                  {{ t("action.group_by") }}
                </div>
                <HoppSmartRadioGroup
                  v-model="groupSelection"
                  :radios="groups"
                  @update:model-value="hide()"
                />
              </div>
            </template>
          </tippy>
          <HoppButtonSecondary
            v-tippy="{ theme: 'tooltip' }"
            data-testid="clear_history"
            :disabled="
              history.length === 0 ||
              !isHistoryStoreEnabled ||
              isFetchingHistoryStoreStatus || clearing
            "
            :icon="IconTrash2"
            :title="t('action.clear_all')"
            @click="confirmRemove = true"
          />
        </div>
      </div>
    </div>
    <WorkbenchState
      v-if="(isFetchingHistoryStoreStatus || loadingPage) && history.length === 0"
      kind="loading"
      :title="t('state.loading')"
    />
    <WorkbenchState
      v-else-if="hasErrorFetchingHistoryStoreStatus || pageError"
      kind="error"
      :title="t('history.load_failed')"
      :description="t('history.load_failed_description')"
    >
      <HoppButtonSecondary
        :label="t('action.retry')"
        outline
        @click="retryHistory"
      />
    </WorkbenchState>
    <p
      v-else-if="!isFetchingHistoryStoreStatus && !isHistoryStoreEnabled"
      role="status"
      class="p-4 text-secondaryLight"
    >
      {{ t("history.disabled") }}
    </p>
    <div
      v-if="history.length > 0"
      class="flex flex-col"
    >
      <details
        v-for="(
          filteredHistoryGroup, filteredHistoryGroupIndex
        ) in filteredHistoryGroups"
        :key="`filteredHistoryGroup-${filteredHistoryGroupIndex}`"
        class="flex flex-col"
        open
      >
        <summary
          class="group flex min-w-0 flex-1 cursor-pointer items-center justify-between text-tiny text-secondaryLight transition focus:outline-none"
        >
          <span
            class="inline-flex items-center justify-center truncate px-4 py-2 transition group-hover:text-secondary"
          >
            <icon-lucide-chevron-right
              class="indicator mr-2 flex flex-shrink-0"
            />
            <span
              :class="[
                { 'capitalize-first': groupSelection === 'TIME' },
                'truncate',
              ]"
            >
              {{ filteredHistoryGroupIndex }}
            </span>
          </span>
          <HoppButtonSecondary
            v-tippy="{ theme: 'tooltip' }"
            :icon="IconTrash"
            color="red"
            :title="t('action.remove')"
            class="hidden group-hover:inline-flex group-focus-within:inline-flex"
            @click="deleteBatchHistoryEntry(filteredHistoryGroup)"
          />
        </summary>
        <div
          v-for="(entry, index) in filteredHistoryGroup"
          :key="entry.entry.id ?? `entry-${index}`"
          class="flex min-w-0 items-start"
          :inert="clearing || busyEntries.has(entry.entry.id ?? '')"
          :aria-busy="busyEntries.has(entry.entry.id ?? '')"
        >
          <HistoryRestCard
            v-if="isRESTEntry(entry.entry)"
            :entry="entry.entry"
            :show-more="showMore"
            class="min-w-0 flex-1"
            @toggle-star="toggleStar(entry.entry)"
            @delete-entry="deleteHistory(entry.entry)"
            @use-entry="selectEntry(entry.entry)"
            @add-to-collection="addToCollection(entry.entry)"
          />
          <HistoryGraphqlMergedCard
            v-else
            :entry="entry.entry"
            :show-more="showMore"
            class="min-w-0 flex-1"
            @toggle-star="toggleStar(entry.entry)"
            @delete-entry="deleteHistory(entry.entry)"
            @use-entry="selectEntry(entry.entry)"
          />
          <HoppButtonSecondary
            v-if="showResultActions && entry.entry.id"
            data-testid="history-open-request"
            :label="t('history_results.open_request')"
            class="shrink-0"
            @click="openHistory(toRaw(entry.entry))"
          />
        </div>
      </details>
    </div>
    <WorkbenchState
      v-if="
        isHistoryStoreEnabled &&
        !isFetchingHistoryStoreStatus &&
        !loadingPage &&
        !pageError &&
        !hasErrorFetchingHistoryStoreStatus &&
        history.length === 0 &&
        !hasFilters
      "
      :title="t('empty.history')"
    />
    <WorkbenchState
      v-else-if="
        !isFetchingHistoryStoreStatus &&
        !loadingPage &&
        !pageError &&
        !hasErrorFetchingHistoryStoreStatus &&
        isHistoryStoreEnabled &&
        (history.length > 0 || hasFilters) &&
        filteredHistory.length === 0
      "
      :title="`${t('state.nothing_found')} ‟${filterText || filterSelection}”`"
      :icon="IconSearch"
    >
      <template #default>
        <HoppButtonSecondary
          :label="t('action.clear')"
          outline
          @click="
            () => {
              filterText = ''
              filterSelection = 'ALL'
            }
          "
        />
      </template>
    </WorkbenchState>
    <div
      v-if="paginatedHistory && (hasNextPage || currentPage > 0)"
      class="flex items-center justify-center gap-3 p-3"
    >
      <HoppButtonSecondary
        data-testid="history-previous-page"
        :label="t('workbench.previous_page')"
        :disabled="currentPage === 0 || loadingPage"
        @click="goBack"
      />
      <span class="text-tiny text-secondaryLight">{{ currentPage + 1 }}</span>
      <HoppButtonSecondary
        data-testid="history-next-page"
        :label="t('workbench.next_page')"
        :disabled="!hasNextPage || loadingPage"
        @click="goForward"
      />
    </div>
    <HistoryResultDialog
      v-if="selectedResult"
      :key="selectedResult.id"
      :history-id="selectedResult.id"
      :method="selectedResult.method"
      :endpoint="selectedResult.endpoint"
      @close="selectedResult = undefined"
    />
    <HoppSmartConfirmModal
      :show="confirmRemove"
      :title="`${t('confirm.remove_history')}`"
      @hide-modal="confirmRemove = false"
      @resolve="clearHistory"
    />
  </div>
</template>

<script setup lang="ts">
import { relativeTime } from "~/helpers/ui-states"
import { subscribeWorkbench } from "~/services/workbench-realtime.service"
import { takeWorkbenchPageData } from "~/helpers/workbench-page-data"
import { useFullI18n } from "~/composables/i18n"
import { toRaw } from "vue"
import {
  refreshWebHistory,
} from "~/helpers/refresh-history"
import WorkbenchState from "~/components/workbench/State.vue"
import IconSearch from "~icons/lucide/search"
import IconFilter from "~icons/lucide/filter"
import IconTrash from "~icons/lucide/trash"
import IconTrash2 from "~icons/lucide/trash-2"
import {
  isHistoryStoreEnabled,
  isFetchingHistoryStoreStatus,
  hasErrorFetchingHistoryStoreStatus,
} from "~/lib/sync/history/status"
import HistoryGraphqlMergedCard from "./graphql/MergedCard.vue"
import HistoryRestCard from "./rest/Card.vue"
import HistoryResultDialog from "./ResultDialog.vue"
import { useI18n } from "@composables/i18n"
import { useReadonlyStream } from "@composables/stream"
import { useToast } from "@composables/toast"
import {
  HoppGQLRequest,
  HoppRESTRequest,
  makeGQLRequest,
} from "@apirequest/data"
import { useNow, watchDebounced } from "@vueuse/core"
import { combineLatest, map } from "rxjs"
import * as A from "fp-ts/Array"
import * as E from "fp-ts/Either"
import { ReqType } from "~/helpers/backend/enums"
import { pipe } from "fp-ts/function"
import { escapeRegExp, filter, groupBy, isEqual } from "lodash-es"
import { computed, onActivated, onDeactivated, onUnmounted, ref, Ref, watch } from "vue"
import { useRouter } from "vue-router"
import {
  clearGraphqlHistory,
  clearRESTHistory,
  deleteGraphqlHistoryEntry,
  deleteRESTHistoryEntry,
  GQLHistoryEntry,
  graphqlHistory$,
  restHistory$,
  RESTHistoryEntry,
  toggleGraphqlHistoryEntryStar,
  toggleRESTHistoryEntryStar,
} from "~/newstore/history"
import { queryWebHistory, readWebHistoryEntry } from "~/helpers/workbench-history-results"

import { useService } from "dioc/vue"
import { defineActionHandler, invokeAction } from "~/helpers/actions"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { InitializationService } from "~/services/initialization.service"
import { isRESTRequest } from "~/helpers/request-type"
import { platform } from "~/platform"
import {
  nativeHistoryRevision,
  queryNativeHistory,
  type HistoryCursor,
} from "~/lib/sync/history/native"

type HistoryEntry = GQLHistoryEntry | RESTHistoryEntry

type TimedHistoryEntry = {
  entry: HistoryEntry
  timeAgo: Ref<string>
}

const toast = useToast()
const t = useI18n()
const { locale } = useFullI18n()
const now = useNow({ interval: 60000 })

const filterText = ref("")
const hasFilters = computed(
  () => !!filterText.value.trim() || filterSelection.value !== "ALL"
)
const showMore = ref(false)
const confirmRemove = ref(false)
const selectedResult = ref<{ id: string; method: string; endpoint: string }>()
const loadWebHistoryAPI = import.meta.env.VITE_WORKBENCH_NATIVE
  ? undefined
  : () => import("~/lib/sync/history/api")
const showResultActions = computed(
  () =>
    window.__APIREQUEST_NATIVE__ ||
    platform.auth.localSessionState?.value === "ready"
)

const mergedHistory$ = combineLatest([restHistory$, graphqlHistory$]).pipe(
  map(([rest, gql]) => {
    const merged = [...rest, ...gql] as HistoryEntry[]
    return merged.sort(
      (a, b) => (b.updatedOn?.getTime() ?? 0) - (a.updatedOn?.getTime() ?? 0)
    )
  })
)

const recentHistory = useReadonlyStream<HistoryEntry[]>(mergedHistory$, [])
const initialPage = takeWorkbenchPageData("/history")
const pageEntries = ref<HistoryEntry[]>(initialPage?.entries ?? [])
const webHistoryDetails = new Map<string, Promise<HistoryEntry>>()
const webHistory = computed(() => !platform.localDesktop && platform.auth.localSessionState?.value === "ready")
const paginatedHistory = computed(() => !!platform.localDesktop || webHistory.value)
const history = computed(() => paginatedHistory.value ? pageEntries.value : recentHistory.value)
const busyEntries = ref(new Set<string>())
const clearing = ref(false)

function detailEntry(entry: HistoryEntry): Promise<HistoryEntry> {
  if (!entry.id || !webHistory.value) return Promise.resolve(entry)
  const id = entry.id
  let pending = webHistoryDetails.get(id)
  if (!pending) {
    pending = readWebHistoryEntry(id).finally(() => webHistoryDetails.delete(id))
    webHistoryDetails.set(id, pending)
  }
  return pending
}

const deepCheckForRegex = (value: unknown, regExp: RegExp): boolean => {
  if (value === null || value === undefined) return false

  if (typeof value === "string") return regExp.test(value)
  if (typeof value === "number") return regExp.test(value.toString())

  if (typeof value === "object")
    return Object.values(value).some((input) =>
      deepCheckForRegex(input, regExp)
    )
  if (Array.isArray(value))
    return value.some((input) => deepCheckForRegex(input, regExp))

  return false
}

const filteredHistory = computed(() =>
  pipe(
    history.value as HistoryEntry[],
    A.filter(
      (
        input
      ): input is HistoryEntry & {
        updatedOn: NonNullable<HistoryEntry["updatedOn"]>
      } => {
        return (
          !!input.updatedOn &&
          (paginatedHistory.value ||
            filterText.value.length === 0 ||
            deepCheckForRegex(
              input,
              new RegExp(escapeRegExp(filterText.value), "gi")
            ))
        )
      }
    ),
    A.map((entry): TimedHistoryEntry => ({
      entry,
      timeAgo: computed(() =>
        relativeTime(entry.updatedOn, now.value, locale.value)
      ),
    }))
  )
)

const filters = computed(() => [
  { value: "ALL" as const, label: t("filter.all") },
  { value: "STARRED" as const, label: t("filter.starred") },
])

type FilterMode = (typeof filters)["value"][number]["value"]

const filterSelection = ref<FilterMode>("ALL")

const cursors = ref<(HistoryCursor | undefined)[]>([undefined])
const currentPage = computed(() => cursors.value.length - 1)
const nextCursor = ref<HistoryCursor | null>(initialPage?.next ?? null)
const hasNextPage = computed(() => nextCursor.value !== null)
const loadingPage = ref(false)
const pageError = ref(false)
let pageRequest = 0
let pageAbort: AbortController | undefined
onUnmounted(() => {
  pageRequest++
  pageAbort?.abort()
})

async function loadPage() {
  const request = ++pageRequest
  pageAbort?.abort()
  pageAbort = new AbortController()
  loadingPage.value = true
  pageError.value = false
  try {
    const query = {
      before: cursors.value.at(-1),
      search: filterText.value,
      starred: filterSelection.value === "STARRED",
    }
    const page = webHistory.value
      ? await queryWebHistory(query, pageAbort.signal)
      : await queryNativeHistory({ ...query, protocol: null })
    if (request !== pageRequest) return
    if (page.entries.length === 0 && currentPage.value > 0) {
      cursors.value.pop()
      await loadPage()
      return
    }
    pageEntries.value = page.entries
    nextCursor.value = page.next
  } catch {
    if (request === pageRequest) pageError.value = true
  } finally {
    if (request === pageRequest) loadingPage.value = false
  }
}

async function retryHistory() {
  if (paginatedHistory.value) {
    if (hasErrorFetchingHistoryStoreStatus.value && webHistory.value) await refreshWebHistory?.(false)
    return loadPage()
  }
  return refreshWebHistory?.()
}

function goBack() {
  if (currentPage.value === 0) return
  cursors.value.pop()
  void loadPage()
}

function goForward() {
  if (!nextCursor.value) return
  cursors.value.push(nextCursor.value)
  void loadPage()
}

watchDebounced(filterText, () => {
  if (!paginatedHistory.value) return
  cursors.value = [undefined]
  void loadPage()
}, { debounce: 180 })
watch(filterSelection, () => {
  if (!paginatedHistory.value) return
  cursors.value = [undefined]
  void loadPage()
})
watch(paginatedHistory, (enabled, previous) => {
  if (enabled && !(previous === undefined && initialPage)) void loadPage()
}, { immediate: true })
watch(webHistory, (enabled, _, cleanup) => {
  if (!enabled || platform.localDesktop) return
  // The watcher above already owns the initial query.
  let initial = true
  cleanup(subscribeWorkbench("backend", ["history"], () => {
    if (!initial) void loadPage()
    initial = false
  }))
}, { immediate: true })
watch(nativeHistoryRevision, () => {
  if (platform.localDesktop) void loadPage()
})
if (platform.localDesktop) {
  let visited = false
  onDeactivated(() => { visited = true })
  onActivated(() => {
    if (visited) void loadPage()
  })
}
// Subscriptions also cover requests executed in another browser tab.
watchDebounced(recentHistory, () => {
  if (webHistory.value && !clearing.value && busyEntries.value.size === 0) void loadPage()
}, { debounce: 100 })

const groups = computed(() => [
  { value: "TIME" as const, label: t("group.time") },
  { value: "URL" as const, label: t("group.url") },
])

type GroupMode = (typeof groups)["value"][number]["value"]

const groupSelection = ref<GroupMode>("TIME")

const filteredHistoryGroups = computed(() =>
  groupBy(
    filter(filteredHistory.value, (input) =>
      filterSelection.value === "STARRED" ? input.entry.star : true
    ),
    (input) =>
      groupSelection.value === "TIME"
        ? input.timeAgo.value
        : getAppropriateURL(input.entry)
  )
)

const isRESTEntry = (entry: HistoryEntry): entry is RESTHistoryEntry =>
  isRESTRequest(entry.request)

const getAppropriateURL = (entry: HistoryEntry) =>
  isRESTRequest(entry.request)
    ? (entry.request as HoppRESTRequest).endpoint
    : (entry.request as HoppGQLRequest).url

async function clearHistory() {
  if (clearing.value) return
  confirmRemove.value = false
  if (!loadWebHistoryAPI || !webHistory.value) {
    clearRESTHistory()
    clearGraphqlHistory()
    toast.success(t("state.history_deleted"))
    return
  }
  clearing.value = true
  try {
    const { deleteAllUserHistory } = await loadWebHistoryAPI()
    const results = await Promise.all([deleteAllUserHistory(ReqType.Rest), deleteAllUserHistory(ReqType.Gql)])
    if (results.some(E.isLeft)) throw new Error("History could not be cleared")
    toast.success(t("state.history_deleted"))
  } catch {
    toast.error(t("error.something_went_wrong"))
  } finally {
    clearing.value = false
    cursors.value = [undefined]
    await loadPage()
  }
}

const tabs = useService(WorkspaceTabsService)
const initialization = useService(InitializationService)
const router = useRouter()

function selectEntry(entry: HistoryEntry) {
  if (showResultActions.value && entry.id) {
    selectedResult.value = {
      id: entry.id,
      method: isRESTEntry(entry) ? entry.request.method : "GraphQL",
      endpoint: getAppropriateURL(entry),
    }
    return
  }
  void openHistory(toRaw(entry))
}

async function openHistory(entry: HistoryEntry) {
  const id = entry.id ?? ""
  if (busyEntries.value.has(id)) return
  busyEntries.value.add(id)
  try {
    const [fullEntry] = await Promise.all([
      detailEntry(entry),
      import.meta.env.VITE_WORKBENCH_WEB ? initialization.ensureWorkspaceTabs() : undefined,
    ])
    useHistory(fullEntry)
    await router.push("/")
  } catch {
    toast.error(t("history.load_failed"))
  } finally {
    busyEntries.value.delete(id)
  }
}

// Compare the signature fields of two requests. We deliberately exclude:
//   - `responses`  — mutated whenever the tab re-runs the request
//   - `v`, `_ref_id`, `id` — schema/version/persistence metadata, not user intent
//   - `name`, `description` — cosmetic; renaming a tab shouldn't fork it
// Everything that affects the wire payload or runtime behaviour IS compared,
// so two history entries that differ only in (say) preRequestScript are
// recognised as distinct.
const restRequestsMatch = (a: HoppRESTRequest, b: HoppRESTRequest) =>
  a.endpoint === b.endpoint &&
  a.method === b.method &&
  a.preRequestScript === b.preRequestScript &&
  a.testScript === b.testScript &&
  isEqual(a.body, b.body) &&
  isEqual(a.headers, b.headers) &&
  isEqual(a.params, b.params) &&
  isEqual(a.requestVariables, b.requestVariables)

const gqlRequestsMatch = (a: HoppGQLRequest, b: HoppGQLRequest) =>
  a.url === b.url &&
  a.query === b.query &&
  a.variables === b.variables &&
  a.preRequestScript === b.preRequestScript &&
  a.testScript === b.testScript &&
  isEqual(a.headers, b.headers) &&
  isEqual(a.auth, b.auth)

const useHistory = (entry: HistoryEntry) => {
  if (isRESTRequest(entry.request)) {
    const restEntry = entry.request as HoppRESTRequest

    // Focus an already-open REST tab that still matches the entry's
    // signature, so selecting the same history row does not duplicate tabs.
    //
    // Deliberately skips tabs bound to a collection: history stores the same
    // fields `restRequestsMatch` compares, so an unedited run matches its own
    // originating tab. Focusing that tab would turn a later save into a silent
    // overwrite of the stored request instead of the Save-As the user expects.
    const existing = tabs
      .getTabs()
      .find(
        (t) =>
          t.document.type === "request" &&
          !t.document.saveContext &&
          restRequestsMatch(t.document.request, restEntry)
      )
    if (existing) {
      tabs.setActiveTab(existing.id)
      return
    }

    tabs.createNewTab({
      type: "request",
      request: restEntry,
      isDirty: false,
    })
    return
  }

  // GraphQL entry — normalize via makeGQLRequest so we get schema defaults
  // (responses: {}, version, etc.) regardless of how the entry was stored.
  const gqlEntryRequest = entry.request as HoppGQLRequest
  const gqlRequest = makeGQLRequest({
    name: gqlEntryRequest.name,
    url: gqlEntryRequest.url,
    headers: gqlEntryRequest.headers,
    query: gqlEntryRequest.query,
    variables: gqlEntryRequest.variables,
    auth: gqlEntryRequest.auth,
    description: gqlEntryRequest.description ?? null,
    responses: {},
    preRequestScript: gqlEntryRequest.preRequestScript ?? "",
    testScript: gqlEntryRequest.testScript ?? "",
  })

  const existing = tabs
    .getTabs()
    .find(
      (t) =>
        t.document.type === "gql-request" &&
        !t.document.saveContext &&
        gqlRequestsMatch(t.document.request, gqlEntryRequest)
    )
  if (existing) {
    tabs.setActiveTab(existing.id)
    return
  }

  tabs.createNewTab({
    type: "gql-request",
    request: gqlRequest,
    isDirty: false,
    cursorPosition: 0,
  })
}

async function mutateWebEntry(entry: HistoryEntry, action: "removeRequestFromHistory" | "toggleHistoryStarStatus") {
  if (!loadWebHistoryAPI || !entry.id || busyEntries.value.has(entry.id) || clearing.value) return
  busyEntries.value.add(entry.id)
  try {
    const api = await loadWebHistoryAPI()
    const result = await api[action](entry.id)
    if (E.isLeft(result)) throw new Error("History change failed")
    if (action === "removeRequestFromHistory") {
      pageEntries.value = pageEntries.value.filter((row) => row.id !== entry.id)
    } else {
      entry.star = !entry.star
    }
  } catch {
    toast.error(t("error.something_went_wrong"))
  } finally {
    busyEntries.value.delete(entry.id)
  }
}

async function deleteBatchHistoryEntry(entries: TimedHistoryEntry[]) {
  if (webHistory.value) {
    for (const { entry } of entries) await mutateWebEntry(entry, "removeRequestFromHistory")
    await loadPage()
    return
  }
  entries.forEach(({ entry }) => deleteHistory(entry))
}

async function deleteHistory(entry: HistoryEntry) {
  if (webHistory.value) {
    await mutateWebEntry(entry, "removeRequestFromHistory")
    await loadPage()
    return
  }
  if (isRESTRequest(entry.request)) deleteRESTHistoryEntry(entry as RESTHistoryEntry)
  else deleteGraphqlHistoryEntry(entry as GQLHistoryEntry)
  toast.success(t("state.deleted"))
}

async function addToCollection(entry: HistoryEntry) {
  const id = entry.id ?? ""
  if (busyEntries.value.has(id)) return
  busyEntries.value.add(id)
  try {
    const fullEntry = await detailEntry(entry)
    if (isRESTRequest(fullEntry.request)) {
      await initialization.ensureWorkspaceCollections()
      invokeAction("request.save-as", { requestType: "rest", request: fullEntry.request })
    }
  } catch {
    toast.error(t("history.load_failed"))
  } finally {
    busyEntries.value.delete(id)
  }
}

async function toggleStar(entry: HistoryEntry) {
  if (webHistory.value) {
    await mutateWebEntry(entry, "toggleHistoryStarStatus")
    await loadPage()
    return
  }
  if (isRESTRequest(entry.request)) toggleRESTHistoryEntryStar(entry as RESTHistoryEntry)
  else toggleGraphqlHistoryEntryStar(entry as GQLHistoryEntry)
}

defineActionHandler("history.clear", () => {
  confirmRemove.value = true
})
</script>
