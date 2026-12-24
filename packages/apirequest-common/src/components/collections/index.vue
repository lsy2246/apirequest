<template>
  <div
    :class="{
      'rounded border border-divider': saveRequest,
      'bg-primaryDark':
        draggingToRoot && currentReorderingStatus.type !== 'request',
    }"
    class="collection-tree flex-1"
    @drop.prevent="!navigationCollections && dropToRoot($event)"
    @dragover.prevent="!navigationCollections && (draggingToRoot = true)"
    @dragend="draggingToRoot = false"
  >
    <div
      v-if="collectionsType.type === 'team-collections'"
      class="sticky z-10 flex flex-shrink-0 flex-col overflow-x-auto bg-primary border-b border-dividerLight"
      :class="{ 'rounded-t': saveRequest }"
      :style="
        saveRequest ? 'top: calc(-1 * var(--line-height-body))' : 'top: 0'
      "
    >
      <input
        v-model="filterTexts"
        type="search"
        autocomplete="off"
        class="flex w-full bg-transparent px-4 py-2 h-8"
        :placeholder="t('action.search')"
      />
    </div>
    <CollectionsMyCollections
      v-model:filter-text="filterTexts"
      :collections-type="collectionsType"
      :all-collections="navigationCollections ?? myCollections"
      :navigation-preview="!!navigationCollections"
      :save-request="saveRequest"
      :picked="picked"
      @run-collection="
        runCollectionHandler({
          type: 'my-collections',
          collectionID: $event.collection._ref_id,
          collectionIndex: $event.collectionIndex,
        })
      "
      @add-folder="addFolder"
      @add-request="addRequest"
      @import-curl="importCurlIntoFolder"
      @add-gql-request="addGqlRequest"
      @edit-request="withRequestDetails(editRequest)($event)"
      @edit-collection="editCollection"
      @edit-folder="editFolder"
      @edit-response="withRequestDetails(selectResponse)($event)"
      @drop-request="dropRequest"
      @drop-collection="dropCollection"
      @display-modal-add="displayModalAdd(true)"
      @duplicate-collection="duplicateCollection"
      @open-documentation="openDocumentation"
      @open-request-documentation="withRequestDetails(openRequestDocumentation)($event)"
      @duplicate-request="withRequestDetails(duplicateRequest)($event)"
      @duplicate-response="withRequestDetails(duplicateResponse)($event)"
      @edit-properties="editProperties"
      @export-data="exportData"
      @remove-collection="removeCollection"
      @remove-folder="removeFolder"
      @remove-request="removeRequest"
      @remove-response="withRequestDetails(removeResponse)($event)"
      @share-request="withRequestDetails(shareRequest)($event)"
      @add-example="withRequestDetails(addExample)($event)"
      @select="selectPicked"
      @select-response="withRequestDetails(selectResponse)($event)"
      @select-request="openCollectionRequest"
      @sort-collections="sortCollections"
      @update-request-order="updateRequestOrder"
      @update-collection-order="updateCollectionOrder"
    />

    <div
      class="py-15 hidden flex-1 flex-col items-center justify-center bg-primaryDark px-4 text-secondaryLight"
      :class="{
        '!flex': draggingToRoot && currentReorderingStatus.type !== 'request',
      }"
    >
      <icon-lucide-list-end class="svg-icons !h-8 !w-8" />
    </div>
    <CollectionsAdd
      :show="showModalAdd"
      :loading-state="modalLoadingState"
      @submit="addNewRootCollection"
      @hide-modal="displayModalAdd(false)"
    />
    <CollectionsAddRequest
      :show="showModalAddRequest"
      :loading-state="modalLoadingState"
      :request-type="requestTypeToAdd"
      @add-request="onAddRequest"
      @hide-modal="displayModalAddRequest(false)"
    />
    <HttpImportCurl
      v-if="showFolderCurlImport"
      :show="showFolderCurlImport"
      text=""
      :import-request="saveImportedCurl"
      @hide-modal="closeFolderCurlImport"
    />
    <CollectionsAddFolder
      :show="showModalAddFolder"
      :loading-state="modalLoadingState"
      @add-folder="onAddFolder"
      @hide-modal="displayModalAddFolder(false)"
    />
    <CollectionsEdit
      :show="showModalEditCollection"
      :editing-collection-name="editingCollectionName ?? ''"
      :loading-state="modalLoadingState"
      @hide-modal="displayModalEditCollection(false)"
      @submit="updateEditingCollection"
    />
    <CollectionsEditFolder
      :show="showModalEditFolder"
      :editing-folder-name="editingFolderName ?? ''"
      :loading-state="modalLoadingState"
      @submit="updateEditingFolder"
      @hide-modal="displayModalEditFolder(false)"
    />
    <CollectionsEditRequest
      v-model="editingRequestName"
      :show="showModalEditRequest"
      :request-context="editingRequest"
      :loading-state="modalLoadingState"
      @submit="updateEditingRequest"
      @hide-modal="displayModalEditRequest(false)"
    />
    <CollectionsExportFormatModal
      :show="showExportModal"
      :loading="exportLoading"
      @close="closeExportModal"
      @export-apirequest="onExportHopp"
      @export-openapi="onExportOpenAPI"
    />
    <HoppSmartConfirmModal
      :show="showConfirmModal"
      :title="confirmMessage || confirmModalTitle"
      :loading-state="modalLoadingState"
      @hide-modal="displayConfirmModal(false)"
      @resolve="resolveConfirmModal(confirmModalTitle)"
    />

    <CollectionsImportExport
      v-if="showModalImportExport"
      :collections-type="collectionsType"
      @hide-modal="displayModalImportExport(false)"
    />

    <CollectionsProperties
      v-model="collectionPropertiesModalActiveTab"
      :show="showModalEditProperties"
      :editing-properties="editingProperties"
      :show-details="
        collectionsType.type === 'team-collections' && hasTeamWriteAccess
      "
      :has-team-write-access="
        hasTeamWriteAccess || collectionsType.type === 'my-collections'
      "
      @hide-modal="displayModalEditProperties(false)"
      @set-collection-properties="setCollectionProperties"
    />
    <CollectionsDocumentation
      v-if="showModalDocumentation"
      :show="showModalDocumentation"
      :path-or-i-d="editingCollectionPath"
      :collection="editingCollection"
      :collection-i-d="editingCollectionID ?? undefined"
      :folder-path="editingFolderPath"
      :request-index="editingRequestIndex"
      :request-i-d="editingRequestID"
      :request="editingRequest"
      :is-team-collection="editingCollectionIsTeam"
      :team-i-d="
        collectionsType.type === 'team-collections'
          ? collectionsType.selectedTeam?.teamID
          : undefined
      "
      :has-team-write-access="
        hasTeamWriteAccess || collectionsType.type === 'my-collections'
      "
      @hide-modal="displayModalDocumentation(false)"
    />

    <!-- `selectedCollectionID` is guaranteed to be a string when `showCollectionsRunnerModal` is `true` -->
    <HttpTestRunnerModal
      v-if="showCollectionsRunnerModal && collectionRunnerData"
      :collection-runner-data="collectionRunnerData"
      @hide-modal="showCollectionsRunnerModal = false"
    />

  </div>
</template>

<script setup lang="ts">
import { openCollectionTab, type CollectionSelection } from "~/helpers/collection/open-tab"
import { useI18n } from "@composables/i18n"
import { useToast } from "@composables/toast"
import {
  buildRemoteCollectionTree,
  ensureRemoteRequest,
  ensureRemoteCollection,
  remoteNavigationPreview,
  remoteRequestLocation,
  rememberRemoteRequestFolder,
} from "~/helpers/remote-collections"
import { InitializationService } from "~/services/initialization.service"
import { generateUniqueRefId, getDefaultRESTRequest, HoppCollection, HoppGQLRequest, HoppRESTRequest, makeCollection } from "@apirequest/data"
import { getDefaultGQLRequest } from "@apirequest/data"
import { useService } from "dioc/vue"
import { stripJsonSerializedModulePrefix } from "@apirequest/js-sandbox/scripting"
import { pipe } from "fp-ts/function"
import * as A from "fp-ts/Array"
import * as O from "fp-ts/Option"
import { flow } from "fp-ts/function"
import yaml from "js-yaml"
import { cloneDeep, isEqual } from "lodash-es"
import { PropType, computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { useReadonlyStream } from "~/composables/stream"
import { defineActionHandler, invokeAction } from "~/helpers/actions"
import { deletionImpact } from "~/helpers/request-cases/deletion"
import { handleTokenValidation } from "~/helpers/handleTokenValidation"
import { getFoldersByPath, resolveSaveContextOnCollectionReorder, updateInheritedPropertiesForAffectedRequests, updateSaveContextForAffectedRequests } from "~/helpers/collection/collection"
import { getRequestsByPath, resolveSaveContextOnRequestReorder } from "~/helpers/collection/request"
import { stripRefIdReplacer } from "~/helpers/import-export/export"
import { hoppCollectionToOpenAPI } from "~/helpers/import-export/export/openapi"
import { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import { Picked } from "~/helpers/types/HoppPicked"
import { addRESTCollection, addRESTFolder, cascadeParentCollectionForProperties, duplicateRESTCollection, editRESTCollection, editRESTFolder, editRESTRequest, moveRESTFolder, moveRESTRequest, navigateToFolderWithIndexPath, removeRESTCollection, removeRESTFolder, removeRESTRequest, restCollectionStore, restCollections$, saveRESTRequestAs, updateRESTCollectionOrder, updateRESTRequestOrder, sortRESTCollection, sortRESTFolder } from "~/newstore/collections"
import { useLocalState } from "~/newstore/localstate"
import { currentReorderingStatus$ } from "~/newstore/reordering"
import { platform } from "~/platform"
import { PersistedOAuthConfig } from "~/services/oauth/oauth.service"
import { PersistenceService } from "~/services/persistence"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { WorkspaceService } from "~/services/workspace.service"
import { RESTOptionTabs } from "../http/RequestOptions.vue"
import { Collection as NodeCollection } from "./MyCollections.vue"
import { EditingProperties } from "./Properties.vue"
import type { CollectionRunnerData } from "../http/test/RunnerModal.vue"
import { SecretEnvironmentService } from "~/services/secret-environment.service"
import { CurrentValueService } from "~/services/current-environment-value.service"
import { CurrentSortValuesService } from "~/services/current-sort.service"
import { flushLocalStoresForCollectionTree, populateLocalStoresFromVariables, stripCollectionTreeForStore, stripClientLocalValuesForWire } from "~/helpers/clientLocalVariables"

const CollectionsDocumentation = defineAsyncComponent(
  () => import("./documentation/index.vue")
)
const HttpTestRunnerModal = defineAsyncComponent(
  () => import("../http/test/RunnerModal.vue")
)

const t = useI18n()
const toast = useToast()
const tabs = useService(WorkspaceTabsService)
const props = defineProps({
  saveRequest: {
    type: Boolean,
    default: false,
    required: false,
  },
  picked: {
    type: Object as PropType<Picked | null>,
    default: null,
    required: false,
  },
})
const emit = defineEmits<{
  (event: "select", payload: Picked | null): void

  (event: "update-collection-type", type: CollectionType["type"]): void
}>()
type CollectionType = {
  type: "my-collections"
  selectedTeam: undefined
}
const collectionsType = ref<CollectionType>({
  type: "my-collections",
  selectedTeam: undefined,
})
// Collection Data
const editingCollection = ref<HoppCollection | null>(null)
const editingCollectionIsTeam = ref<boolean>(false)
const editingCollectionName = ref<string | null>(null)
const editingCollectionIndex = ref<number | null>(null)
const editingCollectionID = ref<string | null>(null)
const editingCollectionPath = ref<string | null>(null)
const editingFolder = ref<HoppCollection | null>(null)
const editingFolderName = ref<string | null>(null)
const editingFolderPath = ref<string | null>(null)
const requestTypeToAdd = ref<"rest" | "gql">("rest")
const editingRequest = ref<HoppRESTRequest | HoppGQLRequest | null>(null)
const editingRequestName = ref("")
const editingRequestIndex = ref<number | null>(null)
const editingRequestID = ref<string | null>(null)
// The queued collection is held here so async export work can read it after
// the modal closes.
const showExportModal = ref(false)
const exportTargetCollection = ref<HoppCollection | null>(null)
const withRequestDetails = <T extends { request: HoppRESTRequest | HoppGQLRequest }>(handler: (payload: T) => unknown) =>
  async (payload: T) => {
    try {
      const request = await ensureRemoteRequest(payload.request)
      const location = remoteRequestLocation(request)
      await handler({
        ...payload, request,
        ...(location && "folderPath" in payload ? { folderPath: location.folderPath } : {}),
        ...(location && "requestIndex" in payload ? { requestIndex: String(location.requestIndex) } : {}),
      } as T)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("error.something_went_wrong"))
    }
  }
const editingProperties = ref<EditingProperties>({
  collection: null,
  isRootCollection: false,
  path: "",
  inheritedProperties: undefined,
})
const confirmModalTitle = ref<string | null>(null)
const filterTexts = ref("")
const currentUser = useReadonlyStream(
  platform.auth.getCurrentUserStream(),
  platform.auth.getCurrentUser()
)
const myCollections = useReadonlyStream(restCollections$, [], "deep")
const navigationCollections = computed(() =>
  !props.saveRequest && remoteNavigationPreview.value
    ? buildRemoteCollectionTree(remoteNavigationPreview.value)
    : undefined
)
const initialization = useService(InitializationService)
// Dragging
const draggingToRoot = ref(false)
const collectionMoveLoading = ref<string[]>([])
const requestMoveLoading = ref<string[]>([])
//collection variables current value and secret value
const secretEnvironmentService = useService(SecretEnvironmentService)
const currentEnvironmentValueService = useService(CurrentValueService)
// Sorting service to get and set sort options for collections and folders
const currentSortValuesService = useService(CurrentSortValuesService)
// TeamList-Adapter
const workspaceService = useService(WorkspaceService)
const REMEMBERED_TEAM_ID = useLocalState("REMEMBERED_TEAM_ID")
const persistenceService = useService(PersistenceService)
const collectionPropertiesModalActiveTab = ref<RESTOptionTabs>("headers")
onMounted(async () => {
  const localOAuthTempConfig =
    await persistenceService.getNullable<string>("oauth_temp_config")
  if (!localOAuthTempConfig) {
    return
  }
  const { context, token, refresh_token }: PersistedOAuthConfig =
    JSON.parse(localOAuthTempConfig)
  if (context?.type === "collection-properties") {
    // load the unsaved editing properties
    const unsavedCollectionPropertiesString =
      await persistenceService.getNullable<string>(
        "unsaved_collection_properties"
      )
    if (unsavedCollectionPropertiesString) {
      const unsavedCollectionProperties: EditingProperties = JSON.parse(
        unsavedCollectionPropertiesString
      )
      const auth = unsavedCollectionProperties.collection?.auth
      if (auth?.authType === "oauth-2") {
        const grantTypeInfo = auth.grantTypeInfo
        grantTypeInfo && (grantTypeInfo.token = token ?? "")
        if (refresh_token && grantTypeInfo.grantType === "AUTHORIZATION_CODE") {
          grantTypeInfo.refreshToken = refresh_token
        }
      }
      editingProperties.value = unsavedCollectionProperties
    }
    await persistenceService.remove("oauth_temp_config")
    collectionPropertiesModalActiveTab.value = "headers"
    showModalEditProperties.value = true
  }
})
const switchToMyCollections = () => {
  collectionsType.value.type = "my-collections"
  collectionsType.value.selectedTeam = undefined
}
const workspace = workspaceService.currentWorkspace
// Used to switch collection type and team when user switch workspace in the global workspace switcher
watch(
  workspace,
  (newWorkspace) => {
    {
      switchToMyCollections()
    }
  },
  {
    immediate: true,
  }
)
// Switch to my-collections and reset the team collection when user logout
watch(
  () => currentUser.value,
  (user) => {
    if (!user) {
      switchToMyCollections()
    }
  }
)
const currentReorderingStatus = useReadonlyStream(currentReorderingStatus$, {
  type: "collection",
  id: "",
  parentID: "",
})
const hasTeamWriteAccess = computed(() => {
  {
    return false
  }
})
const isSelected = ({
  collectionIndex,
  folderPath,
  requestIndex,
  collectionID,
  folderID,
  requestID,
}: {
  collectionIndex?: number | undefined
  folderPath?: string | undefined
  requestIndex?: number | undefined
  collectionID?: string | undefined
  folderID?: string | undefined
  requestID?: string | undefined
}) => {
  if (collectionIndex !== undefined) {
    return (
      props.picked &&
      props.picked.pickedType === "my-collection" &&
      props.picked.collectionIndex === collectionIndex
    )
  } else if (requestIndex !== undefined && folderPath !== undefined) {
    return (
      props.picked &&
      props.picked.pickedType === "my-request" &&
      props.picked.folderPath === folderPath &&
      props.picked.requestIndex === requestIndex
    )
  } else if (folderPath !== undefined) {
    return (
      props.picked &&
      props.picked.pickedType === "my-folder" &&
      props.picked.folderPath === folderPath
    )
  } else if (collectionID !== undefined) {
    return (
      props.picked &&
      props.picked.pickedType === "teams-collection" &&
      props.picked.collectionID === collectionID
    )
  } else if (requestID !== undefined) {
    return (
      props.picked &&
      props.picked.pickedType === "teams-request" &&
      props.picked.requestID === requestID
    )
  } else if (folderID !== undefined) {
    return (
      props.picked &&
      props.picked.pickedType === "teams-folder" &&
      props.picked.folderID === folderID
    )
  }
}
const modalLoadingState = ref(false)
const exportLoading = ref(false)
const duplicateRequestLoading = ref(false)
const duplicateCollectionLoading = ref(false)
const showModalAdd = ref(false)
const showModalAddRequest = ref(false)
const showModalAddFolder = ref(false)
const showModalEditCollection = ref(false)
const showModalEditFolder = ref(false)
const showModalEditRequest = ref(false)
const showModalImportExport = ref(false)
const showModalEditProperties = ref(false)
const showModalDocumentation = ref(false)
const showConfirmModal = ref(false)
const showCollectionsRunnerModal = ref(false)
const collectionRunnerData = ref<CollectionRunnerData | null>(null)
const displayModalAdd = (show: boolean) => {
  showModalAdd.value = show
  if (!show) resetSelectedData()
}
const displayModalAddRequest = (show: boolean) => {
  showModalAddRequest.value = show
  if (!show) resetSelectedData()
}
const displayModalAddFolder = (show: boolean) => {
  showModalAddFolder.value = show
  if (!show) resetSelectedData()
}
const displayModalEditCollection = (show: boolean) => {
  showModalEditCollection.value = show
  if (!show) resetSelectedData()
}
const displayModalEditFolder = (show: boolean) => {
  showModalEditFolder.value = show
  if (!show) resetSelectedData()
}
const displayModalEditRequest = (show: boolean) => {
  showModalEditRequest.value = show
  if (!show) resetSelectedData()
}
const displayModalImportExport = async (
  show: boolean,
  collectionType?: string
) => {
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
  }
  showModalImportExport.value = show
  if (!show) resetSelectedData()
}
const displayModalEditProperties = (show: boolean) => {
  showModalEditProperties.value = show
  if (!show) resetSelectedData()
}
const displayConfirmModal = (show: boolean) => {
  showConfirmModal.value = show
  if (!show) {
    pendingRemoval = undefined
    modalLoadingState.value = false
    resetSelectedData()
  }
}
const displayModalDocumentation = (show: boolean) => {
  showModalDocumentation.value = show
  if (!show) resetSelectedData()
}
let exportGeneration = 0
const closeExportModal = () => {
  // Bump so any in-flight export's `finally` no-ops instead of closing a
  // freshly-opened modal after this dismissal.
  exportGeneration++
  showExportModal.value = false
  exportTargetCollection.value = null
  exportLoading.value = false
}
const onExportHopp = async () => {
  const collection = exportTargetCollection.value
  if (!collection) return
  // `doExportHoppCollection` sets `exportLoading = true` on entry; the reset
  // is owned here via the generation-guarded `closeExportModal()` so a stale
  // in-flight export cannot re-enable buttons on a freshly-opened modal.
  // Same `exportGeneration` pattern as `doExportOpenAPI`.
  const thisGeneration = ++exportGeneration
  try {
    await doExportHoppCollection(collection)
  } finally {
    if (thisGeneration === exportGeneration) closeExportModal()
  }
}
const onExportOpenAPI = (format: "json" | "yaml") => {
  // Modal stays open through the export to keep the loading state visible;
  // doExportOpenAPI closes it when finished.
  doExportOpenAPI(format)
}
const addNewRootCollection = async (name: string) => {
  {
    modalLoadingState.value = true
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) {
      modalLoadingState.value = false
      return
    }
    addRESTCollection(
      makeCollection({
        name,
        folders: [],
        requests: [],
        headers: [],
        auth: {
          authType: "none",
          authActive: true,
        },
        variables: [],
        description: "",
        preRequestScript: "",
        testScript: "",
      })
    )
    platform.analytics?.logEvent({
      type: "HOPP_CREATE_COLLECTION",
      platform: "rest",
      workspaceType: "personal",
      isRootCollection: true,
    })
    modalLoadingState.value = false
    displayModalAdd(false)
  }
}
const addRequest = (payload: { path: string; folder: HoppCollection }) => {
  const { path, folder } = payload
  editingFolder.value = folder
  editingFolderPath.value = path
  requestTypeToAdd.value = "rest"
  displayModalAddRequest(true)
}
const addGqlRequest = (payload: { path: string; folder: HoppCollection }) => {
  const { path, folder } = payload
  editingFolder.value = folder
  editingFolderPath.value = path
  requestTypeToAdd.value = "gql"
  displayModalAddRequest(true)
}
const showFolderCurlImport = ref(false)
const closeFolderCurlImport = () => {
  showFolderCurlImport.value = false
  resetSelectedData()
}
const importCurlIntoFolder = (payload: {
  path: string
  folder: HoppCollection
}) => {
  editingFolder.value = payload.folder
  editingFolderPath.value = payload.path
  requestTypeToAdd.value = "rest"
  showFolderCurlImport.value = true
}
const saveImportedCurl = async (request: HoppRESTRequest) =>
  (await onAddRequest(request.name, request)) === true
const onAddRequest = async (
  requestName: string,
  imported?: HoppRESTRequest
) => {
  const isGqlRequest = requestTypeToAdd.value === "gql"
  const newRequest = isGqlRequest
    ? { ...getDefaultGQLRequest(), name: requestName }
    : { ...(imported ?? getDefaultRESTRequest()), name: requestName }
  const path = editingFolderPath.value
  if (!path) return
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const insertionIndex = saveRESTRequestAs(path, newRequest)
    if (isGqlRequest) {
      tabs.createNewTab({
        type: "gql-request",
        request: newRequest as HoppGQLRequest,
        isDirty: false,
        cursorPosition: 0,
        saveContext: {
          originLocation: "user-collection",
          folderPath: path,
          requestIndex: insertionIndex,
          requestRefID: (newRequest as HoppGQLRequest)._ref_id,
        },
        inheritedProperties: cascadeParentCollectionForProperties(path, "rest"),
      })
    } else {
      tabs.createNewTab({
        type: "request",
        request: newRequest as HoppRESTRequest,
        isDirty: false,
        saveContext: {
          originLocation: "user-collection",
          folderPath: path,
          requestIndex: insertionIndex,
          requestRefID: (newRequest as HoppRESTRequest)._ref_id,
        },
        inheritedProperties: cascadeParentCollectionForProperties(path, "rest"),
      })
    }
    platform.analytics?.logEvent({
      type: "HOPP_SAVE_REQUEST",
      workspaceType: "personal",
      createdNow: true,
      platform: isGqlRequest ? "gql" : "rest",
    })
    displayModalAddRequest(false)
    return true
  }
}
const addFolder = (payload: { path: string; folder: HoppCollection }) => {
  const { path, folder } = payload
  editingFolder.value = folder
  editingFolderPath.value = path
  displayModalAddFolder(true)
}
const onAddFolder = async (folderName: string) => {
  const path = editingFolderPath.value
  {
    if (!path) return
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    addRESTFolder(folderName, path)
    platform.analytics?.logEvent({
      type: "HOPP_CREATE_COLLECTION",
      workspaceType: "personal",
      isRootCollection: false,
      platform: "rest",
    })
    displayModalAddFolder(false)
  }
}
const editCollection = (payload: {
  collectionIndex: string
  collection: HoppCollection
}) => {
  const { collectionIndex, collection } = payload
  editingCollection.value = collection
  {
    editingCollectionIndex.value = parseInt(collectionIndex)
    editingCollectionName.value = (collection as HoppCollection).name
  }
  displayModalEditCollection(true)
}
const updateEditingCollection = async (newName: string) => {
  if (!editingCollection.value) return
  if (!newName) {
    toast.error(t("collection.invalid_name"))
    return
  }
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const collectionIndex = editingCollectionIndex.value
    if (collectionIndex === null) return
    const collectionUpdated = {
      ...editingCollection.value,
      name: newName,
    }
    editRESTCollection(
      collectionIndex,
      collectionUpdated as NodeCollection["data"]["data"]
    )
    displayModalEditCollection(false)
  }
}
const editFolder = (payload: {
  folderPath: string | undefined
  folder: HoppCollection
}) => {
  const { folderPath, folder } = payload
  editingFolder.value = folder
  if (collectionsType.value.type === "my-collections" && folderPath) {
    editingFolderPath.value = folderPath
    editingFolderName.value = (folder as HoppCollection).name
  } else {
    editingFolderName.value = (folder as HoppCollection).title
  }
  displayModalEditFolder(true)
}
const updateEditingFolder = async (newName: string) => {
  if (!editingFolder.value) return
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    if (!editingFolderPath.value) return
    editRESTFolder(editingFolderPath.value, {
      ...(editingFolder.value as HoppCollection),
      name: newName,
    })
    displayModalEditFolder(false)
  }
}
const duplicateCollection = async ({
  pathOrID,
  collectionSyncID,
}: {
  pathOrID: string
  collectionSyncID?: string
}) => {
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const collection = navigateToFolderWithIndexPath(myCollections.value, pathOrID.split("/").map(Number))
    if (collection) await ensureRemoteCollection(collection)
    duplicateRESTCollection(pathOrID, collectionSyncID)
  }
}
const editRequest = (payload: {
  folderPath: string | undefined
  requestIndex: string
  request: HoppRESTRequest | HoppGQLRequest
}) => {
  const { folderPath, requestIndex, request } = payload
  editingRequest.value = request
  editingRequestName.value = request.name ?? ""
  if (collectionsType.value.type === "my-collections" && folderPath) {
    editingFolderPath.value = folderPath
    editingRequestIndex.value = parseInt(requestIndex)
  } else {
    editingRequestID.value = requestIndex
  }
  displayModalEditRequest(true)
}
const updateEditingRequest = async (newName: string) => {
  const request = editingRequest.value
  if (!request) return
  const requestUpdated = {
    ...request,
    name: newName || request.name,
  }
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const folderPath = editingFolderPath.value
    const requestIndex = editingRequestIndex.value
    if (folderPath === null || requestIndex === null) return
    const possibleActiveTab = await tabs.getLoadedTabRefWithSaveContext({
      originLocation: "user-collection",
      requestIndex,
      folderPath,
    })
    editRESTRequest(folderPath, requestIndex, requestUpdated)
    if (
      possibleActiveTab &&
      (possibleActiveTab.value.document.type === "request" ||
        possibleActiveTab.value.document.type === "gql-request")
    ) {
      possibleActiveTab.value.document.request.name = requestUpdated.name
      nextTick(() => {
        possibleActiveTab.value.document.isDirty = false
      })
    }
    displayModalEditRequest(false)
  }
}
const duplicateRequest = async (payload: {
  folderPath: string
  request: HoppRESTRequest | HoppGQLRequest
}) => {
  const { folderPath, request } = payload
  if (!folderPath) return
  const { id: _, ...requestWithoutID } = request
  const cloned = cloneDeep(requestWithoutID)
  const newRequest = {
    ...cloned,
    _ref_id: generateUniqueRefId("req"),
    name: `${request.name} - ${t("action.duplicate")}`,
  } as HoppRESTRequest | HoppGQLRequest
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    saveRESTRequestAs(folderPath, newRequest)
    toast.success(t("request.duplicated"))
  }
}
const confirmMessage = ref("")
let previewSequence = 0
let deletionID: string | undefined
async function previewRemoval(kind: "collection" | "request", path: string, requestIndex?: number) {
  const folder = navigateToFolderWithIndexPath(restCollectionStore.value.state, path.split("/").map(Number))
  const item = requestIndex === undefined ? folder : folder?.requests[requestIndex]
  if (!item) return
  const id = item.id || item._ref_id
  const sequence = ++previewSequence
  deletionID = id
  confirmMessage.value = ""
  displayConfirmModal(true)
  if (!id) return
  modalLoadingState.value = true
  try {
    const impact = await deletionImpact({ kind, id })
    if (sequence !== previewSequence) return
    if (impact.cases || impact.plans)
      confirmMessage.value = confirmModalTitle.value + " " + t("workbench_schedule.delete_impact", { ...impact })
  } catch {
    if (sequence !== previewSequence) return
    displayConfirmModal(false)
    toast.error(t("workbench_schedule.impact_failed"))
  } finally {
    if (sequence === previewSequence) modalLoadingState.value = false
  }
}

async function removeTarget(kind: "collection" | "request", item: {id?: string; _ref_id?: string} | null | undefined, remove: () => void) {
  const id = item?.id || item?._ref_id
  if (!item || id !== deletionID) throw new Error("Deletion target changed")
  if (platform.localDesktop && id) {
    const { useWorkbenchRequestCases } = await import("~/composables/workbenchRequestCases")
    await useWorkbenchRequestCases().removeLocalTarget({ kind, id })
  } else remove()
}

const removeCollection = (id: string) => {
  editingCollectionIndex.value = parseInt(id)
  confirmModalTitle.value = `${t("confirm.remove_collection")}`
  void previewRemoval("collection", id)
}
const onRemoveCollection = async () => {
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const collectionIndex = editingCollectionIndex.value
    const collectionToRemove =
      collectionIndex || collectionIndex === 0
        ? navigateToFolderWithIndexPath(restCollectionStore.value.state, [
            collectionIndex,
          ])
        : undefined
    if (collectionIndex === null) return
    if (
      isSelected({
        collectionIndex,
      })
    ) {
      emit("select", null)
    }
    await removeTarget("collection", collectionToRemove, () =>
      removeRESTCollection(collectionIndex, collectionToRemove?.id)
    )
    resolveSaveContextOnCollectionReorder({
      lastIndex: collectionIndex,
      newIndex: -1,
      folderPath: "", // root folder
      length: myCollections.value.length,
    })
    toast.success(t("state.deleted"))
    displayConfirmModal(false)
    if (collectionToRemove) {
      flushLocalStoresForCollectionTree(collectionToRemove)
    }
  }
}
const removeFolder = (id: string) => {
  editingFolderPath.value = id
  confirmModalTitle.value = `${t("confirm.remove_folder")}`
  void previewRemoval("collection", id)
}
const onRemoveFolder = async () => {
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const folderPath = editingFolderPath.value
    if (!folderPath) return
    if (
      isSelected({
        folderPath,
      })
    ) {
      emit("select", null)
    }
    const folderToRemove = folderPath
      ? navigateToFolderWithIndexPath(
          restCollectionStore.value.state,
          folderPath.split("/").map((i) => parseInt(i))
        )
      : undefined
    await removeTarget("collection", folderToRemove, () =>
      removeRESTFolder(folderPath, folderToRemove?.id)
    )
    const parentFolder = folderPath.split("/").slice(0, -1).join("/") // remove last folder to get parent folder
    resolveSaveContextOnCollectionReorder({
      lastIndex: pathToLastIndex(folderPath),
      newIndex: -1,
      folderPath: parentFolder,
      length: getFoldersByPath(myCollections.value, parentFolder).length,
    })
    toast.success(t("state.deleted"))
    displayConfirmModal(false)
    if (folderToRemove) {
      flushLocalStoresForCollectionTree(folderToRemove)
    }
  }
}
const removeRequest = (payload: {
  folderPath: string | null
  requestIndex: string
}) => {
  const { folderPath, requestIndex } = payload
  if (collectionsType.value.type === "my-collections" && folderPath) {
    editingFolderPath.value = folderPath
    editingRequestIndex.value = parseInt(requestIndex)
  } else {
    editingRequestID.value = requestIndex
  }
  confirmModalTitle.value = `${t("confirm.remove_request")}`
  if (folderPath) void previewRemoval("request", folderPath, parseInt(requestIndex))
}
const onRemoveRequest = async () => {
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const folderPath = editingFolderPath.value
    const requestIndex = editingRequestIndex.value
    if (folderPath === null || requestIndex === null) return
    if (
      isSelected({
        folderPath,
        requestIndex,
      })
    ) {
      emit("select", null)
    }
    const possibleTab = await tabs.getLoadedTabRefWithSaveContext({
      originLocation: "user-collection",
      folderPath,
      requestIndex,
    })
    const requestToRemove = navigateToFolderWithIndexPath(
      restCollectionStore.value.state,
      folderPath.split("/").map((i) => parseInt(i))
    )?.requests[requestIndex]
    await removeTarget("request", requestToRemove, () =>
      removeRESTRequest(folderPath, requestIndex, requestToRemove?.id)
    )
    if (possibleTab) {
      const doc = possibleTab.value.document
      if (doc.type === "request") {
        doc.saveContext = null
        doc.isDirty = true
        doc.request.responses = {}
        doc.inheritedProperties = undefined
      } else if (doc.type === "gql-request") {
        doc.saveContext = null
        doc.isDirty = true
        doc.request.responses = {}
        doc.inheritedProperties = undefined
      }
    }
    // the same function is used to reorder requests since after removing, it's basically doing reorder
    resolveSaveContextOnRequestReorder({
      lastIndex: requestIndex,
      newIndex: -1,
      folderPath,
      length: getRequestsByPath(myCollections.value, folderPath).length,
    })
    toast.success(t("state.deleted"))
    displayConfirmModal(false)
  }
}
// The request is picked in the save request as modal
const selectPicked = (payload: Picked | null) => {
  emit("select", payload)
}
let openingRequest = 0
onBeforeUnmount(() => { openingRequest++ })
const openCollectionRequest = async (selection: CollectionSelection) => {
  const sequence = ++openingRequest
  try {
    const request = await ensureRemoteRequest(
      selection.request,
      navigationCollections.value ? () => initialization.waitForWorkspace() : undefined
    )
    if (sequence !== openingRequest) return
    const location = remoteRequestLocation(request)
    openCollectionTab(tabs, {
      ...selection,
      request,
      folderPath: location?.folderPath ?? selection.folderPath,
      requestIndex: String(location?.requestIndex ?? selection.requestIndex),
    })
    if (!props.saveRequest && request.id) rememberRemoteRequestFolder(request.id)
  } catch (error) {
    if (sequence === openingRequest)
      toast.error(error instanceof Error ? error.message : t("error.something_went_wrong"))
  }
}
// 目录和设计共用同一个请求标签，保留当前未保存的编辑。
type ExampleSelection = CollectionSelection & { responseName: string }
let pendingRemoval: ExampleSelection | undefined
function removeResponse(payload: ExampleSelection) {
  pendingRemoval = payload
  confirmModalTitle.value = t("confirm.remove_response")
  displayConfirmModal(true)
}
function duplicateResponse(payload: ExampleSelection) {
  return selectResponse(payload, "copy")
}
function addExample(payload: CollectionSelection) {
  return selectResponse({...payload, responseName:""}, "add")
}
async function selectResponse(payload: ExampleSelection, action?: "add"|"copy"|"remove") {
  const { request, responseName } = payload
  openCollectionTab(tabs, payload)
  const active = tabs.currentActiveTab.value
  if (!active) return
  await tabs.ensureTabLoaded(active.id)
  if (tabs.currentActiveTab.value?.id !== active.id) return
  const doc = tabs.currentActiveTab.value.document
  if (doc.type !== "request" && doc.type !== "gql-request") return
  doc.requestModePreference = "design"
  if (action === "add") {
    doc.exampleIntent = {action}
    return
  }
  const sample = request.responses[responseName]
  const key = sample?.exampleID
    ? Object.keys(doc.request.responses).find(k => doc.request.responses[k].exampleID === sample.exampleID)
    : responseName
  if (key && Object.hasOwn(doc.request.responses, key)) doc.exampleIntent = action ? {action,key} : key
}
/**
 * Used to get the index of the request from the path
 * @param path The path of the request
 * @returns The index of the request
 */
const pathToLastIndex = (path: string) => {
  const pathArr = path.split("/")
  return parseInt(pathArr[pathArr.length - 1])
}
/**
 * This function is called when the user drops the request inside a collection
 * @param payload Object that contains the folder path, request index and the destination collection index
 */
const dropRequest = async (payload: {
  folderPath?: string | undefined
  requestIndex: string
  destinationCollectionIndex: string
  destinationParentPath?: string
  requestRefID?: string
}) => {
  const { folderPath, requestIndex, destinationCollectionIndex, requestRefID } = payload
  if (!requestIndex || !destinationCollectionIndex || !folderPath) return
  if (!(await handleTokenValidation())) return
  const index = pathToLastIndex(requestIndex)
  const source = navigateToFolderWithIndexPath(myCollections.value, folderPath.split("/").map(Number))
  const request = source?.requests[index]
  if (!request || (requestRefID && requestRefID !== request._ref_id && requestRefID !== request.id)) return
  moveRESTRequest(folderPath, index, destinationCollectionIndex)
  toast.success(t("request.moved"))
  draggingToRoot.value = false
}
/**
 * @param path The path of the collection or request
 * @returns The index of the collection or request
 */
const pathToIndex = (path: string) => {
  const pathArr = path.split("/")
  return pathArr
}
/**
 * Used to check if the collection exist as the parent of the childrens
 * @param collectionIndexDragged The index of the collection dragged
 * @param destinationCollectionIndex The index of the destination collection
 * @returns True if the collection exist as the parent of the childrens
 */
const checkIfCollectionIsAParentOfTheChildren = (
  collectionIndexDragged: string,
  destinationCollectionIndex: string
) => {
  const collectionDraggedPath = pathToIndex(collectionIndexDragged)
  const destinationCollectionPath = pathToIndex(destinationCollectionIndex)
  if (collectionDraggedPath.length < destinationCollectionPath.length) {
    const slicedDestinationCollectionPath = destinationCollectionPath.slice(
      0,
      collectionDraggedPath.length
    )
    if (isEqual(slicedDestinationCollectionPath, collectionDraggedPath)) {
      return true
    }
    return false
  }
  return false
}
const isMoveToSameLocation = (
  draggedItemPath: string,
  destinationPath: string
) => {
  const draggedItemPathArr = pathToIndex(draggedItemPath)
  const destinationPathArr = pathToIndex(destinationPath)
  if (draggedItemPathArr.length > 0) {
    const draggedItemParentPathArr = draggedItemPathArr.slice(
      0,
      draggedItemPathArr.length - 1
    )
    if (isEqual(draggedItemParentPathArr, destinationPathArr)) {
      return true
    }
    return false
  }
}
/**
 * This function is called when the user moves the collection
 * to a different collection or folder
 * @param payload - object containing the collection index dragged and the destination collection index
 */
const dropCollection = async (payload: {
  collectionIndexDragged: string
  destinationCollectionIndex: string
  destinationParentPath?: string
  currentParentIndex?: string
}) => {
  const {
    collectionIndexDragged,
    destinationCollectionIndex,
    destinationParentPath,
    currentParentIndex,
  } = payload
  if (!collectionIndexDragged || !destinationCollectionIndex) return
  if (collectionIndexDragged === destinationCollectionIndex) return
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    if (
      checkIfCollectionIsAParentOfTheChildren(
        collectionIndexDragged,
        destinationCollectionIndex
      )
    ) {
      toast.error(`${t("team.parent_coll_move")}`)
      return
    }
    //check if the collection is being moved to its own parent
    if (
      isMoveToSameLocation(collectionIndexDragged, destinationCollectionIndex)
    ) {
      return
    }
    const parentFolder = collectionIndexDragged
      .split("/")
      .slice(0, -1)
      .join("/") // remove last folder to get parent folder
    const totalFoldersOfDestinationCollection =
      getFoldersByPath(myCollections.value, destinationCollectionIndex).length -
      (parentFolder === destinationCollectionIndex ? 1 : 0)
    moveRESTFolder(collectionIndexDragged, destinationCollectionIndex)
    resolveSaveContextOnCollectionReorder(
      {
        lastIndex: pathToLastIndex(collectionIndexDragged),
        newIndex: -1,
        folderPath: parentFolder,
        length: getFoldersByPath(myCollections.value, parentFolder).length,
      },
      "drop"
    )
    const newCollectionPath = `${destinationCollectionIndex}/${totalFoldersOfDestinationCollection}`
    updateSaveContextForAffectedRequests(
      collectionIndexDragged,
      newCollectionPath
    )
    updateInheritedPropertiesForAffectedRequests(newCollectionPath, "rest")
    draggingToRoot.value = false
    toast.success(`${t("collection.moved")}`)
  }
}
/**
 * Checks if the collection is already in the root
 * @param id - path of the collection, null if it's in the root
 * @returns boolean - true if the collection is already in the root
 */
const isAlreadyInRoot = (id: string | null) => {
  // If there is no id, it means the collection is in the root
  if (!id) return true
  const indexPath = pathToIndex(id)
  return indexPath.length === 1
}
/**
 * This function is called when the user drops the collection
 * to the root
 * @param payload - object containing the collection index dragged
 */
const dropToRoot = async ({ dataTransfer }: DragEvent) => {
  if (dataTransfer) {
    const collectionIndexDragged = dataTransfer.getData("collectionIndex")
    const parentIndex = dataTransfer.getData("parentIndex")
    if (!collectionIndexDragged) return
    {
      const isValidToken = await handleTokenValidation()
      if (!isValidToken) return
      // check if the collection is already in the root
      if (isAlreadyInRoot(collectionIndexDragged)) {
        toast.error(`${t("collection.invalid_root_move")}`)
      } else {
        moveRESTFolder(collectionIndexDragged, null)
        toast.success(`${t("collection.moved")}`)
        const rootLength = myCollections.value.length
        updateSaveContextForAffectedRequests(
          collectionIndexDragged,
          `${rootLength - 1}`
        )
        updateInheritedPropertiesForAffectedRequests(
          `${rootLength - 1}`,
          "rest"
        )
      }
      draggingToRoot.value = false
    }
  }
}
/**
 * Used to check if the request/collection is being moved to the same parent since reorder is only allowed within the same parent
 * @param draggedItem - path index of the dragged request
 * @param destinationItem - path index of the destination request
 * @param destinationCollectionIndex -  index of the destination collection
 * @returns boolean - true if the request is being moved to the same parent
 */
const isSameSameParent = (
  draggedItemPath: string,
  destinationItemPath: string | null,
  destinationCollectionIndex: string | null
) => {
  const draggedItemIndex = pathToIndex(draggedItemPath)
  // if the destinationItemPath and destinationCollectionIndex is null, it means the request is being moved to the root
  if (destinationItemPath === null && destinationCollectionIndex === null) {
    return draggedItemIndex.length === 1
  } else if (
    destinationItemPath === null &&
    destinationCollectionIndex !== null &&
    draggedItemIndex.length === 1
  ) {
    return draggedItemIndex[0] === destinationCollectionIndex
  } else if (
    destinationItemPath === null &&
    draggedItemIndex.length !== 1 &&
    destinationCollectionIndex !== null
  ) {
    const dragedItemParent = draggedItemIndex.slice(0, -1)
    return dragedItemParent.join("/") === destinationCollectionIndex
  }
  if (destinationItemPath === null) return false
  const destinationItemIndex = pathToIndex(destinationItemPath)
  // length of 1 means the request is in the root
  if (draggedItemIndex.length === 1 && destinationItemIndex.length === 1) {
    return true
  } else if (draggedItemIndex.length === destinationItemIndex.length) {
    const dragedItemParent = draggedItemIndex.slice(0, -1)
    const destinationItemParent = destinationItemIndex.slice(0, -1)
    if (isEqual(dragedItemParent, destinationItemParent)) {
      return true
    }
    return false
  }
  return false
}
/**
 * This function is called when the user updates the request order in a collection
 * @param payload - object containing the request index dragged and the destination request index
 *  with the destination collection index
 */
const updateRequestOrder = async (payload: {
  dragedRequestIndex: string
  destinationRequestIndex: string | null
  destinationCollectionIndex: string
}) => {
  const {
    dragedRequestIndex,
    destinationRequestIndex,
    destinationCollectionIndex,
  } = payload
  if (!dragedRequestIndex || !destinationCollectionIndex) return
  if (dragedRequestIndex === destinationRequestIndex) return
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    if (
      !isSameSameParent(
        dragedRequestIndex,
        destinationRequestIndex,
        destinationCollectionIndex
      )
    ) {
      toast.error(`${t("collection.different_parent")}`)
    } else {
      updateRESTRequestOrder(
        pathToLastIndex(dragedRequestIndex),
        destinationRequestIndex
          ? pathToLastIndex(destinationRequestIndex)
          : null,
        destinationCollectionIndex
      )
      toast.success(`${t("request.order_changed")}`)
    }
  }
}
/**
 * This function is called when the user updates the collection or folder order
 * @param payload - object containing the collection index dragged and the destination collection index
 */
const updateCollectionOrder = async (payload: {
  dragedCollectionIndex: string
  destinationCollection: {
    destinationCollectionIndex: string | null
    destinationCollectionParentIndex: string | null
  }
}) => {
  const { dragedCollectionIndex, destinationCollection } = payload
  const { destinationCollectionIndex, destinationCollectionParentIndex } =
    destinationCollection
  if (!dragedCollectionIndex) return
  if (dragedCollectionIndex === destinationCollectionIndex) return
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    if (
      !isSameSameParent(
        dragedCollectionIndex,
        destinationCollectionIndex,
        destinationCollectionParentIndex
      )
    ) {
      toast.error(`${t("collection.different_parent")}`)
    } else {
      updateRESTCollectionOrder(
        dragedCollectionIndex,
        destinationCollectionIndex
      )
      resolveSaveContextOnCollectionReorder({
        lastIndex: pathToLastIndex(dragedCollectionIndex),
        newIndex: pathToLastIndex(
          destinationCollectionIndex ? destinationCollectionIndex : ""
        ),
        folderPath: dragedCollectionIndex.split("/").slice(0, -1).join("/"),
      })
      toast.success(`${t("collection.order_changed")}`)
    }
  }
}
// Import - Export Collection functions
/**
 * Create a downloadable file from a collection and prompts the user to download it.
 * @param collectionJSON - JSON string of the collection
 * @param name - Name of the collection set as the file name
 */
const initializeDownloadCollection = async (
  collectionJSON: string,
  name: string | null
) => {
  const result = await platform.kernelIO.saveFileWithDialog({
    data: collectionJSON,
    contentType: "application/json",
    suggestedFilename: `${name ?? "collection"}.json`,
    filters: [
      {
        name: "apirequest Collection JSON file",
        extensions: ["json"],
      },
    ],
  })
  if (result.type === "unknown" || result.type === "saved") {
    toast.success(t("state.download_started").toString())
    platform.analytics?.logEvent({
      type: "HOPP_EXPORT_COLLECTION",
      exporter: "json",
      platform: "rest",
    })
  }
}
/**
 * Entry point from the collection context menu. Opens the format-chooser
 * modal so the user can pick between APIRequest JSON and OpenAPI 3.1.
 */
const exportData = (collection: HoppCollection) => {
  exportTargetCollection.value = collection
  showExportModal.value = true
}
/**
 * Native APIRequest JSON export (the original behavior of `exportData`).
 */
const doExportHoppCollection = async (collection: HoppCollection) => {
  // Strip `export {};\n` from `testScript` and `preRequestScript` fields, and
  // strip `_ref_id` / secret variable values via `stripCollectionTreeForStore`
  // so neither leaks into the exported file.
  const stringifyForExport = (coll: HoppCollection): string =>
    stripJsonSerializedModulePrefix(
      JSON.stringify(stripCollectionTreeForStore(coll), stripRefIdReplacer, 2)
    )
  exportLoading.value = true
  try {
    {
      const hoppColl = await ensureRemoteCollection(collection)
      await initializeDownloadCollection(
        stringifyForExport(hoppColl),
        hoppColl.name
      )
      return
    }
  } catch {
    toast.error(t("error.something_went_wrong"))
  }
}
const doExportOpenAPI = async (format: "json" | "yaml") => {
  const collection = exportTargetCollection.value
  if (!collection) return
  const thisGeneration = ++exportGeneration
  const saveOpenAPIDoc = async (
    openAPIDoc: Record<string, unknown>,
    name: string
  ) => {
    const isYaml = format === "yaml"
    let data: string
    try {
      data = isYaml
        ? yaml.dump(openAPIDoc)
        : JSON.stringify(openAPIDoc, null, 2)
    } catch {
      toast.error(t("error.something_went_wrong"))
      return
    }
    const contentType = isYaml ? "application/x-yaml" : "application/json"
    const extension = isYaml ? "yaml" : "json"
    // `saveFileWithDialog` returns a discriminated SaveFileResponse and does
    // not throw — checking `result.type` is the only correct way to know if
    // the user actually saved or cancelled.
    const result = await platform.kernelIO.saveFileWithDialog({
      data,
      contentType,
      suggestedFilename: `${name}-openapi.${extension}`,
      filters: [
        {
          name: `OpenAPI ${extension.toUpperCase()} file`,
          extensions: [extension],
        },
      ],
    })
    if (result.type === "saved" || result.type === "unknown") {
      toast.success(t("state.download_started").toString())
      platform.analytics?.logEvent({
        type: "HOPP_EXPORT_COLLECTION",
        exporter: "openapi",
        platform: "rest",
      })
    }
  }
  exportLoading.value = true
  {
    try {
      // Chooser modal warns about lossiness upfront; per-export warnings would
      // be redundant.
      const { doc: openAPIDoc } = hoppCollectionToOpenAPI(
        await ensureRemoteCollection(collection)
      )
      const name = (collection as HoppCollection).name
      await saveOpenAPIDoc(openAPIDoc, name)
    } catch {
      toast.error(t("error.something_went_wrong"))
    } finally {
      if (thisGeneration === exportGeneration) closeExportModal()
    }
  }
}
const shareRequest = ({
  request,
}: {
  request: HoppRESTRequest | HoppGQLRequest
}) => {
  if (platform.localDesktop || currentUser.value) {
    // opens the share request modal
    invokeAction("share.request", {
      request,
    })
  } else {
    invokeAction("workspace.reconnect")
  }
}
/**
 * Used to get the current value of a variable
 * It checks if the variable is a secret or not and returns the value accordingly.
 * @param isSecret If the variable is a secret
 * @param varIndex The index of the variable in the collection
 * @param collectionID The ID of the collection
 * @returns The current value of the variable, either from the secret environment or the current environment service
 */
const getCurrentValue = (
  isSecret: boolean,
  varIndex: number,
  collectionID: string
) => {
  if (isSecret) {
    return secretEnvironmentService.getSecretEnvironmentVariable(
      collectionID,
      varIndex
    )?.value
  }
  return currentEnvironmentValueService.getEnvironmentVariable(
    collectionID,
    varIndex
  )?.currentValue
}
/**
 * Restore both `initialValue` and `currentValue` for a secret variable from
 * the local secret store. Both fields are blanked at the wire boundary
 * before the variable is sent to the backend, so when the user reopens the
 * Properties modal we re-populate from `secretEnvironmentService`.
 * Returns null for non-secret variables (callers fall back to existing
 * current-value lookup) or when the slot has no entry in the secret store.
 */
const getSecretValues = (
  isSecret: boolean,
  varIndex: number,
  collectionID: string
): {
  value: string
  initialValue: string
} | null => {
  if (!isSecret) return null
  return secretEnvironmentService.getSecretEnvironmentVariableValue(
    collectionID,
    varIndex
  )
}
const editProperties = async (payload: {
  collectionIndex: string
  collection: HoppCollection
}) => {
  const { collection, collectionIndex } = payload
  const collectionId = collection.id ?? collectionIndex.split("/").pop()
  const pathIndexes = collectionIndex.split("/").map(Number)
  const inheritedShareCaseVariables = pathIndexes
    .slice(0, -1)
    .some((_, index) =>
      navigateToFolderWithIndexPath(
        restCollectionStore.value.state,
        pathIndexes.slice(0, index + 1)
      )?.shareCaseVariables === true
    )
  {
    const isValidToken = await handleTokenValidation()
    if (!isValidToken) return
    const parentIndex = collectionIndex.split("/").slice(0, -1).join("/") // remove last folder to get parent folder
    let inheritedProperties: HoppInheritedProperty = {
      auth: {
        parentID: "",
        parentName: "",
        inheritedAuth: {
          authType: "inherit",
          authActive: true,
        },
      },
      headers: [],
      variables: [],
      scripts: [],
    }
    if (parentIndex) {
      inheritedProperties = cascadeParentCollectionForProperties(
        parentIndex,
        "rest"
      )
    }
    const storeID = (collection as HoppCollection)._ref_id ?? collectionId!
    const collectionVariables = pipe(
      (collection as HoppCollection).variables ?? [],
      A.mapWithIndex((index, e) => {
        const stored = getSecretValues(e.secret, index, storeID)
        return {
          ...e,
          currentValue:
            stored?.value ??
            getCurrentValue(e.secret, index, storeID) ??
            e.currentValue,
          initialValue: stored?.initialValue ?? e.initialValue,
          secret: false,
        }
      })
    )
    editingProperties.value = {
      collection: {
        ...collection,
        variables: collectionVariables,
      } as Partial<HoppCollection>,
      isRootCollection: isAlreadyInRoot(collectionIndex),
      inheritedShareCaseVariables,
      path: collectionIndex,
      inheritedProperties,
      // Persist the exact key secrets/current values were read under, so the
      // properties modal resolves them without re-deriving (and diverging from)
      // this keying.
      collectionStoreKey: storeID,
    }
  }
  displayModalEditProperties(true)
}
const setCollectionProperties = (newCollection: {
  collection: Partial<HoppCollection> | null
  isRootCollection: boolean
  path: string
}) => {
  const { collection, path, isRootCollection } = newCollection
  if (!collection) return
  // We default to using collection.id but during the callback to our application, collection.id is not being preserved.
  // Since path is being preserved, we extract the collectionId from path instead
  const collectionId = collection.id ?? path.split("/").pop()
  // 编辑器与同步使用同一个目录标识，避免保存后当前值丢失。
  if (collection.variables) {
    const filteredVariables = pipe(
      collection.variables,
      A.filterMap(
        flow(
          O.fromPredicate((e) => e.key !== ""),
          O.map((e) => e)
        )
      )
    )
    const storeKey = collection._ref_id ?? collectionId!
    populateLocalStoresFromVariables(storeKey, filteredVariables)
    collection.variables = stripClientLocalValuesForWire(filteredVariables)
  }
  {
    if (isRootCollection) {
      editRESTCollection(parseInt(path), collection)
    } else {
      editRESTFolder(path, collection)
    }
    nextTick(() => {
      updateInheritedPropertiesForAffectedRequests(path, "rest")
    })
    toast.success(t("collection.properties_updated"))
  }
  displayModalEditProperties(false)
}
const runCollectionHandler = (
  payload: CollectionRunnerData & {
    path?: string
  }
) => {
  {
    collectionRunnerData.value = {
      type: "my-collections",
      collectionID: payload.collectionID,
    }
  }
  showCollectionsRunnerModal.value = true
}
const sortCollections = (payload: {
  collectionID: string | null
  sortOrder: "asc" | "desc"
  collectionRefID: string
}) => {
  const { collectionID, sortOrder, collectionRefID } = payload
  {
    const collectionIndex = collectionID ? parseInt(collectionID) : null
    if (isAlreadyInRoot(collectionID)) {
      sortRESTCollection(collectionIndex, sortOrder)
      toast.success(t("collection.sorted"))
    } else {
      if (!collectionID) return
      sortRESTFolder(collectionID, sortOrder)
      toast.success(t("folder.sorted"))
    }
  }
  // Set the sort option in the service to persist the sort option
  // when the user navigates away and comes back
  currentSortValuesService.setSortOption(collectionRefID, {
    sortBy: "name",
    sortOrder,
  })
}
const openDocumentation = ({
  pathOrID,
  collection,
}: {
  pathOrID: string
  collection: HoppCollection
}) => {
  editingCollectionPath.value = pathOrID
  editingCollection.value = collection
  editingCollectionIsTeam.value =
    collectionsType.value.type === "team-collections"
  editingCollectionID.value =
    (collection as HoppCollection).id ??
    (collection as HoppCollection)._ref_id ??
    null
  displayModalDocumentation(true)
}
const openRequestDocumentation = ({
  folderPath,
  requestIndex,
  request,
}: {
  folderPath: string
  requestIndex: string
  request: HoppRESTRequest
}) => {
  editingRequest.value = request
  editingFolderPath.value = folderPath
  editingRequestIndex.value = parseInt(requestIndex)
  editingRequestID.value = requestIndex
  editingCollectionID.value = folderPath.split("/").at(-1) ?? null
  editingCollectionIsTeam.value =
    collectionsType.value.type === "team-collections"
  displayModalDocumentation(true)
}
const resolveConfirmModal = async (title: string | null) => {
  if (modalLoadingState.value) return
  modalLoadingState.value = true
  try {
    if (title === t("confirm.remove_collection")) await onRemoveCollection()
    else if (title === t("confirm.remove_request")) await onRemoveRequest()
    else if (title === t("confirm.remove_folder")) await onRemoveFolder()
    else if (title === t("confirm.remove_response") && pendingRemoval) {
      const payload = pendingRemoval
      displayConfirmModal(false)
      await selectResponse(payload, "remove")
    }
  } catch {
    toast.error(t("error.something_went_wrong"))
    displayConfirmModal(false)
  } finally {
    modalLoadingState.value = false
  }
}
const resetSelectedData = () => {
  editingCollection.value = null
  editingCollectionIndex.value = null
  editingCollectionID.value = null
  editingFolder.value = null
  editingFolderPath.value = null
  editingRequest.value = null
  editingRequestIndex.value = null
  editingRequestID.value = null
  confirmModalTitle.value = null
  confirmMessage.value = ""
  previewSequence++
}
defineActionHandler("collection.new", () => {
  displayModalAdd(true)
})
defineActionHandler("modals.collection.import", () => {
  displayModalImportExport(true)
})
</script>

<style scoped>
/* 目录工具栏只需避开本面板内的搜索框，不再沿用旧请求地址栏的偏移。 */
.collection-tree {
  --upper-primary-sticky-fold: 2rem;
}
</style>
