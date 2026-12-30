<template>
  <div
    class="workbench-request-toolbar sticky top-0 z-20 flex-none flex-shrink-0 bg-primary p-4 sm:flex sm:flex-shrink-0"
  >
    <div
      class="workbench-request-address min-w-[12rem] flex flex-1 whitespace-nowrap rounded border border-divider"
    >
      <div class="relative flex">
        <label for="method">
          <tippy
            interactive
            trigger="click"
            theme="popover"
            :on-shown="() => methodTippyActions.focus()"
          >
            <HoppSmartSelectWrapper>
              <input
                id="method"
                class="flex w-26 cursor-pointer rounded-l bg-primaryLight px-4 py-2 font-semibold text-secondaryDark transition"
                :value="activeRequest.method"
                :readonly="!isCustomMethod"
                :placeholder="`${t('request.method')}`"
                :style="{
                  color: getMethodLabelColor(activeRequest.method),
                }"
                @input="onSelectMethod($event)"
              />
            </HoppSmartSelectWrapper>
            <template #content="{ hide }">
              <div
                ref="methodTippyActions"
                class="flex flex-col focus:outline-none"
                tabindex="0"
                @keyup.escape="hide()"
              >
                <HoppSmartItem
                  v-for="(method, index) in methods"
                  :key="`method-${index}`"
                  :label="method"
                  :style="{
                    color: getMethodLabelColor(method),
                  }"
                  @click="
                    () => {
                      updateMethod(method)
                      hide()
                    }
                  "
                />
              </div>
            </template>
          </tippy>
        </label>
      </div>
      <div
        class="flex flex-1 whitespace-nowrap rounded-r border-l border-divider bg-primaryLight transition"
      >
        <SmartEnvInput
          ref="urlInput"
          v-model="endpointInput"
          :placeholder="`${t('request.url_placeholder')}`"
          :auto-complete-source="userHistories"
          :auto-complete-env="true"
          :envs="envs"
          :inspection-results="tabResults"
          @paste="onPasteUrl($event)"
          @enter="!design && newSendRequest()"
        />
      </div>
    </div>
    <DataPicker mode="request" @insert="insertData"/>
    <div v-if="!design" class="mt-2 flex sm:mt-0">
      <HoppButtonPrimary
        id="send"
        v-tippy="{ theme: 'tooltip', delay: [500, 20], allowHTML: true }"
        :title="`${t('action.send')} <kbd>${getSpecialKey()}</kbd><kbd>↩</kbd>`"
        :label="`${
          !isTabResponseLoading ? t('action.send') : t('action.cancel')
        }`"
        :icon="isTabResponseLoading ? IconSquare : IconSend"
        :aria-label="
          isTabResponseLoading ? t('action.cancel') : t('action.send')
        "
        :aria-busy="isTabResponseLoading"
        class="min-w-[5rem] flex-1"
        @click="!isTabResponseLoading ? newSendRequest() : cancelRequest()"
      />
    </div>
    <HttpImportCurl
      :text="curlText"
      :show="showCurlImportModal"
      @hide-modal="showCurlImportModal = false"
    />
    <HttpCodegenModal
      v-if="showCodegenModal"
      :show="showCodegenModal"
      curl-only
      @hide-modal="showCodegenModal = false"
    />
    <CollectionsSaveRequest
      v-if="showSaveRequestModal"
      :show="showSaveRequestModal"
      :request="request"
      @hide-modal="showSaveRequestModal = false"
    />
  </div>
</template>

<script setup lang="ts">
import DataPicker from "~/components/workbench/DataPicker.vue"
import { requestForSave } from "~/helpers/tab/request-inheritance"
import { InitializationService } from "~/services/initialization.service"
import { useI18n } from "@composables/i18n";
import { useReadonlyStream } from "@composables/stream";
import { useToast } from "@composables/toast";
import { useVModel } from "@vueuse/core";
import { computed, defineAsyncComponent, nextTick, ref } from "vue";
import { defineActionHandler, invokeAction } from "~/helpers/actions";

import { getPlatformSpecialKey as getSpecialKey } from "~/helpers/platformutils";
import { runRESTRequest } from "~/helpers/RequestRunner";
import { debugDraft, editingRequest } from "~/helpers/tab/debug-draft"
import { editRESTRequest } from "~/newstore/collections";
import type { AggregateEnvironment } from "~/newstore/environments"
import IconSend from "~icons/lucide/send";
import IconSquare from "~icons/lucide/square";
import { getDefaultRESTRequest } from "~/helpers/rest/default";
import { formatRequestQuery, splitRequestQuery } from "~/helpers/rest/request-query";
import { RESTHistoryEntry, restHistory$ } from "~/newstore/history";
import { platform } from "~/platform";
import { HoppRESTRequest } from "@apirequest/data";
import { useService } from "dioc/vue";
import { InspectionService } from "~/services/inspection";
import { HoppTab } from "~/services/tab";
import { HoppRequestDocument } from "~/helpers/tab/document";
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs";
import { getMethodLabelColor } from "~/helpers/rest/labelColoring";
import { WorkspaceService } from "~/services/workspace.service";
import { KernelInterceptorService } from "~/services/kernel-interceptor.service";
import { handleTokenValidation } from "~/helpers/handleTokenValidation";

const HttpCodegenModal = defineAsyncComponent(
  () => import("~/components/http/CodegenModal.vue")
)

const t = useI18n()
const interceptorService = useService(KernelInterceptorService)
const methods = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "CONNECT",
  "TRACE",
  "CUSTOM",
]
const toast = useToast()
const props = defineProps<{
  envs?: AggregateEnvironment[]
  modelValue: HoppTab<HoppRequestDocument>
}>()
const emit = defineEmits(["update:modelValue"])
const tab = useVModel(props, "modelValue", emit)
function insertData(value:string,target:string,key:string){
  const request=activeRequest.value
  if(target==="url")endpointInput.value+=value
  else if(target==="param"||target==="header"){
    const list=target==="param"?request.params:request.headers
    list.push({key,value,active:true,description:""})
  }else if(target==="body"){
    if(request.body.contentType===null)request.body={contentType:"text/plain",body:value}
    else if("body" in request.body&&typeof request.body.body==="string")request.body.body+=value
    else throw Error("请先选择文本或 JSON 正文")
  }
}
const activeRequest = computed(() => editingRequest(tab.value.document))
const design = computed(() => tab.value.document.requestModePreference === "design")
const formatURL = (request: HoppRESTRequest) => formatRequestQuery(request)
// 保留正在输入的分隔符和编码，直到参数表或请求对象发生变更。
const urlDraft = ref<{
  text: string
  formatted: string
  request: HoppRESTRequest
}>()
const endpointInput = computed({
  get() {
    const request = activeRequest.value
    const formatted = formatURL(request)
    return urlDraft.value?.request === request &&
      urlDraft.value.formatted === formatted
      ? urlDraft.value.text
      : formatted
  },
  set(text: string) {
    const request = activeRequest.value
    // 切换编码只更新地址显示，不能把原参数值中的 & 再拆成新字段。
    if (text === formatURL(request)) return
    if (isCURL(text)) {
      urlDraft.value = { text, formatted: formatURL(request), request }
      return
    }
    const existing = [
      ...splitRequestQuery(request.endpoint).params,
      ...request.params,
    ]
    const active = existing.filter((param) => param.active)
    const { endpoint, params } = splitRequestQuery(text)
    request.endpoint = endpoint
    request.params = [
      ...params.map((param) => {
        const index = active.findIndex((previous) => previous.key === param.key)
        return index === -1
          ? param
          : { ...param, description: active.splice(index, 1)[0].description }
      }),
      ...existing.filter((param) => !param.active),
    ]
    urlDraft.value = { text, formatted: formatURL(request), request }
  },
})
const newMethod = computed(() => {
  return activeRequest.value.method
})
const curlText = ref("")
const isTabResponseLoading = computed(() => !!tab.value.document.cancelFunction)
const showCurlImportModal = ref(false)
const showCodegenModal = ref(false)
const showSaveRequestModal = ref(false)
const saveInProgress = ref(false)
const methodTippyActions = ref<any | null>(null)
const urlInput = ref<{
  focus: () => void
} | null>(null)
const history = useReadonlyStream<RESTHistoryEntry[]>(restHistory$, [])
const userHistories = computed(() => {
  return history.value.map((history) => history.request.endpoint).slice(0, 10)
})
const inspectionService = useService(InspectionService)
const tabs = useService(WorkspaceTabsService)
const workspaceService = useService(WorkspaceService)
const initialization = useService(InitializationService)
const newSendRequest = async () => {
  const document = tab.value.document
  if (document.cancelFunction) return
  if (import.meta.env.VITE_WORKBENCH_WEB) {
    try {
      await initialization.waitForRequestContext()
    } catch {
      toast.error(t("workbench.local_unavailable"))
      return
    }
    if (!tabs.getActiveTabs().value.some((tab) => tab.document === document)) return
  }
  if (document.cancelFunction) return
  const input = editingRequest(document)
  if (!input.endpoint.trim()) {
    toast.error(t("empty.endpoint"))
    return
  }
  ensureMethodInEndpoint(input)
  document.sentRequest = debugDraft(input)
  platform.analytics?.logEvent({
    type: "HOPP_REQUEST_RUN",
    platform: "rest",
    strategy: interceptorService.current.value!.id,
    workspaceType: workspaceService.currentWorkspace.value.type,
  })
  await runRESTRequest(document, { input: document.sentRequest })
}
const ensureMethodInEndpoint = (request: HoppRESTRequest) => {
  const endpoint = request.endpoint.trim()
  request.endpoint = endpoint
  if (!/^http[s]?:\/\//.test(endpoint) && !endpoint.startsWith("<<")) {
    const domain = endpoint.split(/[/:#?]+/)[0]
    if (domain === "localhost" || /([0-9]+\.)*[0-9]/.test(domain)) {
      request.endpoint = "http://" + endpoint
    } else {
      request.endpoint = "https://" + endpoint
    }
  }
}
const onPasteUrl = (e: { pastedValue: string; prevValue: string }) => {
  if (!e) return
  const pastedData = e.pastedValue
  if (isCURL(pastedData)) {
    showCurlImportModal.value = true
    curlText.value = pastedData
    const request = activeRequest.value
    urlDraft.value = {
      text: e.prevValue,
      formatted: formatURL(request),
      request,
    }
  }
}
function isCURL(curl: string) {
  return /^\s*(?:\$\s+)?curl\s/i.test(curl)
}
const cancelRequest = () => tab.value.document.cancelFunction?.()
const updateMethod = (method: string) => {
  activeRequest.value.method = method
}
const onSelectMethod = (e: Event | any) => {
  // type any because of value property not being recognized by TS in the event.target object. It is a valid property though.
  updateMethod(e.target.value)
}
const clearContent = () => {
  cancelRequest()
  const doc = tab.value.document
  if (doc.debugRequest && activeRequest.value === doc.debugRequest)
    doc.debugRequest = debugDraft({ ...doc.request, ...getDefaultRESTRequest(), id: doc.request.id, _ref_id: doc.request._ref_id, name: doc.request.name })
  else doc.request = getDefaultRESTRequest()
  tab.value.document.response = null
  tab.value.document.requestCancelled = false
}
const shareRequest = () => {
  invokeAction("share.request", {
    request: activeRequest.value,
  })
}
const cycleUpMethod = () => {
  const currentIndex = methods.indexOf(newMethod.value)
  if (currentIndex === -1) {
    // Most probs we are in CUSTOM mode
    // Cycle up from CUSTOM is PATCH
    updateMethod("PATCH")
  } else if (currentIndex === 0) {
    updateMethod("CUSTOM")
  } else {
    updateMethod(methods[currentIndex - 1])
  }
}
const cycleDownMethod = () => {
  const currentIndex = methods.indexOf(newMethod.value)
  if (currentIndex === -1) {
    // Most probs we are in CUSTOM mode
    // Cycle down from CUSTOM is GET
    updateMethod("GET")
  } else if (currentIndex === methods.length - 1) {
    updateMethod("GET")
  } else {
    updateMethod(methods[currentIndex + 1])
  }
}
const saveRequest = async () => {
  if (saveInProgress.value) return
  saveInProgress.value = true
  try {
    await saveCurrentRequest()
  } finally {
    saveInProgress.value = false
  }
}
const saveCurrentRequest = async () => {
  const isValidToken = await handleTokenValidation()
  if (!isValidToken) return
  const document = tab.value.document
  const saveCtx = document.saveContext
  if (!saveCtx) {
    showSaveRequestModal.value = true
    return
  }
  if (saveCtx.originLocation === "user-collection") {
    const req = requestForSave(document)
    try {
      if (saveCtx.requestIndex === undefined) {
        // requestIndex missing; prompt user to resave properly
        showSaveRequestModal.value = true
        return
      }
      // Ensure requestRefID is set in save context for active indicator
      if (!saveCtx.requestRefID && req._ref_id) {
        saveCtx.requestRefID = req._ref_id
      }
      editRESTRequest(saveCtx.folderPath, saveCtx.requestIndex, req)
      document.request = req
      await nextTick()
      document.isDirty = false
      platform.analytics?.logEvent({
        type: "HOPP_SAVE_REQUEST",
        platform: "rest",
        createdNow: false,
        workspaceType: "personal",
      })
      toast.success(`${t("request.saved")}`)
    } catch (_e) {
      tab.value.document.saveContext = undefined
      showSaveRequestModal.value = true
    }
  }
}
const request = ref<HoppRESTRequest | null>(null)
defineActionHandler("request.send-cancel", () => {
  if (design.value) return
  if (isTabResponseLoading.value) cancelRequest()
  else void newSendRequest()
})
defineActionHandler("request.reset", clearContent)
defineActionHandler("request.share-request", shareRequest)
defineActionHandler("request.method.next", cycleDownMethod)
defineActionHandler("request.method.prev", cycleUpMethod)
defineActionHandler("request-response.save", saveRequest)
defineActionHandler("request.save-as", (req) => {
  showSaveRequestModal.value = true
  if (req?.requestType === "rest" && req.request) {
    request.value = req.request
  }
})
defineActionHandler("request.method.get", () => updateMethod("GET"))
defineActionHandler("request.method.post", () => updateMethod("POST"))
defineActionHandler("request.method.put", () => updateMethod("PUT"))
defineActionHandler("request.method.delete", () => updateMethod("DELETE"))
defineActionHandler("request.method.head", () => updateMethod("HEAD"))
defineActionHandler("request.import-curl", () => {
  showCurlImportModal.value = true
})
defineActionHandler("request.show-code", () => {
  showCodegenModal.value = true
})
defineActionHandler("request.focus-url", () => {
  urlInput.value?.focus()
})
const isCustomMethod = computed(() => {
  return (
    activeRequest.value.method === "CUSTOM" ||
    !methods.includes(newMethod.value)
  )
})
const tabResults = inspectionService.getResultViewFor(tabs.currentTabID.value)
</script>
