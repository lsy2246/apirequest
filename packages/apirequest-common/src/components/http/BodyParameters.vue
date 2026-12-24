<template>
  <div class="body-form-table multipart flex flex-1 flex-col" :class="{ 'with-content-type': showContentType, 'with-description': fieldOwner }">
    <div class="body-form-head sticky top-upperMobileStickyFold z-10 border-b border-dividerLight bg-primary sm:top-upperMobileTertiaryStickyFold">
      <span v-if="isBulkEditing" class="bulk-label">{{ t("state.bulk_mode") }}</span>
      <template v-else>
        <span aria-hidden="true" />
        <span>{{ t("request.form_name") }}</span>
        <span class="kind-label">{{ t("request_case.form_kind") }}</span>
        <span>{{ t("request.form_value") }}</span>
        <span v-if="showContentType" class="part-content-type">{{ t("request.content_type") }}</span>
        <span v-if="fieldOwner" class="part-description">{{ t("count.description") }}</span>
      </template>
      <div class="form-actions">
        <button
          v-if="!isBulkEditing"
          type="button"
          class="grid h-8 w-8 place-items-center rounded hover:bg-primaryDark"
          :class="{ 'text-accent': showContentType }"
          :aria-pressed="showContentType"
          :title="t('request.show_content_type')"
          :aria-label="t('request.show_content_type')"
          @click="body.showIndividualContentType = !showContentType"
        >
          <IconColumns class="h-4 w-4" />
        </button>
        <HoppButtonSecondary
          v-tippy="{ theme: 'tooltip' }"
          :title="t('action.clear_all')"
          :icon="IconTrash2"
          @click="clearContent"
        />
        <HoppButtonSecondary
          v-if="isBulkEditing"
          v-tippy="{ theme: 'tooltip' }"
          :title="t('state.linewrap')"
          :class="{ '!text-accent': wrapLines }"
          :icon="IconWrapText"
          @click.prevent="
            toggleNestedSetting('WRAP_LINES', 'multipartFormdata')
          "
        />
        <HoppButtonSecondary
          v-tippy="{ theme: 'tooltip' }"
          :title="t('state.bulk_mode')"
          :class="{ '!text-accent': isBulkEditing }"
          :icon="IconBulkEdit"
          @click="toggleBulkEdit"
        />
        <HoppButtonSecondary
          v-if="!isBulkEditing"
          v-tippy="{ theme: 'tooltip' }"
          :title="t('add.new')"
          :icon="IconPlus"
          @click="addBodyParam"
        />
      </div>
    </div>

    <draggable
      v-if="!isBulkEditing"
      v-model="workingParams"
      item-key="id"
      animation="250"
      handle=".draggable-handle"
      draggable=".draggable-content"
      ghost-class="cursor-move"
      chosen-class="bg-primaryLight"
      drag-class="cursor-grabbing"
      :move="
        (event: DragDropEvent) => isDragDropAllowed(event, workingParams.length)
      "
    >
      <template #item="{ element: { entry }, index }">
        <div
          class="body-form-row draggable-content group divide-x divide-dividerLight border-b border-dividerLight"
        >
          <span>
            <HoppButtonSecondary
              v-tippy="{
                theme: 'tooltip',
                delay: [500, 20],
                content:
                  index !== workingParams?.length - 1
                    ? t('action.drag_to_reorder')
                    : null,
              }"
              :icon="IconGripVertical"
              class="opacity-0"
              :class="{
                'draggable-handle cursor-grab group-hover:opacity-100':
                  index !== workingParams?.length - 1,
              }"
              tabindex="-1"
            />
          </span>
          <SmartEnvInput
            v-model="entry.key"
            :class="{ 'opacity-50': !entry.active }"
            :placeholder="t('count.key')"
            :auto-complete-env="true"
            :envs="envs"
            @change="
              updateBodyParam(index, {
                key: $event,
                value: entry.value,
                active: entry.active,
                isFile: entry.isFile,
                contentType: entry.contentType,
              })
            "
          />
          <FieldKindSelect
            compact
            class="flex items-center px-1"
            :class="{ 'opacity-50': !entry.active }"
            :label="`${t('request_case.form_kind')} ${index + 1}`"
            :model-value="entry.isFile ? 'file' : 'text'"
            :options="fieldKinds"
            @update:model-value="switchKind(index, $event)"
          />
          <div
            v-if="entry.isFile"
            class="flex flex-wrap items-center gap-1 px-2 py-1"
            :class="{ 'opacity-50': !entry.active }"
          >
            <span
              v-for="(file, fileIndex) in selectedFiles(entry)"
              :key="fileIndex"
              class="inline-flex max-w-full items-center gap-1 rounded bg-primaryLight px-2 py-1"
            >
              <span class="truncate" :title="fileName(file)">{{ fileName(file) }}</span>
              <button
                type="button"
                class="shrink-0 text-secondary hover:text-red-500"
                :aria-label="`${t('collection_runner.remove_file')} ${fileName(file)}`"
                @click="removeFile(index, entry, fileIndex)"
              >
                <IconX class="h-4 w-4" />
              </button>
            </span>
            <label class="cursor-pointer rounded px-2 py-1 text-accent hover:bg-primaryLight focus-within:ring-1 focus-within:ring-accent">
              <input
                type="file"
                multiple
                class="sr-only"
                @change="setRequestAttachment(index, entry, $event)"
              />
              {{ entry.value.some(Boolean) ? t("request_case.replace_file") : t("action.choose_file") }}
            </label>
          </div>
          <span v-else class="flex">
            <SmartEnvInput
              v-model="entry.value"
              :class="{ 'opacity-50': !entry.active }"
              :placeholder="t('count.value')"
              :auto-complete-env="true"
              :envs="envs"
              @change="
                updateBodyParam(index, {
                  key: entry.key,
                  value: $event,
                  active: entry.active,
                  isFile: entry.isFile,
                  contentType: entry.contentType,
                })
              "
            />
          </span>
          <span v-if="showContentType" class="part-content-type flex">
            <SmartEnvInput
              v-model="entry.contentType"
              :placeholder="t('request.auto_type')"
              :auto-complete-env="true"
              :auto-complete-source="autoCompleteContenTypes"
              :envs="envs"
              :class="{ 'opacity-50': !entry.active }"
              @change="
                updateBodyParam(index, {
                  key: entry.key,
                  value: entry.value,
                  active: entry.active,
                  isFile: entry.isFile,
                  contentType: $event,
                })
              "
            />
          </span>
          <div v-if="fieldOwner" class="part-description flex">
            <FieldControl v-if="entry.key" :name="entry.key" :request="fieldOwner" />
          </div>
          <div class="form-actions divide-x divide-dividerLight">
            <HoppButtonSecondary
              v-tippy="{ theme: 'tooltip' }"
              :title="
                entry.hasOwnProperty('active')
                  ? entry.active
                    ? t('action.turn_off')
                    : t('action.turn_on')
                  : t('action.turn_off')
              "
              :icon="
                entry.hasOwnProperty('active')
                  ? entry.active
                    ? IconCheckCircle
                    : IconCircle
                  : IconCheckCircle
              "
              color="green"
              @click="
                updateBodyParam(index, {
                  key: entry.key,
                  value: entry.value,
                  active: entry.hasOwnProperty('active')
                    ? !entry.active
                    : false,
                  isFile: entry.isFile,
                  contentType: entry.contentType,
                })
              "
            />
            <HoppButtonSecondary
              v-tippy="{ theme: 'tooltip' }"
              :title="t('action.remove')"
              :icon="IconTrash"
              color="red"
              @click="deleteBodyParam(index)"
            />
          </div>
        </div>
      </template>
    </draggable>

    <div v-else-if="isBulkEditing" class="h-full relative flex flex-col flex-1">
      <div ref="bulkEditor" class="absolute inset-0"></div>
    </div>

    <HoppSmartPlaceholder
      v-if="workingParams.length === 0 && !isBulkEditing"
      :src="`/images/states/${colorMode.value}/upload_single_file.svg`"
      :alt="`${t('empty.body')}`"
      :text="t('empty.body')"
    >
      <template #body>
        <HoppButtonSecondary
          :label="`${t('add.new')}`"
          filled
          :icon="IconPlus"
          @click="addBodyParam"
        />
      </template>
    </HoppSmartPlaceholder>
  </div>
</template>

<script setup lang="ts">
import { inject } from "vue"
import { fieldOwnerKey } from "../workbench/reference/owner"
import FieldKindSelect from "../workbench/Select.vue"
import FieldControl from "../workbench/reference/Control.vue"
const fieldOwner = inject(fieldOwnerKey, undefined)
import IconColumns from "~icons/lucide/columns-2"
import IconX from "~icons/lucide/x"
import IconTrash2 from "~icons/lucide/trash-2";
import IconPlus from "~icons/lucide/plus";
import IconGripVertical from "~icons/lucide/grip-vertical";
import IconCheckCircle from "~icons/lucide/check-circle";
import IconCircle from "~icons/lucide/circle";
import IconTrash from "~icons/lucide/trash";
import IconBulkEdit from "~icons/lucide/edit";
import IconWrapText from "~icons/lucide/wrap-text";
import { reactive, ref, watch, computed } from "vue";
import { pipe } from "fp-ts/function";
import * as A from "fp-ts/Array";
import { FormDataKeyValue, HoppRESTReqBody, parseRawKeyValueEntriesE } from "@apirequest/data";
import { isEqual, clone } from "lodash-es";
import draggable from "vuedraggable-es";
import { pluckRef } from "@composables/ref";
import { useI18n } from "@composables/i18n";
import { useUndoToast } from "~/composables/undo-toast";
import { useColorMode } from "@composables/theming";
import { useVModel } from "@vueuse/core";
import { AggregateEnvironment } from "~/newstore/environments";
import { useCodemirror } from "~/composables/codemirror";
import { useNestedSetting } from "~/composables/settings";
import { toggleNestedSetting } from "~/newstore/settings";
import * as E from "fp-ts/Either";
import linter from "~/helpers/editor/linting/rawKeyValue";
import { isDragDropAllowed, DragDropEvent } from "~/helpers/dragDropValidation";

type Body = HoppRESTReqBody & { contentType: "multipart/form-data" }

const props = defineProps<{
  modelValue: Body
  envs?: AggregateEnvironment[]
  // Embed-only codemirror scope — `envs` alone must keep workspace editors live
  scopedEnvs?: AggregateEnvironment[]
}>()

const emit = defineEmits<{
  (e: "update:modelValue", val: Body): void
}>()

const body = useVModel(props, "modelValue", emit)
// 只控制列的可见性，展示默认值时保留请求原有的内容类型。
const showContentType = computed(() => body.value.showIndividualContentType !== false)

type WorkingFormDataKeyValue = {
  id: number
  entry: FormDataKeyValue
  draft?: FormDataKeyValue["value"]
}

const colorMode = useColorMode()
const t = useI18n()
const fieldKinds = computed(() => [
  { value: "text", label: t("request_case.text") },
  { value: "file", label: t("request_case.file") },
] as const)


const idTicker = ref(0)

const showUndoToast = useUndoToast()

const bodyParams = pluckRef(body, "body")

const autoCompleteContenTypes = [
  "application/atom+xml",
  "application/ecmascript",
  "application/json",
  "application/vnd.api+json",
  "application/javascript",
  "application/octet-stream",
  "application/ogg",
  "application/pdf",
  "application/postscript",
  "application/rdf+xml",
  "application/rss+xml",
  "application/soap+xml",
  "application/font-woff",
  "application/x-yaml",
  "application/xhtml+xml",
  "application/xml",
  "application/xml-dtd",
  "application/xop+xml",
  "application/zip",
  "application/gzip",
  "application/graphql",
  "application/x-www-form-urlencoded",
  "audio/basic",
  "audio/L24",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/vorbis",
  "audio/vnd.rn-realaudio",
  "audio/vnd.wave",
  "audio/webm",
  "image/gif",
  "image/jpeg",
  "image/pjpeg",
  "image/png",
  "image/svg+xml",
  "image/tiff",
  "message/http",
  "message/imdn+xml",
  "message/partial",
  "message/rfc822",
  "multipart/mixed",
  "multipart/alternative",
  "multipart/related",
  "multipart/form-data",
  "multipart/signed",
  "multipart/encrypted",
  "text/cmd",
  "text/css",
  "text/csv",
  "text/html",
  "text/plain",
  "text/vcard",
  "text/xml",
]

// The UI representation of the parameters list (has the empty end param)
const workingParams = ref<WorkingFormDataKeyValue[]>([
  {
    id: idTicker.value++,
    entry: {
      key: "",
      value: "",
      active: true,
      isFile: false,
      contentType: undefined,
    },
  },
])

// Rule: Working Params always have last element is always an empty param
watch(workingParams, (paramsList) => {
  if (
    paramsList.length > 0 &&
    paramsList[paramsList.length - 1].entry.key !== ""
  ) {
    workingParams.value.push({
      id: idTicker.value++,
      entry: {
        key: "",
        value: "",
        active: true,
        isFile: false,
      },
    })
  }
})

// 仅切换空白行的输入方式时保持请求为空，保留先选文件再填键的操作。
function formEntries(rows: WorkingFormDataKeyValue[]) {
  return rows
    .map(({ entry }) => entry)
    .filter((entry) => entry.key !== "" || (entry.isFile && entry.value.some(Boolean)))
}

watch(
  bodyParams,
  (newParamsList) => {
    if (!Array.isArray(newParamsList)) return
    const filteredWorkingParams = formEntries(workingParams.value)
    if (!isEqual(newParamsList, filteredWorkingParams)) {
      workingParams.value = pipe(
        newParamsList,
        A.map((x) => ({ id: idTicker.value++, entry: x }))
      )
    }
  },
  { immediate: true }
)

watch(workingParams, (newWorkingParams) => {
  const fixedParams = formEntries(newWorkingParams)
  if (!isEqual(bodyParams.value, fixedParams)) {
    bodyParams.value = fixedParams
  }
})

const addBodyParam = () => {
  workingParams.value.push({
    id: idTicker.value++,
    entry: {
      key: "",
      value: "",
      active: true,
      isFile: false,
    },
  })
}

const updateBodyParam = (index: number, entry: FormDataKeyValue) => {
  workingParams.value = workingParams.value.map((h, i) =>
    i === index ? { ...h, entry } : h
  )
}

const deleteBodyParam = (index: number) => {
  const paramsBeforeDeletion = clone(workingParams.value)

  if (!(
    paramsBeforeDeletion.length > 0 && index === paramsBeforeDeletion.length - 1
  )) {
    showUndoToast(() => {
      workingParams.value = paramsBeforeDeletion
    })
  }

  workingParams.value = workingParams.value.filter(
    (_, arrIndex) => arrIndex !== index
  )
}

const convertWorkingParamsToBulkEditContent = (
  params: WorkingFormDataKeyValue[]
) => {
  return (
    params
      .filter((param) => param.entry.key !== "")
      // filter out file params
      .filter((param) => !param.entry.isFile)
      .map(
        (param) =>
          `${!param.entry.active ? "#" : ""}${param.entry.key}: ${param.entry.value}`
      )
      .join("\n")
  )
}

const bulkEditor = ref<HTMLElement | null>(null)
const bulkEditContent = ref<string | undefined>(
  convertWorkingParamsToBulkEditContent(
    Array.isArray(bodyParams.value)
      ? bodyParams.value.map((entry) => ({ id: idTicker.value++, entry }))
      : []
  )
)
const isBulkEditing = ref(body.value.isBulkEditing)
const wrapLines = useNestedSetting("WRAP_LINES", "multipartFormdata")

watch(isBulkEditing, () => {
  body.value.isBulkEditing = isBulkEditing.value
})

// update working params when bulk edit content changes
watch(bulkEditContent, () => {
  if (isBulkEditing.value && bulkEditContent.value !== undefined) {
    const res = parseRawKeyValueEntriesE(bulkEditContent.value)

    if (E.isLeft(res)) {
      return
    }

    workingParams.value = [
      ...res.right.map((entry) => ({
        id: idTicker.value++,
        entry: {
          key: entry.key,
          value: entry.value,
          active: entry.active,
          isFile: false as const,
        },
      })),
      // file params are not supported in bulk edit, so we need to add them back
      ...workingParams.value.filter((param) => param.entry.isFile),
    ]
  }
})

const toggleBulkEdit = () => {
  isBulkEditing.value = !isBulkEditing.value

  if (isBulkEditing.value) {
    bulkEditContent.value = convertWorkingParamsToBulkEditContent(
      workingParams.value
    )
  } else {
    bulkEditContent.value = undefined
  }
}

useCodemirror(
  bulkEditor,
  bulkEditContent,
  reactive({
    extendedEditorConfig: {
      mode: "text/x-yaml",
      placeholder: t("state.bulk_mode_placeholder").toString(),
      lineWrapping: wrapLines,
    },
    linter,
    completer: null,
    environmentHighlights: true,
    envs: computed(() => props.scopedEnvs),
    predefinedVariablesHighlights: true,
  })
)

const clearContent = () => {
  // set params list to the initial state
  workingParams.value = [
    {
      id: idTicker.value++,
      entry: {
        key: "",
        value: "",
        active: true,
        isFile: false,
      },
    },
  ]

  // clear bulk edit content
  bulkEditContent.value = ""
  isBulkEditing.value = false
}

// 切换时仅将当前模式写入请求，另一份输入只在当前编辑行内暂存。
function switchKind(index: number, kind: string) {
  const row = workingParams.value[index]
  const { entry, draft } = row
  if ((kind === "file") === entry.isFile) return
  row.draft = entry.value
  updateBodyParam(index, kind === "file"
    ? { ...entry, isFile: true, value: Array.isArray(draft) ? draft : [] }
    : { ...entry, isFile: false, value: typeof draft === "string" ? draft : "" }
  )
}

function selectedFiles(entry: FormDataKeyValue) {
  return entry.isFile ? entry.value.filter((file): file is Blob => !!file) : []
}

function fileName(file: Blob) {
  return file instanceof File ? file.name : t("request_case.file")
}

function removeFile(index: number, entry: FormDataKeyValue, fileIndex: number) {
  const value = selectedFiles(entry)
  value.splice(fileIndex, 1)
  updateBodyParam(index, { ...entry, isFile: true, value })
}

function setRequestAttachment(index: number, entry: FormDataKeyValue, event: Event) {
  const input = event.target as HTMLInputElement
  const value = Array.from(input.files ?? [])
  if (!value.length) return
  updateBodyParam(index, { ...entry, isFile: true, value })
  // 文件名由当前行显示，清空原生选择器后也能再次选择同一文件。
  input.value = ""
}
</script>

<style scoped src="./body-form.css"></style>
