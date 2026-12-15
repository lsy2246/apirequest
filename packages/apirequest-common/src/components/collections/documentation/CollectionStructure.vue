<template>
  <div
    :class="{
      'min-h-full py-2': expansionKey,
      'rounded-md border border-divider': !expansionKey,
      'w-64': isDocModal,
      'w-full': compact,
    }"
  >
    <div
      v-if="!expansionKey"
      class="sticky top-0 z-[99] py-2 border-b border-divider bg-primaryLight flex items-center justify-between space-x-3"
    >
      <div
        class="font-medium text-secondaryDark flex min-w-0 flex-1 items-center text-xs px-4 truncate cursor-pointer transition-colors"
        @click="scrollToTop"
      >
        <span class="truncate">
          {{ collectionName }}
        </span>
      </div>
      <HoppSmartItem
        v-if="isDocModal && !lazyFolders && hasItems(collectionFolders)"
        :icon="allExpanded ? IconCheveronsUp : IconCheveronsDown"
        class="focus-visible:bg-transparent hover:bg-transparent"
        @click="toggleAllFolders"
      />
    </div>

    <!-- Tree structure -->
    <div
      class="overflow-y-auto"
      :class="{
        'max-h-[400px]': isDocModal && !expansionKey,
      }"
    >
      <div v-if="hasItems(collectionFolders)">
        <CollectionsDocumentationFolderItem
          v-for="(rootFolder, rootFolderIndex) in collectionFolders"
          :key="getFolderId(rootFolder, rootFolderIndex)"
          :folder="rootFolder"
          :folder-index="rootFolderIndex"
          :depth="0"
          :expanded-folders="expandedFolders"
          :active-id="activeId"
          @toggle-folder="toggleFolder"
          @request-select="onRequestSelect"
          @folder-select="onFolderSelect"
        />
      </div>

      <!-- Root Requests -->
      <div v-if="hasItems(collectionRequests)" class="ml-4">
        <CollectionsDocumentationRequestItem
          v-for="(request, requestIndex) in collectionRequests"
          :key="getRequestId(request, requestIndex)"
          :request="request"
          :depth="0"
          :active-id="activeId"
          @request-select="onRequestSelect"
        />
      </div>

      <button
        v-if="rootNeedsRequests"
        type="button"
        class="px-4 py-2 text-xs text-accent"
        :disabled="remoteFolderLoading.has(collection.id!)"
        @click="loadFolder(collection.id!)"
      >
        {{
          t(
            remoteFolderLoading.has(collection.id!)
              ? "state.loading"
              : "workbench_mcp.load_more"
          )
        }}
      </button>
      <p
        v-if="folderLoadError"
        class="px-4 py-2 text-xs text-red-500"
        role="alert"
      >
        {{ t("workbench.load_failed") }}
        <button
          type="button"
          class="ml-2 underline"
          @click="loadFolder(folderLoadError)"
        >
          {{ t("action.retry") }}
        </button>
      </p>
      <div
        v-if="
          !rootNeedsRequests &&
          !hasItems(collectionFolders) &&
          !hasItems(collectionRequests)
        "
        class="p-3 text-center text-secondaryLight text-xs italic"
      >
        {{ t("documentation.no_requests_or_folders") }}
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import {
  HoppCollection,
  HoppRESTRequest,
  HoppGQLRequest,
} from "@apirequest/data"
import { ref, watch, computed } from "vue"
import { useStorage } from "@vueuse/core"
import IconCheveronsDown from "~icons/lucide/chevrons-down"
import IconCheveronsUp from "~icons/lucide/chevrons-up"
import { useI18n } from "~/composables/i18n"
import {
  ensureRemoteFolder,
  isRemoteFolderLoaded,
  remoteFolderLoading,
  usesLazyRemoteCollections,
} from "~/helpers/remote-collections"

const t = useI18n()

type ExpandedFoldersType = { [key: string]: boolean }

type HoppRequest = HoppRESTRequest | HoppGQLRequest

type ItemWithPossibleId = {
  id?: string
  _ref_id?: string
  name?: string
  [key: string]: unknown
}

const props = withDefaults(
  defineProps<{
    collection: HoppCollection
    initiallyExpanded?: boolean
    isDocModal?: boolean
    compact?: boolean
    progressive?: boolean
    expansionKey?: string
    filtered?: boolean
    activeId?: string
  }>(),
  {
    initiallyExpanded: false,
    activeId: undefined,
    expansionKey: undefined,
    isDocModal: true,
    compact: false,
  }
)

const emit = defineEmits<{
  (e: "request-select", request: HoppRequest): void
  (e: "folder-select", folder: HoppCollection): void
  (e: "scroll-to-top"): void
}>()

const savedExpansion = props.expansionKey
  ? useStorage<ExpandedFoldersType>(
      () => `apirequest:published-folders:${props.expansionKey}`,
      {},
      undefined,
      { writeDefaults: false, flush: "sync" }
    )
  : ref<ExpandedFoldersType>({})

// Searching should not overwrite the reader's saved expansion state.
const filteredExpansion = ref<ExpandedFoldersType>({})
const expandedFolders = computed({
  get: () => (props.filtered ? filteredExpansion.value : savedExpansion.value),
  set: (value: ExpandedFoldersType) => {
    if (props.filtered) filteredExpansion.value = value
    else savedExpansion.value = value
  },
})

function revealSection(ancestorIds: string[]) {
  expandedFolders.value = {
    ...expandedFolders.value,
    ...Object.fromEntries(ancestorIds.map((id) => [id, true])),
  }
}

defineExpose({ revealSection, setAllFolders })
const allExpanded = ref<boolean>(props.initiallyExpanded || false)
const lazyFolders = computed(
  () => props.progressive && usesLazyRemoteCollections()
)
const rootNeedsRequests = computed(
  () =>
    !!(
      lazyFolders.value &&
      props.collection.id &&
      !isRemoteFolderLoaded(props.collection.id)
    )
)
const folderLoadError = ref("")

const collectionFolders = computed<HoppCollection[]>(() => {
  return props.collection.folders || []
})

const collectionRequests = computed<HoppRequest[]>(() => {
  return props.collection.requests
})

const collectionName = computed<string>(() => {
  return props.collection.name || t("documentation.untitled_collection")
})
/**
 * Generate a fallback ID for items that don't have one
 * @param item The folder or request item
 * @param index The index of the item in its parent array
 * @param prefix The prefix to use for the generated ID
 * @returns A generated ID string
 */
const generateFallbackId = (
  item: ItemWithPossibleId,
  index: number,
  prefix: string
): string => {
  return (
    item.id ||
    item._ref_id ||
    `${prefix}-${item.name?.replace(/\s+/g, "-").toLowerCase()}-${index}`
  )
}

/**
 * Get a reliable ID for a folder, with fallback generation
 * @param folder The folder object
 * @param index The folder's index in its parent array
 * @returns A reliable ID string
 */
const getFolderId = (folder: HoppCollection, index: number): string => {
  return generateFallbackId(folder, index, "folder")
}

watch(
  () => props.collection,
  () => {
    if (props.filtered) return setAllFolders(true)
    if (props.expansionKey) return
    const folders = collectionFolders.value
    if (folders?.length) {
      folders.forEach((folder: HoppCollection, index: number) => {
        const folderId = getFolderId(folder, index)
        expandedFolders.value[folderId] ??= !props.progressive
      })
    }
  },
  { immediate: true }
)

const toggleFolder = (folderId: string) => {
  expandedFolders.value[folderId] = !expandedFolders.value[folderId]
  if (expandedFolders.value[folderId] && lazyFolders.value) {
    void loadFolder(folderId)
  }
}

async function loadFolder(id: string) {
  folderLoadError.value = ""
  try {
    await ensureRemoteFolder(id, true)
  } catch {
    folderLoadError.value = id
  }
}

function setAllFolders(open: boolean) {
  allExpanded.value = open
  const next: ExpandedFoldersType = {}
  function visit(folders: HoppCollection[]) {
    folders.forEach((folder, index) => {
      next[getFolderId(folder, index)] = true
      visit(folder.folders)
    })
  }
  if (open) visit(collectionFolders.value)
  expandedFolders.value = next
}

const toggleAllFolders = () => setAllFolders(!allExpanded.value)

const onRequestSelect = (request: HoppRequest) => {
  emit("request-select", request)
}

const onFolderSelect = (folder: HoppCollection) => {
  emit("folder-select", folder)
}

/**
 * Emits event to scroll to the top of the documentation
 */
const scrollToTop = () => {
  emit("scroll-to-top")
}

/**
 * Type guard to check if a request is a REST request
 * @returns True if the request is a REST request
 */
/**
 * Check if a value exists and has length > 0
 * @param value Array to check
 * @returns Boolean indicating if array has items
 */
const hasItems = <T,>(value: T[] | undefined): boolean => {
  return !!value && value.length > 0
}

/**
 * Get a reliable ID for a request, with fallback generation
 * @param request The request object
 * @param index The request's index in its parent array
 * @returns A reliable ID string
 */
const getRequestId = (request: HoppRequest, index: number): string => {
  return generateFallbackId(request, index, "request")
}
</script>

<style scoped>
.scrollable-structure {
  scrollbar-width: thin;
}

/* Custom scrollbar styling */
.scrollable-structure::-webkit-scrollbar {
  width: 6px;
}

.scrollable-structure::-webkit-scrollbar-track {
  @apply bg-transparent;
}

.scrollable-structure::-webkit-scrollbar-thumb {
  @apply bg-divider rounded-full;
}

.scrollable-structure::-webkit-scrollbar-thumb:hover {
  @apply bg-dividerLight;
}

/* Animation for folder expansion */
.transition-transform-2 {
  @apply transition-transform duration-200 ease-in-out;
}
</style>
