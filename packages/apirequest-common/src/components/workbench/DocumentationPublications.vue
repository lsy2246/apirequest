<template>
  <WorkbenchPage>
    <header class="workbench-page-header">
      <div>
        <h1 class="text-xl font-semibold text-secondaryDark">
          {{ t("workbench.documentation") }}
        </h1>
        <p class="mt-2 text-secondaryLight">
          {{ t("workbench_publications.description") }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-4">
        <WorkbenchToggle
          :on="isDocumentationVisible"
          @change="isDocumentationVisible = !isDocumentationVisible"
        >
          {{ t("workbench.enable_documentation_management") }}
        </WorkbenchToggle>
        <HoppButtonPrimary
          v-if="isDocumentationVisible"
          :icon="IconPlus"
          :label="t('workbench_publications.new')"
          :loading="opening?.id === null"
          :disabled="opening?.id === null"
          @pointerenter="prepareScope()"
          @focus="prepareScope()"
          @click="openEditor()"
        />
      </div>
    </header>
    <section class="workbench-panel">
      <p
        v-if="!isDocumentationVisible"
        class="p-5 text-secondaryLight"
        role="status"
      >
        {{ t("workbench.documentation_management_disabled") }}
      </p>
      <WorkbenchState
        v-else-if="!publications && error"
        kind="error"
        :title="error"
      >
        <HoppButtonSecondary
          :label="t('action.retry')"
          @click="loadPublications"
        />
      </WorkbenchState>
      <WorkbenchLoadingRows
        v-else-if="!publications"
        :panel="false"
        :rows="2"
        class="p-5"
      />
      <WorkbenchState
        v-else-if="!publications.length"
        :icon="IconBook"
        :title="t('workbench_publications.empty')"
      />
      <ul v-else class="divide-y divide-dividerLight px-4">
        <li v-for="entry in publications" :key="entry.id" class="py-3">
          <div
            class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
          >
            <div class="min-w-0 flex-1 basis-40">
              <span
                v-if="entry.revision"
                class="mr-2 font-mono text-xs text-accent"
                >V{{ entry.revision }}</span
              >
              <a
                :href="entry.url"
                target="_blank"
                rel="noopener noreferrer"
                class="break-words font-medium text-secondaryDark hover:text-accent"
                >{{ entry.title }}</a
              >
              <p class="mt-1 select-all break-all font-mono text-xs text-secondaryLight">{{ entry.url }}</p>
              <p
                v-if="entry.requestCount !== undefined"
                class="mt-0.5 text-tiny text-secondaryLight"
              >
                {{
                  t("workbench_publications.request_count", {
                    count: entry.requestCount,
                  })
                }}
              </p>
            </div>
            <div class="flex flex-wrap gap-1">
              <HoppButtonSecondary
                :label="t('action.copy_link')"
                @click="copy(entry.url)"
              />
              <HoppButtonSecondary
                v-if="webPublication"
                label="复制 JSON 链接"
                @click="copy(entry.url + '.json')"
              />
              <HoppButtonSecondary
                v-if="entry.requestCount !== undefined"
                :label="t('workbench_publications.refresh_snapshot')"
                :disabled="isBusy(entry.id)"
                :loading="refreshing.has(entry.id)"
                @click="refreshSnapshot(entry)"
              />
              <HoppButtonSecondary
                v-if="entry.requestCount !== undefined"
                label="历史记录"
                @click="history = entry"
              />
              <HoppButtonSecondary
                :label="t('workbench_publications.settings')"
                :disabled="isBusy(entry.id)"
                :loading="opening?.id === entry.id"
                @pointerenter="prepareSettings(entry.id)"
                @focus="prepareSettings(entry.id)"
                @pointerdown="prepareSettings(entry.id)"
                @click="openEditor(entry.id)"
              />
              <HoppButtonSecondary
                :label="t('action.delete')"
                :disabled="isBusy(entry.id)"
                @click="deleteTarget = entry"
              />
            </div>
          </div>
        </li>
      </ul>
    </section>
    <p v-if="publications && error" class="mt-2 text-red-500" role="alert">
      {{ error }}
    </p>
    <PublicationHistoryDialog
      v-if="history"
      :title="history.title"
      :publication-id="history.id"
      :document-url="history.url"
      @close="history = undefined"
    />
    <PublicationEditor
      v-if="editor"
      :scope="editor.scope"
      :publication="editor.publication"
      @close="editor = undefined"
      @saved="onSaved"
      @options-saved="onOptionsSaved"
    />
    <HoppSmartModal
      v-if="deleteTarget"
      dialog
      :title="t('action.delete')"
      @close="deleteTarget = undefined"
    >
      <template #body>
        <div class="space-y-2">
          <p>
            {{
              t("workbench_publications.confirm_delete", {
                title: deleteTarget.title,
              })
            }}
          </p>
          <p class="break-all text-tiny text-secondaryLight">
            {{ deleteTarget.url }}
          </p>
        </div>
      </template>
      <template #footer>
        <HoppButtonSecondary
          :label="t('action.cancel')"
          @click="deleteTarget = undefined"
        />
        <HoppButtonPrimary
          :label="t('action.delete')"
          @click="deletePublication"
        />
      </template>
    </HoppSmartModal>
  </WorkbenchPage>
</template>

<script setup lang="ts">
import {
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue"
import type {
  Publication,
  PublicationDetails,
  PublicationFolder,
  PublicationOptions,
} from "@apirequest/data"
import { platform } from "~/platform"
import { useClipboard } from "~/composables/clipboard"
import { useI18n } from "~/composables/i18n"
import { useDocumentationVisibility } from "~/composables/documentationVisibility"
import { useToast } from "~/composables/toast"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import { takeWorkbenchPageData } from "~/helpers/workbench-page-data"
import IconBook from "~icons/lucide/book-open"
import IconPlus from "~icons/lucide/plus"
import PublicationHistoryDialog from "../documentation/PublicationHistoryDialog.vue"
import PublicationEditor from "./PublicationEditor.vue"
import WorkbenchLoadingRows from "./LoadingRows.vue"
import WorkbenchPage from "./Page.vue"
import WorkbenchState from "./State.vue"
import WorkbenchToggle from "./Toggle.vue"

const t = useI18n()
const toast = useToast()
const webPublication = !import.meta.env.VITE_WORKBENCH_NATIVE && !platform.localDesktop
const { copy } = useClipboard()
const { isDocumentationVisible } = useDocumentationVisibility()
const initialPublications = takeWorkbenchPageData("/documentation")
const publications = shallowRef<Publication[] | undefined>(initialPublications)
const error = ref("")
const editor = shallowRef<{
  scope: PublicationFolder
  publication?: PublicationDetails
}>()
const opening = shallowRef<{ id: string | null }>()
const deleteTarget = shallowRef<Publication>()
const history = shallowRef<Publication>()
const removing = reactive(new Set<string>())
const refreshing = reactive(new Set<string>())
let listRequest: AbortController | undefined
let disposed = false
type Prepared<T> = {
  controller: AbortController
  request: Promise<T>
  expiresAt: number
}
let preparedScope: Prepared<PublicationFolder> | undefined
let preparedDetails: (Prepared<PublicationDetails> & { id: string }) | undefined

function prepare<T>(path: string): Prepared<T> {
  const controller = new AbortController()
  const prepared = {
    controller,
    request: workbenchMcpAPI<T>(path, undefined, controller.signal),
    expiresAt: Infinity,
  }
  void prepared.request.then(
    () => {
      prepared.expiresAt = Date.now() + 30_000
    },
    () => {
      prepared.expiresAt = 0
    }
  )
  return prepared
}

function prepareScope() {
  if (!preparedScope || preparedScope.expiresAt <= Date.now()) {
    preparedScope?.controller.abort()
    preparedScope = prepare<PublicationFolder>("publications/scope")
  }
  return preparedScope.request
}

function clearDetails(id?: string) {
  if (!preparedDetails || (id !== undefined && preparedDetails.id !== id))
    return
  preparedDetails.controller.abort()
  preparedDetails = undefined
}

function prepareDetails(id: string) {
  if (preparedDetails?.id === id && preparedDetails.expiresAt > Date.now())
    return preparedDetails.request
  clearDetails()
  const prepared = prepare<PublicationDetails>(
    `publications/${encodeURIComponent(id)}`
  )
  preparedDetails = Object.assign(prepared, { id })
  return prepared.request
}

function prepareSettings(id: string) {
  if (disposed || opening.value || editor.value || isBusy(id)) return
  void prepareScope()
  void prepareDetails(id)
}

async function openEditor(id: string | null = null) {
  if (opening.value || editor.value || (id && isBusy(id))) return
  const pending = { id }
  opening.value = pending
  error.value = ""
  try {
    const [scope, publication] = await Promise.all([
      prepareScope(),
      id ? prepareDetails(id) : undefined,
    ])
    if (opening.value === pending) editor.value = { scope, publication }
  } catch {
    if (opening.value === pending) error.value = t("workbench.load_failed")
  } finally {
    if (opening.value === pending) opening.value = undefined
  }
}

function clearPreparedEditor() {
  opening.value = undefined
  preparedScope?.controller.abort()
  preparedScope = undefined
  clearDetails()
}

onBeforeUnmount(() => {
  disposed = true
  listRequest?.abort()
  clearPreparedEditor()
})

let returning = false
onDeactivated(() => {
  returning = true
  listRequest?.abort()
  clearPreparedEditor()
  editor.value = undefined
  deleteTarget.value = undefined
  history.value = undefined
})
onActivated(() => {
  if (returning && isDocumentationVisible.value) void loadPublications()
})

async function loadPublications() {
  listRequest?.abort()
  const request = new AbortController()
  listRequest = request
  error.value = ""
  try {
    const list = await workbenchMcpAPI<Publication[]>(
      "publications",
      undefined,
      request.signal
    )
    if (!request.signal.aborted) {
      publications.value = list
      if (!preparedDetails && list[0]) prepareSettings(list[0].id)
    }
  } catch {
    if (!request.signal.aborted) error.value = t("workbench.load_failed")
  }
}

function onOptionsSaved(options: PublicationOptions) {
  const publication = editor.value?.publication
  if (!publication) return
  editor.value = undefined
  publications.value = publications.value?.map((row) =>
    row.id === publication.id ? { ...row, options } : row
  )
  clearDetails(publication.id)
  toast.success("分享与通知设置已保存")
}

function onSaved(saved: Publication) {
  listRequest?.abort()
  const initialListPending = publications.value === undefined
  const rows = publications.value ?? []
  const exists = rows.some(({ id }) => id === saved.id)
  publications.value = exists
    ? rows.map((row) => (row.id === saved.id ? saved : row))
    : [saved, ...rows]
  editor.value = undefined
  clearDetails(saved.id)
  prepareSettings(saved.id)
  toast.success(
    saved.changed === false
      ? "文档内容未变化"
      : t(
          exists
            ? "documentation.publish.update_success"
            : "documentation.publish.publish_success"
        )
  )
  if (initialListPending) void loadPublications()
}

function isBusy(id: string) {
  return removing.has(id) || refreshing.has(id) || opening.value?.id === id
}

async function refreshSnapshot(entry: Publication) {
  if (isBusy(entry.id)) return
  refreshing.add(entry.id)
  try {
    const result = await workbenchMcpAPI<{
      revision: number
      changed: boolean
      requestCount?: number
    }>(`publications/${encodeURIComponent(entry.id)}/refresh`, {})
    if (result.revision)
      publications.value = publications.value?.map((row) =>
        row.id === entry.id
          ? { ...row, revision: result.revision, requestCount: result.requestCount ?? row.requestCount }
          : row
      )
    toast.success(
      result.changed === false
        ? "文档内容未变化"
        : t("workbench_publications.snapshot_refreshed")
    )
  } catch {
    toast.error(t("workbench_publications.snapshot_refresh_failed"))
  } finally {
    refreshing.delete(entry.id)
    preparedScope = undefined
    clearDetails(entry.id)
    if (isDocumentationVisible.value && !preparedDetails)
      prepareSettings(entry.id)
  }
}

async function deletePublication() {
  const entry = deleteTarget.value
  if (!entry || isBusy(entry.id)) return
  deleteTarget.value = undefined
  removing.add(entry.id)
  try {
    await workbenchMcpAPI(
      `publications/${encodeURIComponent(entry.id)}/unpublish`,
      {}
    )
    listRequest?.abort()
    publications.value = publications.value?.filter(({ id }) => id !== entry.id)
    clearDetails(entry.id)
    toast.success(t("documentation.publish.delete_success"))
  } catch {
    toast.error(t("documentation.publish.delete_error"))
  } finally {
    removing.delete(entry.id)
  }
}

watch(
  isDocumentationVisible,
  (visible, previouslyVisible) => {
    if (visible) {
      if (!initialPublications || previouslyVisible !== undefined)
        void loadPublications()
      else if (initialPublications[0])
        prepareSettings(initialPublications[0].id)
      void prepareScope()
    } else {
      listRequest?.abort()
      clearPreparedEditor()
      editor.value = undefined
      deleteTarget.value = undefined
    }
  },
  { immediate: true }
)
</script>
