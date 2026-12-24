<template>
  <div class="relative flex flex-1 flex-col overflow-auto">
    <HttpResponseMeta
      :response="doc.response"
      :is-embed="isEmbed"
      :is-loading="loading"
      :cancelled="doc.requestCancelled"
      :started-at="doc.requestStartedAt"
      can-retry
      @retry="invokeAction('request.send-cancel')"
    />
    <LensesResponseBodyRenderer
      v-if="!loading && hasResponse"
      v-model:document="doc"
      :is-editable="false"
      :tab-id="tabId"
      @save-as-example="saveAsExample"
    />
  </div>
  <HttpSaveResponseName
    v-model:response-name="responseName"
    :has-same-name-response="hasSameNameResponse"
    :show="showSaveResponseName"
    @submit="onSaveAsExample"
    @hide-modal="showSaveResponseName = false"
  />
</template>

<script setup lang="ts">
import { useVModel } from "@vueuse/core"
import { computed, ref } from "vue"
import { v4 as uuid } from "uuid"
import { HoppRequestDocument } from "~/helpers/tab/document"
import { LATEST_RESPONSE_NAME, makeRESTResponseExample } from "~/helpers/tab/saved-response"
import { editRESTRequest } from "~/newstore/collections"
import { useToast } from "@composables/toast"
import { useI18n } from "@composables/i18n"
import { invokeAction } from "~/helpers/actions"

const t = useI18n()
const toast = useToast()

const props = defineProps<{
  document: HoppRequestDocument
  tabId: string
  isEmbed: boolean
}>()

const emit = defineEmits<{
  (e: "update:document", val: HoppRequestDocument): void
}>()

const doc = useVModel(props, "document", emit)

const hasResponse = computed(
  () =>
    doc.value.response?.type === "success" ||
    doc.value.response?.type === "fail"
)

const responseName = ref("")
const showSaveResponseName = ref(false)

const hasSameNameResponse = computed(() => {
  return responseName.value
    ? Object.hasOwn(doc.value.request.responses, responseName.value.trim())
    : false
})

const loading = computed(
  // Check both response type AND testResults to ensure we stay in loading state
  // during test execution (when testResults is null)
  () => doc.value.response?.type === "loading" || doc.value.testResults === null
)

const saveAsExample = () => {
  showSaveResponseName.value = true
  responseName.value = doc.value.request.name
}

const onSaveAsExample = () => {
  const response = doc.value.response
  const saveCtx = doc.value.saveContext
  if (!response || (response.type !== "success" && response.type !== "fail"))
    return

  const resName = responseName.value.trim()
  if (!resName || resName === LATEST_RESPONSE_NAME) return

  try {
    if (!saveCtx || saveCtx.requestIndex === undefined) {
      throw new Error("Missing request save location")
    }
    const req = {
      ...doc.value.request,
      responses: {
        ...doc.value.request.responses,
        // 同名更新保留说明和排序。只替换发送时的输入及对应响应。
        [resName]: {
          ...doc.value.request.responses[resName],
          exampleID: doc.value.request.responses[resName]?.exampleID ??
            (Object.hasOwn(doc.value.request.responses, resName) ? resName : uuid()),
          ...makeRESTResponseExample(resName, response, doc.value.sentRequest ?? doc.value.request),
        },
      },
    }
    editRESTRequest(saveCtx.folderPath, saveCtx.requestIndex, req)
    doc.value.request = req
    showSaveResponseName.value = false
    responseName.value = ""
    toast.success(t("response.saved"))
  } catch {
    toast.error(t("ui_detail.save_failed"))
  }
}
</script>
