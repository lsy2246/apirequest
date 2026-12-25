<template>
  <section class="mt-4 border-t border-dividerLight">
    <div class="flex items-center justify-between py-2">
      <h3 class="font-semibold text-secondaryDark">
        {{ t("workbench.expected_responses") }}
      </h3>
      <button
        type="button"
        class="flex items-center gap-1 rounded px-2 py-1.5 font-medium text-accent hover:bg-primaryLight"
        @click="add()"
      >
        <IconPlus class="svg-icons" />{{ t("workbench.add_response") }}
      </button>
    </div>
    <div
      v-if="current"
      class="overflow-hidden rounded-md border border-divider"
    >
      <draggable
        :model-value="tabs"
        item-key="id"
        :animation="150"
        ghost-class="opacity-40"
        direction="horizontal"
        :delay="160"
        :delay-on-touch-only="true"
        :disabled="tabs.length < 2"
        class="flex gap-1 overflow-x-auto border-b border-dividerLight bg-primaryLight px-2"
        @update:model-value="reorder"
      >
        <template #item="{ element: { id: key }, index }">
          <button
            title="拖动排序，或按 Alt + 左右方向键移动。首项为默认示例。"
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
            @keydown.alt.left.prevent="shift(index, -1)"
            @keydown.alt.right.prevent="shift(index, 1)"
            type="button"
            :aria-pressed="key === active"
            class="shrink-0 cursor-grab active:cursor-grabbing border-b-2 px-3 py-2.5 font-medium"
            :class="
              key === active
                ? 'border-accent text-accent'
                : 'border-transparent text-secondary hover:text-secondaryDark'
            "
            @click="select(key)"
          >
            {{ request.responses[key].code ?? 200
            }}<template v-if="request.responses[key].name.trim()">
              · {{ request.responses[key].name }}</template
            >
          </button>
        </template>
      </draggable>
      <div class="flex flex-wrap items-center gap-2 p-3">
        <input
          ref="nameField"
          v-model="displayName"
          :placeholder="t('workbench.response_name')"
          :aria-label="t('workbench.response_name')"
          class="min-w-24 flex-1 rounded border border-divider bg-primary px-2 py-1.5"
          @keydown.enter.prevent="nameField?.blur()"
        />
        <div
          class="status-field flex w-56 max-w-full items-stretch rounded-md border border-divider bg-primary transition hover:border-dividerDark focus-within:border-accent focus-within:ring-1 focus-within:ring-accent"
        >
          <input
            type="number"
            inputmode="numeric"
            min="1"
            max="999"
            step="1"
            required
            :aria-label="t('response.status')"
            :value="current.code ?? 200"
            class="w-12 shrink-0 rounded-l-md bg-transparent py-1.5 text-center font-medium tabular-nums text-secondaryDark outline-none invalid:text-red-500"
            @input="setStatus"
            @blur="restoreStatus"
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
          />
          <input
            v-model="current.status"
            type="text"
            :aria-label="t('workbench.status_message')"
            :placeholder="t('workbench.status_message')"
            :title="current.status"
            class="min-w-0 flex-1 border-l border-dividerLight bg-transparent px-2 text-secondaryDark outline-none"
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
          />
          <SelectRoot
            :model-value="current.code ?? 200"
            @update:model-value="applyStatus"
          >
            <SelectTrigger
              class="group flex shrink-0 items-center rounded-r-md px-2 text-secondary outline-none transition hover:bg-primaryLight focus-visible:bg-primaryLight data-[state=open]:bg-primaryLight"
              :aria-label="t('workbench.select_status_code')"
              :title="t('workbench.select_status_code')"
            >
              <IconChevronDown
                class="svg-icons shrink-0 transition-transform group-data-[state=open]:rotate-180"
              />
            </SelectTrigger>
            <SelectPortal>
              <SelectContent
                class="workbench-status-menu"
                position="popper"
                align="end"
                :side-offset="6"
                :collision-padding="12"
                :aria-label="t('workbench.select_status_code')"
              >
                <SelectViewport class="p-1">
                  <SelectItem
                    v-for="(phrase, code) in statusCodes"
                    :key="code"
                    :value="Number(code)"
                    :text-value="code + ' ' + phrase"
                    :aria-label="code + ' ' + phrase"
                    class="flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-md px-2.5 py-1.5 outline-none data-[highlighted]:bg-primaryLight data-[state=checked]:bg-primaryLight"
                  >
                    <span
                      :class="findStatusGroup(Number(code)).className"
                      class="h-1.5 w-1.5 shrink-0 rounded-full bg-current"
                      aria-hidden="true"
                    />
                    <SelectItemText class="min-w-0 flex-1">
                      <span class="mr-2 font-medium tabular-nums">{{
                        code
                      }}</span>
                      <span class="text-secondary">{{ phrase }}</span>
                    </SelectItemText>
                    <SelectItemIndicator class="shrink-0 text-accent">
                      <IconCheck class="svg-icons" />
                    </SelectItemIndicator>
                  </SelectItem>
                </SelectViewport>
              </SelectContent>
            </SelectPortal>
          </SelectRoot>
        </div>
        <button
          type="button"
          :title="t('action.duplicate')"
          :aria-label="t('action.duplicate')"
          class="rounded p-2 hover:bg-primaryLight"
          @click="add(current)"
        >
          <IconCopy class="svg-icons" />
        </button>
        <button
          type="button"
          :title="t('action.delete')"
          :aria-label="t('action.delete')"
          class="rounded p-2 text-red-500 hover:bg-primaryLight"
          @click="remove"
        >
          <IconTrash class="svg-icons" />
        </button>
      </div>
      <div class="flex gap-4 border-b border-dividerLight px-3">
        <button
          v-for="part in parts"
          :key="part"
          type="button"
          class="border-b-2 py-2"
          :class="
            panel === part
              ? 'border-accent font-medium text-accent'
              : 'border-transparent'
          "
          @click="panel = part"
        >
          {{ t(part === "body" ? "response.body" : "response.headers") }}
        </button>
      </div>
      <template v-if="panel === 'body'">
      <textarea
        v-model="current.body"
        rows="7"
        spellcheck="false"
        :aria-label="t('response.body')"
        class="block w-full resize-y bg-primary p-3 font-mono text-sm leading-6 text-secondaryDark"
      />
      </template>
      <div v-else class="p-3">
        <div
          v-for="(header, index) in current.headers"
          :key="index"
          class="mb-2 flex items-center gap-2"
        >
          <input
            v-model="header.key"
            class="min-w-0 flex-1 rounded border border-divider bg-primary p-2"
            :placeholder="t('workbench.header_key')"
          />
          <input
            v-model="header.value"
            class="min-w-0 flex-1 rounded border border-divider bg-primary p-2"
            :placeholder="t('workbench.header_value')"
          />
          <input
            :value="header.description"
            class="min-w-0 flex-1 rounded border border-divider bg-primary p-2"
            :placeholder="t('documentation.description')"
            :aria-label="t('documentation.description')"
            @input="setHeaderDescription(header, $event)"
          />
          <button
            type="button"
            class="p-2 text-red-500"
            :aria-label="t('action.delete')"
            @click="current.headers.splice(index, 1)"
          >
            <IconTrash class="svg-icons" />
          </button>
        </div>
        <button
          type="button"
          class="flex items-center gap-1 py-1 text-accent"
          @click="current.headers.push({ key: '', value: '' })"
        >
          <IconPlus class="svg-icons" />{{ t("workbench.add_header") }}
        </button>
      </div>
    </div>
  </section>
</template>
<script setup lang="ts">
import type { ExampleIntent } from "~/helpers/tab/document"
import { computed, nextTick, ref, watch } from "vue"
import draggable from "vuedraggable-es"
import { v4 as uuid } from "uuid"
import { cloneDeep } from "lodash-es"
import {
  HoppRESTResponseOriginalRequest,
  LATEST_RESPONSE_NAME,
  namedExamples,
  ValidCodes,
  type HoppRESTRequest,
  type HoppRESTRequestResponse,
  type HoppGQLRequest,
  type HoppGQLRequestResponse,
  HoppGQLResponseOriginalRequest,
} from "@apirequest/data"
import { statusCodes } from "~/helpers/utils/statusCodes"
import findStatusGroup from "~/helpers/findStatusGroup"
import {
  SelectRoot,
  SelectTrigger,
  SelectPortal,
  SelectContent,
  SelectViewport,
  SelectItem,
  SelectItemText,
  SelectItemIndicator,
} from "reka-ui"
import IconCheck from "~icons/lucide/check"
import IconChevronDown from "~icons/lucide/chevron-down"
import { useI18n } from "~/composables/i18n"
import IconPlus from "~icons/lucide/plus"
import IconCopy from "~icons/lucide/copy"
import IconTrash from "~icons/lucide/trash-2"

type Example = HoppRESTRequestResponse | HoppGQLRequestResponse

// 发布按字段是否存在决定表头。用户清空说明后，将该行恢复为只有名称和值的状态。
function setHeaderDescription(header: Example["headers"][number], event: Event) {
  const value = (event.currentTarget as HTMLInputElement).value
  if (value === "") delete header.description
  else header.description = value
}

const props = defineProps<{ exampleIntent?: ExampleIntent; modelValue: HoppRESTRequest | HoppGQLRequest }>()
const emit = defineEmits<{ consumed: [] }>()
const t = useI18n()
const request = computed(() => props.modelValue)
const parts = ["body", "headers"] as const
const panel = ref<(typeof parts)[number]>("body")
const keys = computed(() => namedExamples<Example>(request.value.responses).map(([id]) => id))
function original(value: Example["originalRequest"] | HoppRESTRequest | HoppGQLRequest) {
  return "query" in value ? HoppGQLResponseOriginalRequest.parse(value) : HoppRESTResponseOriginalRequest.parse(value)
}
const tabs = computed(() => keys.value.map((id) => ({ id })))
// 编辑排序只改变示例位置，保留来源标识，排除自动保存的最近响应。
function reorder(ordered: { id: string }[]) {
  const ids = new Set(keys.value)
  if (ordered.length !== ids.size || !ordered.every(({ id }) => ids.delete(id))) return
  selected.value = active.value
  ordered.forEach(({ id }, position) => {
    const example = request.value.responses[id]
    example.position = position
  })
}
function shift(index: number, delta: number) {
  const ordered = [...tabs.value]
  const to = index + delta
  if (to < 0 || to >= ordered.length) return
  ordered.splice(to, 0, ...ordered.splice(index, 1))
  reorder(ordered)
}
const selected = ref("")
const active = computed(() =>
  keys.value.includes(selected.value) ? selected.value : keys.value[0]
)
const current = computed(() =>
  active.value !== undefined ? request.value.responses[active.value] : undefined
)
const nameField = ref<HTMLInputElement>()

function select(key: string) {
  selected.value = key
  panel.value = "body"
}
// 从目录进入时操作当前标签中的示例，所有改动随接口一起保存。
watch(() => props.exampleIntent, intent => {
  if (!intent) return
  emit("consumed")
  if (typeof intent !== "string" && intent.action === "add") return void add()
  const key = typeof intent === "string" ? intent : intent.key
  if (!keys.value.includes(key)) return
  select(key)
  if (typeof intent !== "string") {
    if (intent.action === "copy") return void add(current.value)
    remove()
  }
  nextTick(() => nameField.value?.focus())
}, { immediate: true })
async function add(source?: Example) {
  const responses = request.value.responses
  const base = source
    ? source.name + " " + t("workbench.response_copy")
    : t("workbench.response_default")
  let name = base
  let n = 2
  while (Object.hasOwn(responses, name)) name = base + " " + n++
  responses[name] = {
    name,
    exampleID: uuid(),
    code: source?.code ?? 200,
    status: source?.status ?? "OK",
    headers: source
      ? cloneDeep(source.headers)
      : [{ key: "Content-Type", value: "application/json" }],
    body: source?.body ?? "{\n  \n}",
    ...(source && "operationName" in source ? { operationName: source.operationName, operationType: source.operationType } : {}),
    originalRequest: original(source?.originalRequest ?? request.value),
  } as Example
  reorder(tabs.value)
  select(name)
  await nextTick()
  nameField.value?.select()
}
// The label is free text. Allocate a distinct map key even for unnamed or
// identically named examples, keeping the automatic response key reserved.
const displayName = computed({
  get: () => current.value?.name ?? "",
  set(name: string) {
    const response = current.value
    if (!response) return
    const responses = request.value.responses
    const previous = active.value
    const base = name.trim() || "HTTP " + (response.code ?? 200)
    let key = base
    let n = 2
    while (
      key !== previous &&
      (key === LATEST_RESPONSE_NAME || key in responses)
    )
      key = base + " " + n++
    response.name = name
    if (key === previous) return
    // 示例首次重命名时保留原标识，已有用例和规则仍能找到它。
    response.exampleID ??= previous
    request.value.responses = Object.fromEntries(
      Object.entries(responses).map(([id, item]) => [
        id === previous ? key : id,
        item,
      ])
    )
    selected.value = key
  },
})
function setStatus(event: Event) {
  const input = event.target as HTMLInputElement
  if (/^\d{1,3}$/.test(input.value)) applyStatus(input.valueAsNumber)
}
function applyStatus(code: number) {
  if (!current.value || !ValidCodes.safeParse(code).success) return
  const response = current.value
  if (
    !response.status ||
    response.status === statusCodes[response.code ?? 200]
  ) {
    response.status = statusCodes[code] ?? ""
  }
  response.code = code
}
function restoreStatus(event: Event) {
  const input = event.target as HTMLInputElement
  input.value = String(current.value?.code ?? 200)
}
function remove() {
  const index = keys.value.indexOf(active.value)
  delete request.value.responses[active.value]
  select(keys.value[index] ?? keys.value[index - 1] ?? "")
  if (keys.value.length) reorder(tabs.value)
}
</script>

<style scoped>
.status-field input {
  appearance: textfield;
}
.status-field input::-webkit-inner-spin-button,
.status-field input::-webkit-outer-spin-button {
  appearance: none;
  margin: 0;
}
</style>

<style>
.workbench-status-menu {
  z-index: 10020;
  width: min(18rem, var(--reka-select-content-available-width));
  max-height: min(17rem, var(--reka-select-content-available-height));
  overflow: hidden;
  border: 1px solid var(--divider-color);
  border-radius: 9px;
  background: var(--popover-color);
  color: var(--secondary-dark-color);
  box-shadow: var(--workbench-shadow);
  font: var(--font-size-body) / var(--line-height-body) var(--font-sans);
}
</style>
