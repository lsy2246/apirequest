<template>
  <div class="flex flex-col">
    <div
      class="h-1 w-full transition"
      :class="[
        {
          'bg-accentDark': isReorderable,
        },
      ]"
      @drop="!navigationOnly && orderUpdateCollectionEvent($event)"
      @dragover.prevent="!navigationOnly && (ordering = true)"
      @dragleave="ordering = false"
      @dragend="resetDragState"
    ></div>
    <div class="relative flex flex-col">
      <div
        class="z-[1] pointer-events-none absolute inset-0 bg-accent opacity-0 transition"
        :class="{
          'opacity-25':
            dragging && notSameDestination && notSameParentDestination,
        }"
      ></div>
      <div
        class="z-[3] group pointer-events-auto relative flex cursor-pointer items-stretch"
        :draggable="!hasNoTeamAccess && !unloaded"
        @dragstart="dragStart"
        @drop="!unloaded && handelDrop($event)"
        @dragover="!unloaded && handleDragOver($event)"
        @dragleave="resetDragState"
        @dragend="
          () => {
            resetDragState()
            dropItemID = ''
          }
        "
        @contextmenu.prevent="!unloaded && openMenu()"
      >
        <div
          class="flex min-w-0 flex-1 items-center justify-center"
          @click="emit('toggle-children')"
        >
          <span
            class="pointer-events-none flex items-center justify-center px-4"
          >
            <HoppSmartSpinner v-if="isCollLoading" />
            <component
              :is="collectionIcon"
              v-else
              class="svg-icons"
              :class="{ 'text-accent': isSelected }"
            />
          </span>
          <span
            class="pointer-events-none flex min-w-0 flex-1 py-2 pr-2 transition group-hover:text-secondaryDark"
          >
            <span class="truncate" :class="{ 'text-accent': isSelected }">
              {{ collectionName }}
            </span>
            <!-- Published Doc Status Indicator -->
            <span
              v-if="isDocumentationVisible && publishedDocStatus"
              v-tippy="{ theme: 'tooltip' }"
              :title="t('documentation.publish.published')"
              class="ml-2 flex items-center"
            >
              <component :is="IconGlobe" class="svg-icons text-green-500" />
            </span>
          </span>
        </div>

        <div
          v-if="
            (isCollectionLoading && !isOpen) ||
            remoteFolderLoading.has(props.data?.id ?? '')
          "
          class="flex items-center px-2"
        >
          <HoppSmartSpinner />
        </div>
        <button
          v-else-if="props.data?.id && remoteFolderErrors.has(props.data.id)"
          type="button"
          class="pr-2 text-tiny text-red-400"
          @click.stop="void retryRemoteFolder(props.data.id).catch(console.error)"
        >
          重试
        </button>
        <div v-else-if="!unloaded" class="flex">
          <button
            v-if="!hasNoTeamAccess"
            type="button"
            :aria-label="t('request.add')"
            :title="t('request.add')"
            class="hidden items-center rounded px-2 hover:bg-primaryLight hover:text-secondaryDark group-hover:inline-flex group-focus-within:inline-flex"
            @click="emit('add-request')"
          >
            <IconFilePlus class="svg-icons" />
          </button>
          <button
            v-if="!hasNoTeamAccess"
            type="button"
            :aria-label="t('folder.new')"
            :title="t('folder.new')"
            class="hidden items-center rounded px-2 hover:bg-primaryLight hover:text-secondaryDark group-hover:inline-flex group-focus-within:inline-flex"
            @click="emit('add-folder')"
          >
            <IconFolderPlus class="svg-icons" />
          </button>
          <span class="flex">
            <button
              type="button"
              data-testid="collection-more"
              :aria-label="t('action.more')"
              :aria-expanded="menuOpen"
              :title="t('action.more')"
              class="inline-flex items-center rounded px-2 hover:bg-primaryLight hover:text-secondaryDark"
              @click="toggleMenu"
            >
              <IconMoreVertical class="svg-icons" />
            </button>
            <tippy
              v-if="menuOpen"
              ref="options"
              to="parent"
              interactive
              trigger="manual"
              :hide-on-click="false"
              theme="popover"
              :on-click-outside="closeMenu"
              :on-shown="() => tippyActions?.focus()"
              :on-hidden="() => (menuOpen = false)"
            >
              <template #content="{ hide }">
                <div
                  ref="tippyActions"
                  class="flex flex-col focus:outline-none"
                  tabindex="0"
                  @keyup.r="requestAction?.$el.click()"
                  @keyup.g="gqlRequestAction?.$el.click()"
                  @keyup.n="folderAction?.$el.click()"
                  @keyup.e="edit?.$el.click()"
                  @keyup.d="duplicateAction?.$el.click()"
                  @keyup.delete="deleteAction?.$el.click()"
                  @keyup.x="exportAction?.$el.click()"
                  @keyup.p="propertiesAction?.$el.click()"
                  @keyup.t="runCollectionAction?.$el.click()"
                  @keyup.s="sortAction?.$el.click()"
                  @keyup.i="documentationAction?.$el.click()"
                  @keyup.escape="hide()"
                >
                  <HoppSmartItem
                    v-if="!hasNoTeamAccess"
                    ref="requestAction"
                    :icon="IconFilePlus"
                    :label="t('request.new')"
                    :shortcut="['R']"
                    @click="
                      () => {
                        emit('add-request')
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="
                      collectionsType === 'my-collections' && !hasNoTeamAccess
                    "
                    :icon="IconTerminal"
                    :label="t('shortcut.request.import_curl')"
                    @click="
                      () => {
                        emit('import-curl')
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="!hasNoTeamAccess && isGqlWorkspaceEnabled"
                    ref="gqlRequestAction"
                    :icon="IconGraphql"
                    :label="t('request.new_gql')"
                    :shortcut="['G']"
                    @click="
                      () => {
                        emit('add-gql-request')
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="!hasNoTeamAccess"
                    ref="folderAction"
                    :icon="IconFolderPlus"
                    :label="t('folder.new')"
                    :shortcut="['N']"
                    @click="
                      () => {
                        emit('add-folder')
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    ref="runCollectionAction"
                    :icon="IconPlaySquare"
                    :label="t('collection_runner.run_collection')"
                    :shortcut="['T']"
                    @click="
                      () => {
                        emit('run-collection', props.id)
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="isDocumentationVisible"
                    data-testid="collection-open-documentation"
                    ref="documentationAction"
                    :icon="IconBook"
                    :label="t('documentation.title')"
                    :shortcut="['I']"
                    @click="
                      () => {
                        handleDocumentationAction()
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="!hasNoTeamAccess"
                    ref="edit"
                    :icon="IconEdit"
                    :label="t('action.edit')"
                    :shortcut="['E']"
                    @click="
                      () => {
                        emit('edit-collection')
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="!hasNoTeamAccess && isChildrenSortable"
                    ref="sortAction"
                    :icon="IconArrowUpDown"
                    :label="t('action.sort')"
                    :shortcut="['S']"
                    @click="
                      () => {
                        sortCollection()
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="!hasNoTeamAccess"
                    ref="duplicateAction"
                    :icon="IconCopy"
                    :label="t('action.duplicate')"
                    :loading="duplicateCollectionLoading"
                    :shortcut="['D']"
                    @click="
                      () => {
                        ;(emit('duplicate-collection'),
                          collectionsType === 'my-collections' ? hide() : null)
                      }
                    "
                  />
                  <HoppSmartItem
                    v-if="!hasNoTeamAccess"
                    ref="exportAction"
                    :icon="IconDownload"
                    :label="t('export.collection')"
                    :shortcut="['X']"
                    :loading="exportLoading"
                    @click="
                      () => {
                        emit('export-data')
                        hide()
                      }
                    "
                  />
                  <HoppSmartItem
                    ref="propertiesAction"
                    :icon="IconSettings2"
                    :label="t('action.properties')"
                    :shortcut="['P']"
                    @click="
                      () => {
                        emit('edit-properties')
                        hide()
                      }
                    "
                  />

                  <HoppSmartItem
                    v-if="!hasNoTeamAccess"
                    ref="deleteAction"
                    :icon="IconTrash2"
                    :label="t('action.delete')"
                    :shortcut="['⌫']"
                    @click="
                      () => {
                        emit('remove-collection')
                        hide()
                      }
                    "
                  />
                </div>
              </template>
            </tippy>
          </span>
        </div>
      </div>
      <p
        v-if="props.data?.id && remoteFolderErrors.has(props.data.id)"
        role="alert"
        class="break-words px-4 pb-2 text-tiny text-red-400"
      >
        接口加载失败：{{ remoteFolderErrors.get(props.data.id) }}
      </p>
    </div>
    <div
      v-if="isLastItem"
      class="w-full transition"
      :class="[
        {
          'bg-accentDark': isLastItemReorderable,
          'h-1 ': isLastItem,
        },
      ]"
      @drop="updateLastItemOrder"
      @dragover.prevent="orderingLastItem = true"
      @dragleave="orderingLastItem = false"
      @dragend="resetDragState"
    ></div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from "@composables/i18n"
import { useDocumentationVisibility } from "~/composables/documentationVisibility"
import { useGqlWorkspaceVisibility } from "~/composables/gqlWorkspaceVisibility"
import { HoppCollection } from "@apirequest/data"
import {
  remoteFolderLoading,
  remoteFolderErrors,
  retryRemoteFolder,
  usesLazyRemoteCollections,
} from "~/helpers/remote-collections"
import { isRootRequestCollection } from "~/newstore/collections"
import { computed, ref, watch } from "vue"
import { useCollectionRowMenu } from "~/composables/collectionRowMenu"
import { useReadonlyStream } from "~/composables/stream"
import {
  changeCurrentReorderStatus,
  currentReorderingStatus$,
} from "~/newstore/reordering"
import IconCheckCircle from "~icons/lucide/check-circle"
import IconCopy from "~icons/lucide/copy"
import IconDownload from "~icons/lucide/download"
import IconEdit from "~icons/lucide/edit"
import IconTerminal from "~icons/lucide/terminal"
import IconFilePlus from "~icons/lucide/file-plus"
import IconFolder from "~icons/lucide/folder"
import IconFolderOpen from "~icons/lucide/folder-open"
import IconFolderPlus from "~icons/lucide/folder-plus"
import IconMoreVertical from "~icons/lucide/more-vertical"
import IconPlaySquare from "~icons/lucide/play-square"
import IconSettings2 from "~icons/lucide/settings-2"
import IconTrash2 from "~icons/lucide/trash-2"
import IconArrowUpDown from "~icons/lucide/arrow-up-down"
import IconBook from "~icons/lucide/book"
import IconGraphql from "~icons/hopp/graphql"
import { CurrentSortValuesService } from "~/services/current-sort.service"
import { useService } from "dioc/vue"
import { platform } from "~/platform"
import { invokeAction } from "~/helpers/actions"
import { DocumentationService } from "~/services/documentation.service"
import IconGlobe from "~icons/lucide/globe"
type CollectionType = "my-collections" | "team-collections"
type FolderType = "collection" | "folder"
const t = useI18n()
const props = withDefaults(
  defineProps<{
    id: string
    parentID?: string | null
    data: HoppCollection
    /**
     * Collection component can be used for both collections and folders.
     * folderType is used to determine which one it is.
     */
    collectionsType: CollectionType
    folderType: FolderType
    isOpen: boolean
    isSelected?: boolean | null
    exportLoading?: boolean
    hasNoTeamAccess?: boolean
    navigationOnly?: boolean
    collectionMoveLoading?: string[]
    isLastItem?: boolean
    duplicateCollectionLoading?: boolean
    teamLoadingCollections?: string[]
  }>(),
  {
    id: "",
    parentID: null,
    collectionsType: "my-collections",
    folderType: "collection",
    isOpen: false,
    isSelected: false,
    exportLoading: false,
    hasNoTeamAccess: false,
    isLastItem: false,
    duplicateCollectionLoading: false,
    collectionMoveLoading: () => [],
    teamLoadingCollections: () => [],
  }
)
const emit = defineEmits<{
  (event: "toggle-children"): void
  (event: "add-request"): void
  (event: "import-curl"): void
  (event: "add-gql-request"): void
  (event: "add-folder"): void
  (event: "run-collection"): void
  (event: "edit-collection"): void
  (event: "edit-properties"): void
  (event: "duplicate-collection"): void
  (event: "open-documentation"): void
  (event: "export-data"): void
  (event: "remove-collection"): void
  (event: "drop-event", payload: DataTransfer): void
  (event: "drag-event", payload: DataTransfer): void
  (event: "dragging", payload: boolean): void
  (event: "update-collection-order", payload: DataTransfer): void
  (event: "update-last-collection-order", payload: DataTransfer): void
  (event: "run-collection", collectionID: string): void
  (
    event: "sort-collections",
    payload: {
      collectionID: string
      sortOrder: "asc" | "desc"
      collectionRefID: string
    }
  ): void
}>()
const tippyActions = ref<HTMLDivElement | null>(null)
const requestAction = ref<HTMLButtonElement | null>(null)
const gqlRequestAction = ref<HTMLButtonElement | null>(null)
const folderAction = ref<HTMLButtonElement | null>(null)
const edit = ref<HTMLButtonElement | null>(null)
const duplicateAction = ref<HTMLButtonElement | null>(null)
const deleteAction = ref<HTMLButtonElement | null>(null)
const exportAction = ref<HTMLButtonElement | null>(null)
const { menuOpen, options, openMenu, closeMenu, toggleMenu } =
  useCollectionRowMenu()
const propertiesAction = ref<HTMLButtonElement | null>(null)
const runCollectionAction = ref<HTMLButtonElement | null>(null)
const sortAction = ref<HTMLButtonElement | null>(null)
const documentationAction = ref<HTMLButtonElement | null>(null)
const { isDocumentationVisible } = useDocumentationVisibility()
const { isGqlWorkspaceEnabled } = useGqlWorkspaceVisibility()
const unloaded = computed(
  () =>
    props.navigationOnly ||
    (props.data as HoppCollection & { __workbenchUnloaded?: boolean })
      ?.__workbenchUnloaded === true ||
    (usesLazyRemoteCollections() &&
      isRootRequestCollection(props.data as HoppCollection))
)
const dragging = ref(false)
const ordering = ref(false)
const orderingLastItem = ref(false)
const dropItemID = ref("")
/**
 * Determines if the collection/folder is sortable.
 * A collection/folder is sortable if it has more than one request or more than one child folder.
 * or one request and one child folder.
 */
const isChildrenSortable = computed(() => {
  if (!props.data) return false
  {
    const collection = props.data as HoppCollection
    const req = collection.requests.length
    const fol = collection.folders.length
    return req > 1 || fol > 1 || (req === 1 && fol === 1)
  }
})
const currentReorderingStatus = useReadonlyStream(currentReorderingStatus$, {
  type: "collection",
  id: "",
  parentID: "",
})
const currentSortValuesService = useService(CurrentSortValuesService)
const collectionRefID = computed(() => {
  return (props.data as HoppCollection)._ref_id
})
const currentSortOrder = ref<"asc" | "desc">(
  currentSortValuesService.getSortOption(collectionRefID.value ?? "personal")
    ?.sortOrder ?? "asc"
)
const isCollectionLoading = computed(() => {
  return props.teamLoadingCollections!.includes(props.id)
})
// Published Doc Status
const documentationService = useService(DocumentationService)
const publishedDocStatus = computed(() => {
  const collectionId =
    (props.data as HoppCollection).id ?? (props.data as HoppCollection)._ref_id
  return documentationService.getPublishedDocStatus(collectionId || "")
})
// Used to determine if the collection is being dragged to a different destination
// This is used to make the highlight effect work
watch(
  () => dragging.value,
  (val) => {
    if (val && notSameDestination.value && notSameParentDestination.value) {
      emit("dragging", true)
    } else {
      emit("dragging", false)
    }
  }
)
const collectionIcon = computed(() => {
  if (props.isSelected) return IconCheckCircle
  else if (!props.isOpen) return IconFolder
  else if (props.isOpen) return IconFolderOpen
  return IconFolder
})
const collectionName = computed(() => {
  if ((props.data as HoppCollection).name)
    return (props.data as HoppCollection).name
  return (props.data as HoppCollection).title
})
watch(
  () => [props.exportLoading, props.duplicateCollectionLoading],
  ([newExportLoadingVal, newDuplicateCollectionLoadingVal]) => {
    if (!newExportLoadingVal && !newDuplicateCollectionLoadingVal) {
      closeMenu()
    }
  }
)
const notSameParentDestination = computed(() => {
  return currentReorderingStatus.value.parentID !== props.id
})
const isRequestDragging = computed(() => {
  return currentReorderingStatus.value.type === "request"
})
const isSameParent = computed(() => {
  return currentReorderingStatus.value.parentID === props.parentID
})
const isReorderable = computed(() => {
  return (
    ordering.value &&
    notSameDestination.value &&
    !isRequestDragging.value &&
    isSameParent.value
  )
})
const isLastItemReorderable = computed(() => {
  return (
    orderingLastItem.value &&
    notSameDestination.value &&
    !isRequestDragging.value &&
    isSameParent.value
  )
})
const dragStart = ({ dataTransfer }: DragEvent) => {
  if (dataTransfer) {
    emit("drag-event", dataTransfer)
    dropItemID.value = dataTransfer.getData("collectionIndex")
    dragging.value = !dragging.value
    changeCurrentReorderStatus({
      type: "collection",
      id: props.id,
      parentID: props.parentID,
    })
  }
}
// Trigger the re-ordering event when a collection is dragged over another collection's top section
const handleDragOver = (e: DragEvent) => {
  dragging.value = true
  if (
    e.offsetY < 10 &&
    notSameDestination.value &&
    !isRequestDragging.value &&
    isSameParent.value
  ) {
    ordering.value = true
    dragging.value = false
    orderingLastItem.value = false
  } else if (
    e.offsetY > 18 &&
    notSameDestination.value &&
    !isRequestDragging.value &&
    isSameParent.value &&
    props.isLastItem
  ) {
    orderingLastItem.value = true
    dragging.value = false
    ordering.value = false
  } else {
    ordering.value = false
    orderingLastItem.value = false
  }
}
const handelDrop = (e: DragEvent) => {
  if (ordering.value) {
    orderUpdateCollectionEvent(e)
  } else if (orderingLastItem.value) {
    updateLastItemOrder(e)
  } else {
    notSameParentDestination.value ? dropEvent(e) : e.stopPropagation()
  }
}
const dropEvent = (e: DragEvent) => {
  if (e.dataTransfer) {
    e.stopPropagation()
    emit("drop-event", e.dataTransfer)
    resetDragState()
  }
}
const orderUpdateCollectionEvent = (e: DragEvent) => {
  if (!props.navigationOnly && e.dataTransfer) {
    e.stopPropagation()
    emit("update-collection-order", e.dataTransfer)
    resetDragState()
  }
}
const updateLastItemOrder = (e: DragEvent) => {
  if (!props.navigationOnly && e.dataTransfer) {
    e.stopPropagation()
    emit("update-last-collection-order", e.dataTransfer)
    resetDragState()
  }
}
const notSameDestination = computed(() => {
  return dropItemID.value !== props.id
})
const isCollLoading = computed(() => {
  const { collectionMoveLoading } = props
  if (
    collectionMoveLoading &&
    collectionMoveLoading.length > 0 &&
    props.data.id
  ) {
    return collectionMoveLoading.includes(props.data.id)
  }
  return false
})
const sortCollection = () => {
  currentSortOrder.value = currentSortOrder.value === "asc" ? "desc" : "asc"
  emit("sort-collections", {
    collectionID: props.id,
    sortOrder: currentSortOrder.value,
    collectionRefID: collectionRefID.value ?? "personal",
  })
}
const handleDocumentationAction = () => {
  const currentUser = platform.auth.getCurrentUser()
  if (!platform.localDesktop && !currentUser) {
    // 账号模式由服务端校验访问权限。
    invokeAction("workspace.reconnect")
    return
  }
  // User is authenticated, proceed with opening documentation
  emit("open-documentation")
}
const resetDragState = () => {
  dragging.value = false
  ordering.value = false
  orderingLastItem.value = false
}
</script>
