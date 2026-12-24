<template>
  <main class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
    <div
      :class="[
        'flex flex-col border-r border-divider bg-primary h-full flex-shrink-0',
        compact ? 'w-[min(12rem,30vw)]' : 'w-[clamp(7rem,30vw,20rem)]',
      ]"
    >
      <div
        v-if="updateUrlOnSelect && collectionData"
        class="shrink-0 space-y-1 border-b border-divider px-2 pt-2 pb-1"
      >
        <div
          class="flex items-center gap-1.5 rounded-md border border-divider bg-primary px-2 focus-within:border-accent"
        >
          <IconSearch class="h-3.5 w-3.5 shrink-0 text-secondaryLight" />
          <input
            v-model="search"
            type="search"
            :aria-label="t('workbench_publications.search_directory')"
            :placeholder="t('workbench_publications.search_directory')"
            class="h-8 min-w-0 flex-1 bg-transparent text-xs text-secondaryDark outline-none"
            @keydown.esc="search = ''"
          />
          <button
            v-if="search"
            type="button"
            :aria-label="t('action.clear')"
            class="text-secondaryLight hover:text-accent"
            @click="search = ''"
          >
            <IconX class="h-3.5 w-3.5" />
          </button>
        </div>
        <div
          class="directory-tools flex flex-wrap items-center justify-end text-secondaryLight"
        >
          <span class="mr-auto pl-1 text-tiny" aria-live="polite">{{
            t("workbench_publications.request_count", {
              count: directory.count,
            })
          }}</span>
          <div class="flex flex-wrap items-center justify-end">
            <DirectoryFilter v-model="selection" :collection="collectionData" />
            <button
              type="button"
              :title="t('workbench_publications.locate_current')"
              :aria-label="t('workbench_publications.locate_current')"
              :disabled="!activePath.length"
              @click="locateSection"
            >
              <IconLocateFixed class="h-4 w-4" />
            </button>
            <button
              v-for="expand in [true, false]"
              :key="String(expand)"
              type="button"
              :title="
                t(expand ? 'collection.expand_all' : 'collection.collapse_all')
              "
              :aria-label="
                t(expand ? 'collection.expand_all' : 'collection.collapse_all')
              "
              :disabled="!directory.root.folders.length"
              @click="directoryRef?.setAllFolders(expand)"
            >
              <component
                :is="expand ? IconExpand : IconCollapse"
                class="h-4 w-4"
              />
            </button>
          </div>
        </div>
      </div>
      <div ref="sidebarRef" class="min-h-0 flex-1 overflow-y-auto">
        <div
          v-if="filtered && !directory.count"
          class="p-3 text-center text-xs text-secondaryLight"
          role="status"
        >
          {{ t("workbench_publications.no_matches") }}
          <button
            type="button"
            class="mt-2 block w-full text-accent"
            @click="clearFilters"
          >
            {{ t("workbench_publications.clear_filters") }}
          </button>
        </div>
        <CollectionsDocumentationCollectionStructure
          v-else-if="collectionData"
          ref="directoryRef"
          :collection="directory.root"
          :filtered="filtered"
          :compact="compact"
          :is-doc-modal="isDocModal"
          :expansion-key="updateUrlOnSelect ? route.path : undefined"
          :active-id="activeSectionId"
          @request-select="openItem('request', $event)"
          @folder-select="openItem('folder', $event)"
          @scroll-to-top="handleScrollToTop"
        />
      </div>
    </div>

    <div class="flex min-w-0 flex-1 flex-col">
      <div
        v-if="updateUrlOnSelect && activeSectionId"
        class="relative z-20 flex items-center border-b border-divider bg-primary px-3 py-2 sm:px-6"
      >
        <PathEditor
          v-if="editingPath"
          :root="collectionData"
          :current-path="pathText"
          @cancel="editingPath = false"
          @select="jumpToSection"
        />
        <nav
          v-else
          :aria-label="t('workbench_publications.current_path')"
          class="flex min-w-0 flex-1 items-center gap-2"
        >
          <ol
            class="flex items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-secondaryLight"
          >
            <li class="shrink-0">
              <button
                type="button"
                class="hover:text-secondaryDark"
                @click="handleScrollToTop"
              >
                {{ t("workbench_publications.overview") }}
              </button>
            </li>
            <li
              v-for="(entry, index) in activePath"
              :key="entry.id"
              class="flex min-w-0 items-center gap-2"
            >
              <IconChevronRight class="h-3 w-3 shrink-0" aria-hidden="true" />
              <button
                v-if="index === activePath.length - 1"
                type="button"
                aria-current="page"
                class="truncate font-medium text-secondaryDark hover:text-accent"
                :title="pathText"
                @click="editingPath = true"
                >{{ entry.name }}</button
              >
              <button
                v-else
                type="button"
                class="truncate hover:text-secondaryDark"
                :title="entry.name"
                @click="selectSection(entry.id)"
              >
                {{ entry.name }}
              </button>
            </li>
          </ol>
          <button
            v-if="activePath.length"
            type="button"
            class="flex min-w-4 flex-1 justify-end text-secondaryLight hover:text-accent"
            :aria-label="t('workbench.request_path')"
            :title="t('workbench.request_path')"
            @click="editingPath = true"
          >
            <IconPencil class="h-4 w-4" />
          </button>
        </nav>
      </div>

      <div
        ref="mainContentRef"
        class="min-h-0 flex-1 overflow-y-auto p-3 sm:p-6"
        :class="{ '[scrollbar-gutter:stable]': updateUrlOnSelect }"
        :aria-busy="sectionPending || undefined"
      >
        <div
          class="flex-1 min-w-0 flex flex-col space-y-4"
          :inert="sectionPending && !$slots['section-state']"
        >
          <slot v-if="$slots['section-state']" name="section-state" />
          <div
            v-else-if="!selectedItem"
            :id="
              collectionData?.id ? `doc-item-${collectionData.id}` : undefined
            "
            class="overflow-hidden"
          >
            <CollectionsDocumentationCollectionPreview
              v-if="collectionData"
              :collection="collectionData"
              :documentation-description="collectionData.description || ''"
              :path-or-i-d="null"
              :read-only="true"
            />
          </div>

          <div
            v-if="visibleItems.length && !$slots['section-state']"
            class="divide-y divide-divider"
          >
            <div
              v-for="item in visibleItems"
              :id="`doc-item-${item.id}`"
              :key="item.id"
              class="flex flex-col py-4 first:pt-0 scroll-mt-14"
            >
              <CollectionsDocumentationCollectionPreview
                v-if="item.type === 'folder'"
                :collection="item.item as HoppCollection"
                :documentation-description="
                  (item.item as HoppCollection).description || ''
                "
                :path-or-i-d="null"
                :read-only="true"
                :inherited-properties="getInheritedProperties(item)"
              />
              <CollectionsDocumentationRequestPreview
                v-if="item.type === 'request'"
                :request="item.item as DocRequest"
                :request-i-d="item.id"
                :documentation-description="
                  getRequestDescription(item.item as DocRequest)
                "
                :collection-i-d="collectionData.id"
                :inherited-properties="getInheritedProperties(item)"
                :read-only="true"
                :public-page="updateUrlOnSelect"
                :eager-code-sample="updateUrlOnSelect"
                :environment-variables="environmentVariables"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, type PropType, ref, watch } from "vue"
import type {
  Environment,
  HoppCollection,
  HoppGQLRequest,
  HoppRESTRequest,
} from "@apirequest/data"
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import { useRouter, useRoute } from "vue-router"
import { useI18n } from "~/composables/i18n"
import IconChevronRight from "~icons/lucide/chevron-right"
import IconPencil from "~icons/lucide/pencil"
import PathEditor from "./PathEditor.vue"
import DirectoryFilter from "./DirectoryFilter.vue"
import IconSearch from "~icons/lucide/search"
import IconX from "~icons/lucide/x"
import IconExpand from "~icons/lucide/chevrons-down"
import IconCollapse from "~icons/lucide/chevrons-up"
import { publicationID } from "@apirequest/data"
import IconLocateFixed from "~icons/lucide/locate-fixed"
import CollectionsDocumentationCollectionStructure from "~/components/collections/documentation/CollectionStructure.vue"

type DocRequest = HoppRESTRequest | HoppGQLRequest

type DocumentationItem = {
  id: string
  type: "folder" | "request"
  item: HoppCollection | DocRequest
  inheritedProperties: HoppInheritedProperty
}

const getRequestDescription = (req: DocRequest): string => req.description || ""

const props = defineProps({
  collectionData: {
    type: Object as PropType<HoppCollection>,
    default: null,
  },
  allItems: {
    type: Array as PropType<DocumentationItem[]>,
    default: () => [],
  },
  updateUrlOnSelect: {
    type: Boolean,
    default: false,
  },
  displayedSectionId: {
    type: String,
    default: undefined,
  },
  sectionPending: {
    type: Boolean,
    default: false,
  },
  compact: {
    type: Boolean,
    default: false,
  },
  environmentVariables: {
    type: Array as PropType<Environment["variables"]>,
    default: () => [],
  },
  isDocModal: {
    type: Boolean,
    default: false,
  },
})

const router = useRouter()
const route = useRoute()
const t = useI18n()
const mainContentRef = ref<HTMLElement | null>(null)
const sidebarRef = ref<HTMLElement | null>(null)
const directoryRef = ref<InstanceType<
  typeof CollectionsDocumentationCollectionStructure
> | null>(null)

const routeSectionId = computed(() => {
  const section = route.query.section
  return props.updateUrlOnSelect && typeof section === "string"
    ? section
    : undefined
})
const activeSectionId = computed(() =>
  props.sectionPending
    ? (props.displayedSectionId ?? routeSectionId.value)
    : routeSectionId.value
)

type PathEntry = { id: string; name: string }
const activePath = computed<PathEntry[]>(() => {
  const id = activeSectionId.value
  if (!id || !props.collectionData) return []

  const findPath = (folder: HoppCollection): PathEntry[] | undefined => {
    for (const child of folder.folders) {
      const childId = child.id || child._ref_id
      if (!childId) continue
      const entry = { id: childId, name: child.name }
      if (entry.id === id) return [entry]
      const path = findPath(child)
      if (path) return [entry, ...path]
    }
    const request = folder.requests.find(
      (item) => (item.id || item._ref_id) === id
    )
    if (request) return [{ id, name: request.name }]
  }

  return findPath(props.collectionData) ?? []
})

const selectedItem = computed(() =>
  props.allItems.find(({ id }) => id === activeSectionId.value)
)

const editingPath = ref(false)
const pathText = computed(() => activePath.value.map(({ name }) => name).join("/"))
watch(() => route.fullPath, () => { editingPath.value = false })

const jumpTarget = ref<string>()
function jumpToSection(id: string) {
  editingPath.value = false
  jumpTarget.value = id
  selectSection(id)
}
watch([jumpTarget, activeSectionId, routeSectionId], ([id, active, routeId]) => {
  if (!id || routeId !== id || active !== id) return
  jumpTarget.value = undefined
  void locateSection()
}, { flush: "post" })

const search = ref("")
const selection = ref<Set<string>>()
const keyword = computed(() => search.value.trim().toLowerCase())
const filtered = computed(() => !!keyword.value || !!selection.value)
function clearFilters() {
  search.value = ""
  selection.value = undefined
}

const directory = computed(() => {
  const query = keyword.value
  const selectedIDs = selection.value
  let count = 0
  const visibleIDs = new Set<string>()
  function visit(folder: HoppCollection, path: string): HoppCollection {
    if (!filtered.value) {
      count += folder.requests.length
      for (const child of folder.folders) visit(child, "")
      return folder
    }
    const folders = folder.folders
      .map((child) => visit(child, path + child.name + "/"))
      .filter((child) => child.requests.length || child.folders.length)
    const requests = folder.requests.filter((request) => {
      if (selectedIDs && !selectedIDs.has(publicationID(request))) return false
      if (query && !(path + request.name).toLowerCase().includes(query))
        return false
      visibleIDs.add(publicationID(request))
      return true
    })
    count += requests.length
    if (folders.length || requests.length) visibleIDs.add(publicationID(folder))
    return { ...folder, folders, requests }
  }
  const root =
    props.collectionData && props.updateUrlOnSelect
      ? visit(props.collectionData, "")
      : props.collectionData
  return { root, count, visibleIDs }
})

watch(() => route.path, clearFilters)
watch([keyword, selection], () => {
  if (sidebarRef.value) sidebarRef.value.scrollTop = 0
})
async function locateSection() {
  if (
    filtered.value &&
    !directory.value.visibleIDs.has(activeSectionId.value ?? "")
  ) {
    clearFilters()
    await nextTick()
  }
  directoryRef.value?.revealSection(
    activePath.value.slice(0, -1).map(({ id }) => id)
  )
  await nextTick()
  sidebarRef.value
    ?.querySelector('[aria-current="page"]')
    ?.scrollIntoView?.({ block: "nearest" })
}

function selectSection(id: string) {
  if (routeSectionId.value !== id)
    void router.push({ query: { ...route.query, section: id } })
}

const visibleItems = computed(() => {
  if (!props.updateUrlOnSelect) return props.allItems
  return selectedItem.value ? [selectedItem.value] : []
})

watch(
  selectedItem,
  () => {
    if (mainContentRef.value) mainContentRef.value.scrollTop = 0
  },
  { flush: "post" }
)

function openItem(
  type: DocumentationItem["type"],
  item: DocRequest | HoppCollection
) {
  const id =
    item.id ||
    item._ref_id ||
    props.allItems.find(
      (entry) => entry.type === type && entry.item.name === item.name
    )?.id
  if (!id) return
  if (props.updateUrlOnSelect) {
    selectSection(id)
    return
  }
  scrollToItem(id)
}

/**
 * Scrolls to a specific item by its ID
 * Uses the mainContentRef as the scroll container to avoid issues
 * when embedded in modals or other nested scroll contexts
 */
const scrollToItem = (id: string): void => {
  setTimeout(() => {
    const container = mainContentRef.value
    if (!container) return

    // Manual escape for ID to ensure compatibility with older browsers
    const escapeId = (str: string) =>
      str.replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, "\\$&")

    const element = container.querySelector(
      `#doc-item-${escapeId(id)}`
    ) as HTMLElement | null
    if (element) {
      const containerRect = container.getBoundingClientRect()
      const elementRect = element.getBoundingClientRect()
      const offset = elementRect.top - containerRect.top + container.scrollTop

      container.scrollTo({
        top: offset - 14, // account for scroll-mt-14
        behavior: "smooth",
      })
    } else {
      console.error("Item not found:", id)
    }
  }, 100)
}

/**
 * Scrolls the main content to the top
 */
const handleScrollToTop = () => {
  if (props.updateUrlOnSelect && route.query.section !== undefined) {
    const query = { ...route.query }
    delete query.section
    void router.push({ query })
    return
  }
  if (mainContentRef.value) {
    mainContentRef.value.scrollTo({
      top: 0,
      behavior: "smooth",
    })
  }
}

const getInheritedProperties = (
  item: DocumentationItem
): HoppInheritedProperty => {
  return item.inheritedProperties
}
</script>

<style scoped>
.directory-tools button {
  @apply flex h-7 w-7 items-center justify-center rounded;
}
.directory-tools button:hover:not(:disabled) {
  @apply bg-primaryLight text-accent;
}
.directory-tools button:disabled {
  @apply cursor-not-allowed opacity-40;
}
input[type="search"]::-webkit-search-cancel-button {
  display: none;
}
</style>
