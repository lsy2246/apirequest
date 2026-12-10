<template>
  <main class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
    <div
      ref="sidebarRef"
      :class="[
        'border-r border-divider bg-primary overflow-y-auto h-full flex-shrink-0',
        compact ? 'w-[min(12rem,30vw)]' : 'w-[clamp(7rem,30vw,20rem)]',
      ]"
    >
      <CollectionsDocumentationCollectionStructure
        v-if="collectionData"
        ref="directoryRef"
        :collection="collectionData"
        :compact="compact"
        :is-doc-modal="isDocModal"
        :expansion-key="updateUrlOnSelect ? route.path : undefined"
        :active-id="activeSectionId"
        @request-select="openItem('request', $event)"
        @folder-select="openItem('folder', $event)"
        @scroll-to-top="handleScrollToTop"
      />
    </div>

    <div class="flex min-w-0 flex-1 flex-col">
      <div
        v-if="updateUrlOnSelect && activeSectionId"
        class="flex items-center justify-between gap-2 border-b border-divider px-3 py-2 sm:px-6"
      >
        <nav
          :aria-label="t('workbench_publications.current_path')"
          class="min-w-0"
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
              <span
                v-if="index === activePath.length - 1"
                aria-current="page"
                class="truncate font-medium text-secondaryDark"
                :title="entry.name"
                >{{ entry.name }}</span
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
        </nav>
        <button
          v-if="activePath.length"
          type="button"
          class="inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-1.5 text-xs text-secondary hover:bg-primaryLight hover:text-secondaryDark"
          :title="t('workbench_publications.locate_current')"
          :aria-label="t('workbench_publications.locate_current')"
          @click="locateSection"
        >
          <IconLocateFixed class="h-4 w-4" aria-hidden="true" />
          <span class="hidden sm:inline">{{
            t("workbench_publications.locate_current")
          }}</span>
        </button>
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
                :documentation-description="
                  getRequestDescription(item.item as DocRequest)
                "
                :collection-i-d="collectionData.id"
                :inherited-properties="getInheritedProperties(item)"
                :read-only="true"
                :eager-code-sample="updateUrlOnSelect"
                :environment-variables="environmentVariables"
                :variable-overrides="item.variableOverrides"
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
  PublicationVariableOverride,
} from "@apirequest/data"
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import { useRouter, useRoute } from "vue-router"
import { useI18n } from "~/composables/i18n"
import IconChevronRight from "~icons/lucide/chevron-right"
import IconLocateFixed from "~icons/lucide/locate-fixed"
import CollectionsDocumentationCollectionStructure from "~/components/collections/documentation/CollectionStructure.vue"

type DocRequest = HoppRESTRequest | HoppGQLRequest

type DocumentationItem = {
  id: string
  type: "folder" | "request"
  item: HoppCollection | DocRequest
  inheritedProperties: HoppInheritedProperty
  variableOverrides?: PublicationVariableOverride[]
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

async function locateSection() {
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
