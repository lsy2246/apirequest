<template>
  <div class="flex flex-col h-screen overflow-hidden bg-primary">
    <DocumentationHeader
      v-if="!loading && !error && publishedDoc"
      :title="publishedDoc.title"
      :environment-name="publishedDoc.environmentName"
    >
      <a class="ml-auto mr-3 text-accent" :href="jsonURL" target="_blank" rel="noopener noreferrer">JSON</a>
      <button v-if="publishedDoc.shareHistory" class="text-accent" @click="showHistory = true">历史记录</button>
    </DocumentationHeader>
    <PublicationHistoryDialog
      v-if="publishedDoc?.shareHistory && showHistory"
      :title="publishedDoc.title"
      :public-u-r-l="publishedDocumentURL(slug, version)"
      :initial-revision="Number(route.query.history)"
      @close="showHistory = false"
    />

    <DocumentationSkeleton v-if="loading" />

    <div
      v-else-if="error"
      class="flex items-center justify-center flex-1 py-20"
    >
      <div class="flex flex-col items-center space-y-4 max-w-md text-center">
        <IconAlertCircle class="w-16 h-16 text-red-500" />
        <h2 class="text-xl font-semibold text-secondaryDark">
          {{ t("error.something_went_wrong") }}
        </h2>
        <p class="break-words text-secondaryLight">{{ error }}</p>
        <HoppButtonSecondary
          v-if="retryable"
          :label="t('action.retry')"
          outline
          @click="loadDocument()"
        />
      </div>
    </div>

    <DocumentationContent
      v-else-if="collectionData"
      :collection-data="collectionData"
      :is-doc-modal="false"
      :all-items="allItems"
      :update-url-on-select="true"
      :environment-variables="environmentVariables"
      :displayed-section-id="renderedSectionId"
      :section-pending="sectionLoading"
    >
      <template v-if="showSectionSkeleton || sectionError" #section-state>
        <DocumentationSkeleton v-if="showSectionSkeleton" content-only />
        <div v-else class="space-y-3 px-4 py-6" role="alert">
          <p>{{ sectionError }}</p>
          <HoppButtonSecondary
            :label="t('action.retry')"
            outline
            @click="loadSection()"
          />
        </div>
      </template>
    </DocumentationContent>
  </div>
</template>

<script setup lang="ts">
import IconAlertCircle from "~icons/lucide/alert-circle"
import { ref, shallowRef, onBeforeUnmount, computed, watch } from "vue"
import { useRoute } from "vue-router"
import { useI18n } from "~/composables/i18n"
import {
  publishedDocumentURL,
  getPublishedDocOutline,
  getPublishedDocSection,
  collectionFolderToHoppCollection,
  publishedOutlineToCollection,
  translatePublishedRequest,
} from "~/helpers/backend/queries/PublishedDocs"
import * as E from "fp-ts/Either"
import {
  Environment,
  HoppCollection,
  HoppGQLRequest,
  HoppRESTRequest,
  type PublishedDocumentOutline,
  type PublishedDocumentSection,
  publicationEnvironmentVariables,
} from "@apirequest/data"
import { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import { hasActualScript } from "@apirequest/js-sandbox/scripting"

import PublicationHistoryDialog from "~/components/documentation/PublicationHistoryDialog.vue"
import { usePageHead } from "~/composables/head"

const showHistory = ref(false)
const retryable = ref(false)
const route = useRoute()
const t = useI18n()

const publishedDoc = shallowRef<PublishedDocumentOutline | null>(null)
const collectionData = ref<HoppCollection | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)

const environmentVariables = ref<Environment["variables"]>([])

type DocumentationItem = {
  id: string
  type: "folder" | "request"
  item: HoppCollection | HoppRESTRequest | HoppGQLRequest
  inheritedProperties: HoppInheritedProperty
}

function inheritedFromCollection(
  collection: HoppCollection,
  inheritedProperties: HoppInheritedProperty
): HoppInheritedProperty {
  return {
    auth:
      collection.auth.authType === "inherit"
        ? inheritedProperties.auth
        : {
            parentID: collection.id || "",
            parentName: collection.name,
            inheritedAuth: collection.auth,
          },
    headers: [
      ...inheritedProperties.headers,
      ...(collection.headers || []).map((h) => ({
        parentID: collection.id || "",
        parentName: collection.name,
        inheritedHeader: h,
      })),
    ],
    variables: [
      ...inheritedProperties.variables,
      {
        parentID: collection.id || "",
        parentName: collection.name,
        inheritedVariables: (collection.variables || []).map((v) => ({
          ...v,
          secret: v.secret,
        })),
      },
    ],
    scripts: [
      ...(inheritedProperties.scripts ?? []),
      ...(hasActualScript(collection.preRequestScript) ||
      hasActualScript(collection.testScript)
        ? [
            {
              parentID:
                collection.id ||
                collection._ref_id ||
                `collection-${collection.name}`,
              parentName: collection.name,
              preRequestScript: collection.preRequestScript || "",
              testScript: collection.testScript || "",
            },
          ]
        : []),
    ],
  }
}

const sectionLoading = ref(false)
const sectionError = ref("")
const renderedSectionId = ref<string>()
const showSectionSkeleton = computed(
  () => sectionLoading.value && renderedSectionId.value === undefined
)
const activeItem = shallowRef<DocumentationItem>()
const allItems = computed(() => activeItem.value ? [activeItem.value] : [])
const slug = computed(() => String(route.params.id ?? ""))
const version = computed(() => String(route.params.version || "latest"))
const jsonURL = computed(() => {
  const base = "/view/" + encodeURIComponent(slug.value) + ".json"
  return version.value === "latest" ? base : base + "/" + encodeURIComponent(version.value)
})
const sectionId = computed(() =>
  typeof route.query.section === "string" ? route.query.section : ""
)
let outlineController: AbortController | undefined
let sectionController: AbortController | undefined
let outlineRequest: Promise<PublishedDocumentOutline | undefined>

onBeforeUnmount(() => {
  outlineController?.abort()
  sectionController?.abort()
})

function loadDocument(retryOnChange = true) {
  outlineController?.abort()
  const controller = new AbortController()
  outlineController = controller
  if (retryOnChange) {
    loading.value = true
    clearSection()
  }
  error.value = null
  retryable.value = false
  outlineRequest = loadOutline(slug.value, version.value, controller.signal)
  void loadSection(retryOnChange)
}

async function loadOutline(docId: string, docVersion: string, signal: AbortSignal) {
  try {
    if (!docId) {
      error.value = t("documentation.publish.no_doc_id")
      return
    }
    const result = await getPublishedDocOutline(docId, docVersion, signal)()
    if (signal.aborted) return
    if (E.isLeft(result)) {
      retryable.value = result.left === "published_docs/load_failed"
      error.value = t(
        retryable.value
          ? "workbench.load_failed_description"
          : result.left === "published_docs/unauthorized"
            ? "profile.no_permission"
            : "documentation.publish.not_found"
      )
      return
    }
    collectionData.value = publishedOutlineToCollection(result.right)
    publishedDoc.value = result.right
    return result.right
  } catch (cause) {
    if (signal.aborted) return
    console.error("Error parsing published documentation:", cause)
    retryable.value = true
    error.value = t("workbench.load_failed_description")
  } finally {
    if (!signal.aborted) loading.value = false
  }
}

function sectionToItem(id: string, section: PublishedDocumentSection): DocumentationItem {
  const inheritedProperties = section.ancestors.reduce<HoppInheritedProperty>(
    (properties, folder) =>
      inheritedFromCollection(
        collectionFolderToHoppCollection({ ...folder, folders: [], requests: [] }),
        properties
      ),
    {
      auth: { parentID: "", parentName: "", inheritedAuth: { authType: "none", authActive: true } },
      headers: [],
      variables: [],
      scripts: [],
    }
  )
  const item = section.type === "request"
    ? translatePublishedRequest(section.request)
    : collectionFolderToHoppCollection({ ...section.folder, folders: [], requests: [] })
  return { id, type: section.type, item, inheritedProperties }
}

function publishedEnvironmentVariables(value: unknown): Environment["variables"] {
  return publicationEnvironmentVariables(typeof value === "string" ? JSON.parse(value) : value)
}

function clearSection(id?: string) {
  renderedSectionId.value = id
  activeItem.value = undefined
  environmentVariables.value = []
}

async function loadSection(retryOnChange = true) {
  sectionController?.abort()
  sectionError.value = ""
  sectionLoading.value = !!sectionId.value && !!slug.value
  if (!sectionId.value || !slug.value) {
    clearSection("")
    return
  }

  const id = sectionId.value
  const controller = new AbortController()
  sectionController = controller
  try {
    const [result, outline] = await Promise.all([
      getPublishedDocSection(slug.value, version.value, id, controller.signal)(),
      outlineRequest,
    ])
    if (controller.signal.aborted || !outline) return

    if (E.isLeft(result)) {
      sectionError.value = t(result.left === "published_docs/not_found"
        ? "workbench_publications.section_missing"
        : "workbench.load_failed_description")
      return
    }

    if (result.right.updatedOn !== outline.updatedOn) {
      if (retryOnChange) {
        loadDocument(false)
        return
      }
      sectionError.value = t("workbench.load_failed_description")
      return
    }

    activeItem.value = sectionToItem(id, result.right)
    environmentVariables.value = publishedEnvironmentVariables(result.right.environmentVariables)
    renderedSectionId.value = id
  } catch (cause) {
    if (controller.signal.aborted) return
    console.error("Error loading the published section:", cause)
    sectionError.value = t("workbench.load_failed_description")
  } finally {
    if (!controller.signal.aborted) {
      if (sectionError.value) clearSection()
      sectionLoading.value = false
    }
  }
}

watch(
  [slug, version, sectionId],
  ([newSlug, newVersion], previous) => {
    if (!previous.length || newSlug !== previous[0] || newVersion !== previous[1]) {
      showHistory.value = Number.isSafeInteger(Number(route.query.history)) && Number(route.query.history) > 0
      loadDocument()
    } else {
      void loadSection()
    }
  },
  { immediate: true }
)

usePageHead({
  title: computed(
    () => publishedDoc.value?.title || "API Request Documentation"
  ),
  meta: [
    {
      name: "description",
      content: computed(
        () =>
          collectionData.value?.description || "API Request API Documentation"
      ),
    },
    {
      property: "og:title",
      content: computed(
        () => publishedDoc.value?.title || "API Request Documentation"
      ),
    },
    {
      property: "og:description",
      content: computed(
        () =>
          collectionData.value?.description || "API Request API Documentation"
      ),
    },
    {
      property: "og:site_name",
      content: "API Request",
    },
    {
      property: "og:image",
      content: "",
    },
    {
      name: "twitter:card",
      content: "summary_large_image",
    },
    {
      name: "twitter:site",
      content: "",
    },
    {
      name: "twitter:creator",
      content: "",
    },
    {
      name: "twitter:title",
      content: computed(
        () => publishedDoc.value?.title || "API Request Documentation"
      ),
    },
    {
      name: "twitter:description",
      content: computed(
        () =>
          collectionData.value?.description || "API Request API Documentation"
      ),
    },
    {
      name: "twitter:image",
      content: "",
    },
  ],
})
</script>

<route lang="yaml">
meta:
  layout: empty
</route>
