<template>
  <div class="flex-1 overflow-y-auto">
    <div v-if="request" :class="readOnly ? 'space-y-4' : 'space-y-8'">
      <div class="flex-col space-y-4">
        <div class="flex items-center justify-between mb-2">
          <div class="flex min-w-0 items-center gap-3">
            <span
              v-if="isGqlRequest"
              class="flex flex-shrink-0 items-center rounded px-2 py-1"
            >
              <IconGraphql class="svg-icons h-4 w-4 text-accent" />
            </span>
            <span
              v-else
              class="flex-shrink-0 px-2 py-1 text-xs font-mono rounded"
              :class="getMethodClass(requestMethod)"
            >
              {{ requestMethod }}
            </span>
            <h1 class="min-w-0 truncate text-2xl font-bold text-secondaryDark">
              {{ requestName }}
            </h1>
          </div>
          <HoppSmartItem
            :icon="IconExternalLink"
            :title="t('documentation.open_request_in_new_tab')"
            @click="openInNewTab"
          />
        </div>
        <div
          class="text-secondaryLight text-sm break-all bg-primaryLight py-1 pl-2 rounded-md flex justify-between items-center"
        >
          <span>
            {{ requestUrl }}
          </span>
          <span>
            <HoppSmartItem
              :icon="IconCopy"
              @click="copyToClipboard(requestUrl)"
            />
          </span>
        </div>
      </div>

      <CollectionsDocumentationMarkdownEditor
        v-model="editableContent"
        :placeholder="t('documentation.add_request_description')"
        :read-only="readOnly"
        @blur="handleBlur"
      />

      <template v-if="isGqlRequest">
        <CollectionsDocumentationSectionsQuery
          :query="publishedExample((request as HoppGQLRequest).query)"
        />

        <CollectionsDocumentationSectionsAuth
          :auth="request?.auth"
          :inherited-auth="inheritedProperties?.auth"
        />

        <CollectionsDocumentationSectionsHeaders
          :headers="exampleHeaders"
          :inherited-headers="exampleInheritedHeaders"
        />

        <CollectionsDocumentationSectionsGqlVariables
          :variables="publishedExample((request as HoppGQLRequest).variables)"
        />

        <CollectionsDocumentationSectionsResponse
          :response-examples="getResponseExamples()"
        />
      </template>

      <template v-else>
        <slot
          name="curl"
          :request="request as HoppRESTRequest"
          :inherited-properties="inheritedProperties"
          :published-environment="publishedEnvironment"
        >
          <CollectionsDocumentationSectionsCurlView
            :request="request as HoppRESTRequest"
            :collection-i-d="collectionID"
            :collection-path="collectionPath"
            :folder-path="folderPath"
            :request-index="requestIndex"
            :team-i-d="teamID"
            :inherited-properties="inheritedProperties"
            :published-environment="publishedEnvironment"
            :eager="eagerCodeSample"
          />
        </slot>

        <CollectionsDocumentationSectionsAuth
          :auth="request?.auth"
          :inherited-auth="inheritedProperties?.auth"
        />

        <CollectionsDocumentationSectionsHeaders
          :headers="exampleHeaders"
          :inherited-headers="exampleInheritedHeaders"
        />

        <CollectionsDocumentationSectionsParameters
          :params="(request as HoppRESTRequest)?.params || []"
          :published-environment="publishedEnvironment"
        />

        <CollectionsDocumentationSectionsVariables
          :variables="(request as HoppRESTRequest)?.requestVariables || []"
        />

        <CollectionsDocumentationSectionsRequestBody
          :body="exampleBody"
        />

        <CollectionsDocumentationSectionsResponse
          :response-examples="getResponseExamples()"
        />
      </template>
    </div>

    <div v-else class="text-center py-8 text-secondaryLight">
      <icon-lucide-file-question class="mx-auto mb-2" size="32" />
      <p>{{ t("documentation.no_request_data") }}</p>
    </div>
  </div>
</template>

<script lang="ts">
import { defineAsyncComponent } from "vue"

const CollectionsDocumentationSectionsCurlView = defineAsyncComponent(
  () => import("./sections/CurlView.vue")
)
</script>

<script lang="ts" setup>
import { useClipboard } from "~/composables/clipboard"
import {
  applyPublicationVariableOverrides,
  Environment,
  HoppCollectionVariable,
  HoppGQLRequest,
  HoppRESTRequest,
  isGQLRequest,
  parseTemplateString,
  type PublicationVariableOverride,
} from "@apirequest/data"
import { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import { ref, computed, watch } from "vue"
import { useRouter } from "vue-router"
import IconCopy from "~icons/lucide/copy"
import IconExternalLink from "~icons/lucide/external-link"
import IconGraphql from "~icons/hopp/graphql"
import { useToast } from "~/composables/toast"
import { useService } from "dioc/vue"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { DocumentationService } from "~/services/documentation.service"
import { cascadeParentCollectionForProperties } from "~/newstore/collections"
import { cloneDeep } from "lodash-es"
import {
  filterNonEmptyEnvironmentVariables,
  transformRequestVariablesToAggregateEnv,
} from "~/helpers/utils/environments"
import {
  AggregateEnvironment,
  getCurrentEnvironment,
} from "~/newstore/environments"
import { CurrentValueService } from "~/services/current-environment-value.service"
import { useI18n } from "~/composables/i18n"

const { copy: copyText } = useClipboard()
const t = useI18n()
const toast = useToast()
const router = useRouter()
const props = withDefaults(
  defineProps<{
    documentationDescription?: string
    request?: HoppRESTRequest | HoppGQLRequest | null
    collectionID?: string
    collectionPath?: string | null
    folderPath?: string | null
    requestIndex?: number | null
    requestID?: string | null
    teamID?: string
    readOnly?: boolean
    embedded?: boolean
    eagerCodeSample?: boolean
    inheritedProperties?: HoppInheritedProperty
    environmentVariables?: Environment["variables"]
    variableOverrides?: PublicationVariableOverride[]
  }>(),
  {
    documentationDescription: "",
    request: null,
    collectionID: "",
    collectionPath: null,
    folderPath: null,
    requestIndex: null,
    requestID: null,
    teamID: undefined,
    readOnly: false,
    embedded: false,
    inheritedProperties: undefined,
  }
)
const emit = defineEmits<{
  (event: "update:documentationDescription", value: string): void
  (event: "close-modal"): void
  (event: "open-request"): void
}>()
const workspaceTabs = useService(WorkspaceTabsService)
const documentationService = useService(DocumentationService)
const isGqlRequest = computed<boolean>(() =>
  props.request ? isGQLRequest(props.request) : false
)
const requestName = computed<string>(() => {
  if (!props.request) return ""
  return props.request.name || t("documentation.untitled_request")
})
const requestMethod = computed<string>(() => {
  if (!props.request || isGqlRequest.value) return "GET"
  return (props.request as HoppRESTRequest).method || "GET"
})
const requestId = computed<string>(() => {
  if (!props.request) return ""
  return props.request._ref_id || (props.request as any).id || ""
})
const editMode = ref<boolean>(false)
const editableContent = ref<string>(props.documentationDescription)
// In the request editor the tab owns the draft and its save lifecycle.
watch(editableContent, (value) => {
  if (props.embedded) emit("update:documentationDescription", value)
})
const currentEnvironmentValueService = useService(CurrentValueService)
const getCurrentValue = (env: AggregateEnvironment) => {
  const currentSelectedEnvironment = getCurrentEnvironment()
  if (env && env.secret) {
    return env.currentValue
  }
  return currentEnvironmentValueService.getEnvironmentByKey(
    env?.sourceEnv !== "Global" ? currentSelectedEnvironment.id : "Global",
    env?.key ?? ""
  )?.currentValue
}
const inheritedProperties = computed(() => {
  if (props.inheritedProperties) return props.inheritedProperties
  if (props.folderPath) {
    return cascadeParentCollectionForProperties(props.folderPath, "rest")
  }
  return undefined
})
const publishedEnvironment = computed<Environment | undefined>(() => {
  if (!props.environmentVariables || !props.request) {
    return undefined
  }
  const requestVariables = isGqlRequest.value
    ? []
    : transformRequestVariablesToAggregateEnv((props.request as HoppRESTRequest).requestVariables)
  const collectionVariables = new Map<string, HoppCollectionVariable>()
  for (const group of inheritedProperties.value?.variables ?? []) {
    for (const variable of group.inheritedVariables) {
      collectionVariables.set(variable.key, variable)
    }
  }
  // 和调试使用同一优先级及空值回退规则。集合变量由最近一层覆盖，只读取文档随附的数据。
  const variables = filterNonEmptyEnvironmentVariables(
    [
      ...requestVariables,
      ...collectionVariables.values(),
      ...props.environmentVariables,
    ].map((variable) =>
      variable.secret
        ? {
            ...variable,
            initialValue: "",
            currentValue: `<<${variable.key}>>`,
          }
        : variable
    )
  )
  return {
    v: 2,
    id: "published",
    name: "Published",
    // 在作用域回退完成后保留空值的占位符，避免空值抢占其他作用域的有效值。
    variables: applyPublicationVariableOverrides(variables.map((variable) => ({
      ...variable,
      currentValue:
        variable.currentValue || variable.initialValue || `<<${variable.key}>>`,
    })), props.variableOverrides ?? []),
  }
})

function publishedExample(value: string) {
  const variables = publishedEnvironment.value?.variables
  return variables?.length
    ? parseTemplateString(value, variables, false, true, true)
    : value
}

function exampleHeader<T extends { key: string; value: string }>(header: T): T {
  return { ...header, key: publishedExample(header.key), value: publishedExample(header.value) }
}

const exampleHeaders = computed(() => (props.request?.headers ?? []).map(exampleHeader))
const exampleInheritedHeaders = computed(() => inheritedProperties.value?.headers.map((header) => ({
  ...header,
  inheritedHeader: exampleHeader(header.inheritedHeader),
})))

const exampleBody = computed(() => {
  const body = (props.request as HoppRESTRequest | null)?.body
  if (!body || !publishedEnvironment.value?.variables.length) return body
  if (body.contentType === "multipart/form-data") {
    return {
      ...body,
      body: body.body?.map((part) => part.isFile ? part : exampleHeader(part)) ?? null,
    }
  }
  return typeof body.body === "string" ? { ...body, body: publishedExample(body.body) } : body
})
watch(
  () => props.documentationDescription,
  (newContent) => {
    if (!editMode.value) {
      editableContent.value = newContent
    }
  },
  { immediate: true }
)
function getResponseExamples() {
  if (!props.request) return null
  // Both REST and GQL requests now carry a `responses` map of the same shape;
  // the documentation section consumes a generic `{name,statusCode,headers,body}`.
  const responses = (props.request as HoppRESTRequest | HoppGQLRequest)
    .responses
  if (responses && Object.keys(responses).length > 0) {
    const examples = []
    for (const [name, response] of Object.entries(responses)) {
      if (response && typeof response === "object") {
        const example = {
          name: name || "Response Example",
          statusCode: response.code || 200,
          headers: response.headers || [],
          body: response.body || "",
          contentType: "application/json",
        }
        examples.push(example)
      }
    }
    return examples.length > 0 ? examples : null
  }
  return null
}
function handleBlur(): void {
  if (props.embedded) return
  // Only store changes in documentation service if there's actually a change
  const hasChanged = editableContent.value !== props.documentationDescription
  // Store changes in documentation service if request ID exists and content changed
  if (hasChanged && requestId.value && props.request) {
    if (
      props.folderPath !== null &&
      props.folderPath !== undefined &&
      props.requestIndex !== null &&
      props.requestIndex !== undefined
    ) {
      documentationService.setRequestDocumentation(
        requestId.value,
        editableContent.value,
        {
          parentCollectionID: props.collectionID,
          isTeamItem: false,
          folderPath: props.folderPath,
          requestIndex: props.requestIndex,
          teamID: props.teamID,
          requestData: props.request,
        }
      )
    }
  }
  emit("update:documentationDescription", editableContent.value)
}
function getMethodClass(method: string): string {
  const methodLower: string = method?.toLowerCase() || ""
  switch (methodLower) {
    case "get":
      return "bg-green-500/20 text-green-500"
    case "post":
      return "bg-blue-500/20 text-blue-500"
    case "put":
      return "bg-orange-500/20 text-orange-500"
    case "delete":
      return "bg-red-500/20 text-red-500"
    case "patch":
      return "bg-teal-500/20 text-teal-500"
    default:
      return "bg-secondaryLight/20 text-secondaryLight"
  }
}
const requestUrl = computed<string>(() => {
  if (!props.request) return ""
  if (isGqlRequest.value) {
    const url = (props.request as HoppGQLRequest).url || ""
    return publishedEnvironment.value
      ? parseTemplateString(url, publishedEnvironment.value.variables, false, true, true)
      : url
  }

  const request = props.request as HoppRESTRequest
  const variables = publishedEnvironment.value?.variables ?? [
    ...transformRequestVariablesToAggregateEnv(request.requestVariables),
    ...(inheritedProperties.value?.variables ?? []).flatMap(({ inheritedVariables }) =>
      inheritedVariables.map((variable) => ({
        ...variable,
        currentValue: getCurrentValue({ ...variable, sourceEnv: "CollectionVariables" }) || variable.initialValue,
      }))
    ),
  ]
  const input = parseTemplateString(request.endpoint, variables, false, true, true)
  if (!input) return "https://"
  let url = input.trim()
  url = url.replace(/^https?:\s*\/+\s*/i, (match) =>
    match.toLowerCase().startsWith("https") ? "https://" : "http://"
  )
  if (!/^https?:\/\//i.test(url) && !url.startsWith("<<")) {
    const endpoint = url
    const domain = endpoint.split(/[/:#?]+/)[0]
    const isLocalOrIP = /^(localhost|(\d{1,3}\.){3}\d{1,3})$/.test(domain)
    url = (isLocalOrIP ? "http://" : "https://") + endpoint
  }
  return url
})
const copyToClipboard = (text: string | undefined) => {
  if (text !== undefined) return copyText(text)
}
const openInNewTab = () => {
  if (props.embedded) {
    emit("open-request")
    return
  }
  if (props.request) {
    let saveContext = null
    if (props.folderPath !== null && props.requestIndex !== null) {
      saveContext = {
        originLocation: "user-collection" as const,
        folderPath: props.folderPath,
        requestIndex: props.requestIndex,
        requestRefID: requestId.value,
      }
      const possibleUserTab =
        workspaceTabs.getTabRefWithSaveContext(saveContext)
      if (possibleUserTab) {
        workspaceTabs.setActiveTab(possibleUserTab.value.id)
      } else if (isGqlRequest.value) {
        workspaceTabs.createNewTab({
          type: "gql-request",
          request: cloneDeep(props.request) as HoppGQLRequest,
          isDirty: false,
          cursorPosition: 0,
          saveContext,
          // "rest" is correct for a GQL request here: docs only render
          // unified collections, whose paths index restCollectionStore
          inheritedProperties: cascadeParentCollectionForProperties(
            props.folderPath,
            "rest"
          ),
        })
      } else {
        workspaceTabs.createNewTab({
          type: "request",
          request: cloneDeep(props.request) as HoppRESTRequest,
          isDirty: false,
          saveContext,
          inheritedProperties: cascadeParentCollectionForProperties(
            props.folderPath,
            "rest"
          ),
        })
      }
    } else {
      // Fallback when collection-type can't be determined from props.
      console.warn(
        "Unable to determine collection type, creating tab without save context"
      )
      if (isGqlRequest.value) {
        workspaceTabs.createNewTab({
          type: "gql-request",
          request: cloneDeep(props.request) as HoppGQLRequest,
          isDirty: false,
          cursorPosition: 0,
          saveContext: undefined,
          inheritedProperties: undefined,
        })
      } else {
        workspaceTabs.createNewTab({
          type: "request",
          request: cloneDeep(props.request) as HoppRESTRequest,
          isDirty: false,
          saveContext: undefined,
          inheritedProperties: undefined,
        })
      }
    }
    emit("close-modal")
    if (props.readOnly) void router.push("/")
    toast.success(t("documentation.request_opened_in_new_tab"))
  }
}
</script>

<style scoped>
/* CodeMirror customization */
:deep(.curl-code-mirror) {
  @apply bg-primaryDark font-mono text-sm;
  border: none;
}

:deep(.curl-code-mirror .CodeMirror) {
  height: auto;
  max-height: 200px;
  @apply bg-primaryLight;
}

:deep(.curl-code-mirror .CodeMirror-scroll) {
  min-height: 60px;
  max-height: 200px;
}

:deep(.curl-code-mirror .cm-string) {
  @apply text-green-400;
}

:deep(.curl-code-mirror .cm-variable) {
  @apply text-accent;
}

:deep(.curl-code-mirror .cm-comment) {
  @apply text-gray-400;
}

:deep(.curl-code-mirror .cm-attribute) {
  @apply text-orange-400;
}

:deep(.curl-code-mirror .CodeMirror-gutters) {
  @apply bg-primaryDark border-r border-divider;
}

/* Auto-resizing textarea */
.auto-resize-textarea {
  min-height: 100px;
  overflow-y: hidden;
}

/* Make textarea match its content height */
textarea {
  box-sizing: border-box;
  border: 1px solid transparent;
}
</style>
