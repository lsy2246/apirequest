<template>
  <HoppSmartModal
    v-if="show"
    dialog
    :title="t('documentation.title')"
    :full-width-body="true"
    styles="!w-[calc(100%-2rem)] sm:max-w-6xl xl:max-w-7xl 2xl:max-w-[80vw]"
    @close="hideModal"
  >
    <template #body>
      <div class="w-full h-[80vh] overflow-hidden">
        <div class="flex h-full">
          <div class="flex min-w-0 flex-1">
            <CollectionsDocumentationPreview
              v-if="currentCollection"
              v-model:documentation-description="documentationDescription"
              :collection="currentCollection"
              :collection-i-d="collectionID"
              :path-or-i-d="pathOrID"
              :folder-path="folderPath"
              :request-index="requestIndex"
              :request-i-d="requestID"
              :team-i-d="teamID"
              :is-team-collection="isTeamCollection"
              :all-items="allItems"
              :show-all-documentation="showAllDocumentation"
              :is-processing-documentation="isProcessingDocumentation"
              :processing-progress="processingProgress"
              :is-external-loading="loadingState"
              :has-team-write-access="hasTeamWriteAccess"
              @close-modal="hideModal"
              @toggle-all-documentation="handleToggleAllDocumentation"
            />
            <CollectionsDocumentationRequestPreview
              v-else-if="request"
              v-model:documentation-description="documentationDescription"
              :request="request"
              :collection-i-d="collectionID"
              :path-or-i-d="pathOrID"
              :folder-path="folderPath"
              :request-index="requestIndex"
              :request-i-d="requestID"
              :team-i-d="teamID"
              class="p-4"
              @close-modal="hideModal"
            />
          </div>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex flex-wrap justify-between items-center gap-3 w-full">
        <span class="flex space-x-2">
          <HoppButtonPrimary
            v-if="hasTeamWriteAccess"
            :label="t('action.save')"
            :loading="isSavingDocumentation"
            :disabled="isSavingDocumentation"
            outline
            filled
            @click="saveDocumentation"
          />
          <HoppButtonSecondary
            :label="t('action.close')"
            outline
            filled
            @click="hideModal"
          />
        </span>

        <div class="flex flex-wrap gap-2 items-center">
          <HoppButtonSecondary
            v-if="currentCollection"
            :icon="isDocumentationProcessing ? IconLoader2 : IconFileText"
            :label="
              isDocumentationProcessing
                ? t('documentation.fetching_documentation')
                : collectionLoadError
                  ? t('action.retry')
                  : showAllDocumentation
                    ? t('documentation.hide_all_documentation')
                    : t('documentation.show_all_documentation')
            "
            :disabled="isDocumentationProcessing"
            filled
            outline
            @click="handleToggleAllDocumentation"
          />
          <span v-if="collectionLoadError" role="alert" class="text-xs text-red-500">
            {{ t("workbench.load_failed") }}
          </span>
        </div>
      </div>
    </template>
  </HoppSmartModal>

</template>

<script lang="ts" setup>
import { ref, computed, watch, nextTick, onUnmounted } from "vue"
import { useI18n } from "~/composables/i18n"
import { useToast } from "~/composables/toast"
import { useDocumentationWorker } from "~/composables/useDocumentationWorker"
import { useService } from "dioc/vue"
import {
  HoppCollection,
  HoppGQLRequest,
  HoppRESTRequest,
} from "@apirequest/data"
import {
  editRESTCollection,
  editRESTFolder,
  editRESTRequest,
  navigateToFolderWithIndexPath,
  restCollectionStore,
} from "~/newstore/collections"

import { HoppTabSaveContext } from "~/helpers/tab/document"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { DocumentationService } from "~/services/documentation.service"
import IconFileText from "~icons/lucide/file-text"
import IconLoader2 from "~icons/lucide/loader-2"
import { ensureRemoteCollection, ensureRemoteRequest, remoteCollectionLocation, remoteRequestLocation } from "~/helpers/remote-collections"
import { assertCollectionRequestLoaded, isCollectionRequestSummary } from "~/helpers/collection-summary"
const t = useI18n()
const toast = useToast()
const props = withDefaults(
  defineProps<{
    show?: boolean
    loadingState?: boolean
    hasTeamWriteAccess?: boolean
    collectionID?: string
    pathOrID: string | null
    collection?: HoppCollection | null
    folderPath?: string | null
    requestIndex?: number | null
    requestID?: string | null
    request?: HoppRESTRequest | HoppGQLRequest | null
    teamID?: string
    isTeamCollection?: boolean
  }>(),
  {
    show: false,
    loadingState: false,
    hasTeamWriteAccess: true,
    isTeamCollection: false,
    collectionID: "",
    collection: null,
    folderPath: null,
    requestIndex: null,
    requestID: null,
    request: null,
    teamID: undefined,
  }
)
const documentationService = useService(DocumentationService)
const restTabs = useService(WorkspaceTabsService)
/**
 * Mirrors a saved documentation description onto any open tabs of the request —
 * otherwise a tab keeps its pre-edit copy and its next save writes the stale
 * description back over the one just saved.
 */
const syncOpenRequestTabDescription = async (
  saveContext: HoppTabSaveContext,
  description: string
) => {
  const possibleTabs = restTabs.getTabsRefWithSaveContext(saveContext)
  for (const possibleTab of possibleTabs) {
    await restTabs.ensureTabLoaded(possibleTab.value.id)
    // Hold the document, not the tab ref — the ref's getter throws once the
    // tab is closed, and it's read again after a tick
    const tabDocument = possibleTab.value.document
    if (tabDocument.type !== "request" && tabDocument.type !== "gql-request")
      continue
    const wasDirty = tabDocument.isDirty
    tabDocument.request.description = description
    // The tab marks itself dirty on any request change; restore its prior state
    nextTick(() => {
      tabDocument.isDirty = wasDirty
    })
  }
}
const loadingFullDocumentation = ref(false)
const isSavingDocumentation = ref<boolean>(false)
const allItems = ref<Array<any>>([])
const showAllDocumentation = ref<boolean>(false)
const isDocumentationProcessing = computed(() => {
  return isProcessingDocumentation.value || loadingFullDocumentation.value
})
const {
  isProcessing: isProcessingDocumentation,
  progress: processingProgress,
  processDocumentation,
} = useDocumentationWorker()
const fullCollectionData = ref<HoppCollection | null>(null)
const collectionLoadError = ref(false)
let collectionLoadRevision = 0
function resetFullDocumentation() {
  collectionLoadRevision++
  fullCollectionData.value = null
  collectionLoadError.value = false
  loadingFullDocumentation.value = false
  allItems.value = []
  showAllDocumentation.value = false
}
watch(() => props.collection?.id ?? props.collection?._ref_id, resetFullDocumentation)
onUnmounted(() => { collectionLoadRevision++ })
const currentCollection = computed(() =>
  (showAllDocumentation.value ? fullCollectionData.value : null) ?? props.collection
)
const handleToggleAllDocumentation = async () => {
  if (showAllDocumentation.value) {
    resetFullDocumentation()
    return
  }
  const collection = props.collection
  if (!collection || loadingFullDocumentation.value) return
  const revision = ++collectionLoadRevision
  loadingFullDocumentation.value = true
  collectionLoadError.value = false
  try {
    const full = await ensureRemoteCollection(collection)
    if (revision !== collectionLoadRevision) return
    const items = await processDocumentation(full, props.pathOrID, props.isTeamCollection)
    if (revision !== collectionLoadRevision) return
    fullCollectionData.value = full
    allItems.value = items
    showAllDocumentation.value = true
  } catch {
    if (revision === collectionLoadRevision) collectionLoadError.value = true
  } finally {
    if (revision === collectionLoadRevision) loadingFullDocumentation.value = false
  }
}
// Reset fetched collection data when modal opens/closes
watch(
  () => props.show,
  (newVal) => {
    if (!newVal) {
      resetFullDocumentation()
      // Clear documentation service changes
      documentationService.clearAll()
    }
  },
  {
    immediate: true,
  }
)
// Ensure cleanup when component is unmounted
onUnmounted(() => {
  documentationService.clearAll()
})
const documentationDescription = ref<string>("")
watch(
  () => currentCollection.value,
  (newCollection) => {
    if (newCollection) {
      const id = newCollection.id ?? newCollection._ref_id
      documentationDescription.value =
        (id ? documentationService.getDocumentation("collection", id) : undefined) ??
        newCollection.description ?? ""
    } else if (props.request) {
      documentationDescription.value = props.request.description || ""
    } else {
      documentationDescription.value = ""
    }
  },
  { immediate: true }
)
const emit = defineEmits<{
  (e: "hide-modal"): void
  (e: "update:modelValue"): void
}>()
const saveDocumentation = async () => {
  if (!props.hasTeamWriteAccess) {
    toast.error(t("documentation.no_write_access"))
    return
  }
  if (isSavingDocumentation.value) return
  isSavingDocumentation.value = true
  try {
    const changedItems = documentationService.getChangedItems()
    if (!changedItems.length) {
      if (currentCollection.value && props.pathOrID) {
        saveCollectionDescription(currentCollection.value, documentationDescription.value)
      } else if (props.request) {
        await saveRequestDescription(props.request, documentationDescription.value)
      }
      toast.success(t("documentation.save_success"))
      return
    }

    let successCount = 0
    for (const item of changedItems) {
      try {
        if (item.type === "collection")
          saveCollectionDescription(item.collectionData, item.documentation)
        else
          await saveRequestDescription(item.requestData, item.documentation)
        successCount++
        if (documentationService.getDocumentation(item.type, item.id) === item.documentation)
          documentationService.removeItem(item.type, item.id)
      } catch (error) {
        console.error("Error saving documentation item:", error)
      }
    }
    const failureCount = changedItems.length - successCount
    if (!failureCount) toast.success(t("documentation.save_success"))
    else if (!successCount) toast.error(t("documentation.save_error"))
    else toast.success(t("documentation.saved_items_status", { success: successCount, failure: failureCount }))
  } catch (error) {
    console.error("Error saving documentation:", error)
    toast.error(t("documentation.save_error"))
  } finally {
    isSavingDocumentation.value = false
  }
}
function saveCollectionDescription(target: HoppCollection, description: string) {
  const location = remoteCollectionLocation(target)
  if (!location) throw Error(t("documentation.no_collection_data"))
  const { path, collection } = location
  // Keep the current folder metadata for synchronization without replacing its children.
  const metadata = {
    name: collection.name,
    _ref_id: collection._ref_id,
    auth: collection.auth,
    headers: collection.headers,
    variables: collection.variables,
    preRequestScript: collection.preRequestScript,
    testScript: collection.testScript,
    shareCaseVariables: collection.shareCaseVariables,
    description,
  }
  if (path.includes("/")) editRESTFolder(path, metadata)
  else editRESTCollection(Number(path), metadata)
}

type DocRequest = HoppRESTRequest | HoppGQLRequest
function getEditableRequest(target: DocRequest) {
  const location = remoteRequestLocation(target)
  if (!location) throw Error(t("documentation.no_documentation_found"))
  const { folderPath, requestIndex } = location
  const folder = navigateToFolderWithIndexPath(
    restCollectionStore.value.state,
    folderPath.split("/").map(Number)
  )
  const request = folder?.requests[requestIndex]
  if (!request) throw Error(t("documentation.no_documentation_found"))
  return { folderPath, requestIndex, request }
}
async function saveRequestDescription(target: DocRequest, description: string) {
  let location = getEditableRequest(target)
  if (isCollectionRequestSummary(location.request)) {
    await ensureRemoteRequest(location.request)
    location = getEditableRequest(target)
  }
  const { folderPath, requestIndex, request } = location
  assertCollectionRequestLoaded(request)
  editRESTRequest(folderPath, requestIndex, { ...request, description })
  await syncOpenRequestTabDescription(
    {
      originLocation: "user-collection",
      folderPath,
      requestIndex,
      requestRefID: request._ref_id ?? request.id,
    },
    description
  )
}
// Used to prevent accidental closing of the modal with unsaved changes
const closeAttempted = ref(false)
let closeTimeout: ReturnType<typeof setTimeout> | null = null
const hideModal = () => {
  if (documentationService.hasChanges.value && !closeAttempted.value) {
    // Get the number of unsaved changes
    const unsavedChangesLength = documentationService.getChangedItems().length
    closeAttempted.value = true
    toast.info(
      t("documentation.unsaved_changes", { count: unsavedChangesLength }),
      {
        action: {
          label: t("action.close"),
          onClick: (_, { dismiss }) => {
            dismiss()
            closeAttempted.value = false
            emit("hide-modal")
          },
        },
      }
    )
    if (closeTimeout) clearTimeout(closeTimeout)
    closeTimeout = setTimeout(() => {
      closeAttempted.value = false
    }, 3000)
    return
  }
  emit("hide-modal")
  closeAttempted.value = false
  if (closeTimeout) clearTimeout(closeTimeout)
}
</script>
