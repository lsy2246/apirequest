<template>
  <dialog
    ref="dialog"
    :aria-labelledby="`${id}-title`"
    class="history-result-dialog border-0 bg-primary text-secondary shadow-xl"
    @click.self="dialog?.close()"
    @close="emit('close')"
  >
    <article class="flex h-full min-h-0 min-w-0 flex-col">
      <header class="shrink-0 border-b border-divider bg-primary px-4 py-3 sm:px-6">
        <div class="flex items-center justify-between gap-3">
          <h2 :id="`${id}-title`" class="text-lg font-semibold text-secondaryDark">
            {{ t("history_results.view") }}
          </h2>
          <DataPicker v-if="preview" mode="save" :payload="preview"/>
          <HoppButtonSecondary
            :title="t('action.close')"
            :icon="IconX"
            autofocus
            @click="dialog?.close()"
          />
        </div>
        <div class="mt-2 flex min-w-0 items-start gap-2 text-sm">
          <span class="shrink-0 font-semibold text-accent">{{ method }}</span>
          <code class="min-w-0 text-secondaryDark [overflow-wrap:anywhere]">{{ endpoint }}</code>
        </div>
        <div v-if="metadata" class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-secondaryLight">
          <span
            v-if="metadata.statusCode"
            class="font-semibold"
            :class="findStatusGroup(metadata.statusCode).className"
          >
            {{ metadata.statusCode }} {{ detail?.state === "saved" ? detail.metadata.statusText : "" }}
          </span>
          <span v-if="metadata.duration != null">{{ metadata.duration }} ms</span>
          <template v-if="detail?.state === 'saved'">
            <span v-if="detail.metadata.contentType" class="[overflow-wrap:anywhere]">{{ detail.metadata.contentType }}</span>
            <span>{{ formatBytes(detail.size) }}</span>
          </template>
        </div>
      </header>

      <div v-if="loading" role="status" aria-busy="true" class="flex items-center gap-2 p-4 sm:p-6">
        <HoppSmartSpinner />{{ t("ui_detail.loading_result") }}
      </div>
      <p v-else-if="error" role="alert" class="p-4 text-red-500 sm:p-6">
        {{ t("history_results.error") }}
        <HoppButtonSecondary :label="t('action.retry')" outline @click="loadResult" />
      </p>
      <p v-else-if="detail && detail.state !== 'saved'" class="p-4 text-secondaryLight sm:p-6">
        {{ t(detail.state === "cleaned" ? "history_results.cleaned" : "history_results.missing") }}
      </p>

      <template v-else-if="detail?.state === 'saved'">
        <section class="flex min-h-0 min-w-0 flex-1 flex-col">
          <div class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-divider px-4 py-2 sm:px-6">
            <HoppButtonSecondary
              v-if="preview && !downloadOnly"
              :label="t('history_results.copy_body')"
              :icon="IconCopy"
              :disabled="copying"
              @click="copy(preview)"
            />
            <HoppButtonSecondary
              v-if="!detail.bodyCleared && !previewMissing"
              :label="t('action.download_file')"
              :icon="IconDownload"
              :to="nativeWorkspace ? undefined : `${bodyURL}?download=1`"
              @click="downloadNative()"
            />
          </div>

          <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-auto overscroll-contain p-4 sm:p-6">
            <div v-if="detail.metadata.headers.length" class="relative shrink-0 rounded-md border border-divider">
              <details data-testid="history-response-headers" class="px-3 py-2">
                <summary class="cursor-pointer pr-8 text-sm font-medium text-secondaryDark">
                  {{ t("response.headers") }} ({{ detail.metadata.headers.length }})
                </summary>
                <dl class="mt-2 divide-y divide-divider rounded-md border border-divider font-mono text-xs">
                  <div
                    v-for="(header, index) in detail.metadata.headers"
                    :key="index"
                    class="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 px-3 py-2 [overflow-wrap:anywhere]"
                  >
                    <dt class="font-medium text-secondaryDark">{{ header.key }}</dt>
                    <dd>{{ header.value }}</dd>
                  </div>
                </dl>
              </details>
              <HoppButtonSecondary
                class="absolute right-1 top-0"
                :title="t('history_results.copy_headers')"
                :icon="IconCopy"
                :disabled="copying"
                @click="copy(detail.metadata.headers.map(({ key, value }) => `${key}: ${value}`).join('\n'))"
              />
            </div>
            <p v-if="detail.bodyCleared" role="status" class="text-secondaryLight">{{ t("retention.bodyCleared") }}</p>
            <p v-else-if="downloadOnly" role="status" class="text-secondaryLight">
              {{ t("history_results.preview_too_large", { limit: activePreviewLimitKiB }) }}
            </p>
            <img
              v-else-if="detail.kind === 'image'"
              :src="bodyURL"
              alt=""
              class="max-w-full self-start object-contain"
            />
            <video
              v-else-if="detail.kind === 'video'"
              :src="bodyURL"
              controls
              preload="metadata"
              class="max-h-[60vh] w-full"
            />
            <p v-else-if="detail.kind === 'file'" class="text-secondaryLight">
              {{ t("history_results.download_to_view") }}
            </p>
            <template v-else>
              <div v-if="previewLoading" role="status" aria-busy="true" class="flex items-center gap-2">
                <HoppSmartSpinner />{{ t("ui_detail.loading_result") }}
              </div>
              <p v-else-if="previewMissing" role="status" class="text-secondaryLight">
                {{ t("history_results.body_missing") }}
              </p>
              <p v-else-if="previewError" role="alert" class="text-red-500">
                {{ t("history_results.error") }}
                <HoppButtonSecondary
                  :label="t('action.retry')"
                  outline
                  @click="loadPreview(detail.kind === 'json')"
                />
              </p>
              <template v-else>
                <pre
                  v-if="preview"
                  class="whitespace-pre-wrap rounded-md border border-divider bg-primaryLight p-3 font-mono text-xs leading-relaxed text-secondaryDark [overflow-wrap:anywhere]"
                >{{ preview }}</pre>
                <p v-else class="text-secondaryLight">{{ t("history_results.empty_body") }}</p>

                <img
                  v-for="(src, index) in images"
                  :key="index"
                  :src="src"
                  alt=""
                  class="max-h-80 max-w-full self-start object-contain"
                />
                <div v-if="links.length && detail.canAttach" class="flex flex-col gap-2">
                  <div v-for="link in links" :key="link" class="flex min-w-0 items-center gap-2">
                    <span class="min-w-0 flex-1 truncate text-secondaryLight" :title="link">{{ link }}</span>
                    <HoppButtonSecondary
                      :label="t('history_results.save_file')"
                      :disabled="savingLink"
                      outline
                      @click="saveFile(link)"
                    />
                  </div>
                  <p v-if="linkError" role="alert" class="text-red-500">{{ t("history_results.error") }}</p>
                </div>
              </template>
            </template>
            <details
              v-if="detail.attachments.length"
              data-testid="history-response-files"
              class="rounded-md border border-divider px-3 py-2"
            >
              <summary class="cursor-pointer text-sm font-medium text-secondaryDark">
                {{ t("history_results.saved_files") }} ({{ detail.attachments.length }})
              </summary>
              <ul class="mt-2 flex flex-col gap-3">
                <li
                  v-for="attachment in detail.attachments"
                  :key="attachment.id"
                  class="flex min-w-0 flex-col gap-2 rounded-md border border-divider p-3"
                >
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="min-w-0 font-medium text-secondaryDark [overflow-wrap:anywhere]">{{ attachment.name }}</span>
                    <span class="text-secondaryLight">{{ formatBytes(attachment.size) }}</span>
                    <HoppButtonSecondary
                      class="ml-auto"
                      :label="t('action.download_file')"
                      :icon="IconDownload"
                      :to="nativeWorkspace ? undefined : `${attachmentURL(attachment.id)}?download=1`"
                      @click="downloadNative(attachment.id)"
                    />
                  </div>
                  <img
                    v-if="attachment.contentType.startsWith('image/')"
                    :src="attachmentURL(attachment.id)"
                    alt=""
                    class="max-h-80 max-w-full self-start object-contain"
                  />
                  <video
                    v-else-if="attachment.contentType.startsWith('video/')"
                    :src="attachmentURL(attachment.id)"
                    controls
                    preload="metadata"
                    class="max-h-80 w-full"
                  />
                </li>
              </ul>
            </details>
          </div>
        </section>

        <p v-if="downloadError" role="alert" class="shrink-0 border-t border-divider px-4 py-2 text-red-500 sm:px-6">
          {{ t("history_results.error") }}
        </p>
      </template>
    </article>
  </dialog>
</template>

<script setup lang="ts">
import DataPicker from "~/components/workbench/DataPicker.vue"
import { computed, onBeforeUnmount, onMounted, ref, useId } from "vue"
import { useClipboard } from "~/composables/clipboard"
import { useI18n } from "~/composables/i18n"
import { prettifyJSONC } from "~/helpers/editor/linting/jsoncPretty"
import findStatusGroup from "~/helpers/findStatusGroup"
import { useKeybindingDisabler } from "~/helpers/keybindings"
import { downloadNativeHistory } from "~/helpers/native-workbench-history"
import {
  formatBytes,
  historyResultAPI,
  historyResultURL,
  pendingHistoryResults,
  type HistoryResultDetail,
} from "~/helpers/workbench-history-results"
import IconCopy from "~icons/lucide/copy"
import IconDownload from "~icons/lucide/download"
import IconX from "~icons/lucide/x"

const props = defineProps<{ historyId: string; method: string; endpoint: string }>()
const emit = defineEmits<{ (event: "close"): void }>()
const t = useI18n()
const { copy, copying } = useClipboard()
const { disableKeybindings, enableKeybindings } = useKeybindingDisabler()
const id = useId()
const dialog = ref<HTMLDialogElement>()
const path = computed(() => encodeURIComponent(props.historyId))
const bodyURL = computed(() => historyResultURL(`${path.value}/body`))
const attachmentURL = (id: string) =>
  historyResultURL(`${path.value}/attachments/${encodeURIComponent(id)}`)
const detail = ref<HistoryResultDetail>()
const metadata = computed(() =>
  detail.value?.state === "saved" ? detail.value.metadata : detail.value?.summary
)
const loading = ref(true)
const error = ref(false)
const downloadError = ref(false)
const previewLoading = ref(false)
const previewError = ref(false)
const previewMissing = ref(false)
const preview = ref("")
const rejectedPreviewLimitKiB = ref<number>()
const activePreviewLimitKiB = computed(() =>
  rejectedPreviewLimitKiB.value ??
    (detail.value?.state === "saved" ? detail.value.previewLimitKiB : undefined)
)
const downloadOnly = computed(() =>
  rejectedPreviewLimitKiB.value !== undefined ||
  (detail.value?.state === "saved" &&
    BigInt(detail.value.size) > BigInt(detail.value.previewLimitKiB * 1024))
)
const images = ref<string[]>([])
const links = ref<string[]>([])
const savingLink = ref(false)
const nativeWorkspace = window.__APIREQUEST_NATIVE__ === true

async function downloadNative(attachment?: string) {
  if (!nativeWorkspace) return
  downloadError.value = false
  try {
    await downloadNativeHistory(props.historyId, attachment)
  } catch {
    downloadError.value = true
  }
}
const linkError = ref(false)
const controller = new AbortController()

function readJsonMedia(value: unknown) {
  if (typeof value === "string" && /^https?:\/\/\S+$/i.test(value)) {
    links.value = [value]
    return
  }
  const stack = [value]
  const urls = new Set<string>()
  const imageURLs: string[] = []
  while (stack.length) {
    const item = stack.pop()
    if (item === null || typeof item !== "object") continue
    for (const [key, child] of Object.entries(item)) {
      if (typeof child === "object" && child !== null) {
        stack.push(child)
      } else if (typeof child === "string") {
        if (key === "b64_json" && /^[a-z\d+/]+={0,2}$/i.test(child)) {
          const type = child.startsWith("/9j/")
            ? "jpeg"
            : child.startsWith("R0lGOD")
              ? "gif"
              : child.startsWith("UklGR")
                ? "webp"
                : "png"
          imageURLs.push(`data:image/${type};base64,${child}`)
        } else if (
          (key === "url" || key.endsWith("_url")) &&
          /^https?:\/\//i.test(child)
        ) {
          urls.add(child)
        }
      }
    }
  }
  images.value = imageURLs
  links.value = [...urls]
}

async function loadPreview(json: boolean) {
  previewError.value = false
  previewMissing.value = false
  preview.value = ""
  images.value = []
  links.value = []
  previewLoading.value = true
  try {
    const response = await fetch(bodyURL.value, {
      credentials: "omit",
      signal: controller.signal,
    })
    if (response.status === 404 || response.status === 410) {
      previewMissing.value = true
      return
    }
    if (response.status === 413) {
      const { code, limitKiB } = await response.json()
      if (code === "HISTORY_PREVIEW_TOO_LARGE") {
        rejectedPreviewLimitKiB.value = limitKiB
        return
      }
    }
    if (!response.ok) throw new Error()
    const text = await response.text()
    preview.value = text
    if (json) {
      try {
        readJsonMedia(JSON.parse(text))
        preview.value = prettifyJSONC(text)
      } catch {
        /* Preserve the original response text. */
      }
    }
    if (!json && /^https?:\/\/\S+$/i.test(text.trim())) {
      links.value = [text.trim()]
    }
  } catch {
    if (!controller.signal.aborted) previewError.value = true
  } finally {
    previewLoading.value = false
  }
}

async function loadResult() {
  loading.value = true
  error.value = false
  rejectedPreviewLimitKiB.value = undefined
  try {
    await pendingHistoryResults.get(props.historyId)
    const result = await historyResultAPI<HistoryResultDetail>(path.value, {
      signal: controller.signal,
    })
    detail.value = result
    if (
      result.state === "saved" &&
      !result.bodyCleared &&
      !downloadOnly.value &&
      (result.kind === "json" || result.kind === "text")
    ) {
      void loadPreview(result.kind === "json")
    }
  } catch {
    if (!controller.signal.aborted) error.value = true
  } finally {
    loading.value = false
  }
}

async function saveFile(url: string) {
  if (savingLink.value) return
  savingLink.value = true
  linkError.value = false
  try {
    await historyResultAPI(`${path.value}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal: controller.signal,
    })
    detail.value = await historyResultAPI<HistoryResultDetail>(path.value, {
      signal: controller.signal,
    })
  } catch {
    if (!controller.signal.aborted) linkError.value = true
  } finally {
    savingLink.value = false
  }
}

onMounted(() => {
  dialog.value?.showModal()
  disableKeybindings()
  void loadResult()
})
onBeforeUnmount(() => {
  enableKeybindings()
  controller.abort()
})
</script>

<style scoped>
.history-result-dialog {
  inset: 0;
  width: min(48rem, 100%);
  max-width: none;
  height: 100dvh;
  max-height: none;
  margin: 0 0 0 auto;
  padding: 0;
  overflow: hidden;
}

.history-result-dialog::backdrop {
  background-color: rgb(16 24 40 / 35%);
}

@media (max-width: 1023px) {
  .history-result-dialog {
    width: 100%;
  }
}
</style>
