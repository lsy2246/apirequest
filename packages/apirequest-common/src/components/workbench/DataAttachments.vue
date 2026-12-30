<template>
  <section class="attachments" :aria-label="name">
    <header>
      <strong>{{ name }}{{ required ? " *" : "" }}</strong>
    </header>
    <input
      hidden
      ref="input"
      :aria-label="name"
      type="file"
      :disabled="busy"
      @change="select"
    />
    <button
      type="button"
      class="pick"
      :class="{ dragging }"
      :disabled="busy"
      @click="input?.click()"
      @dragover.prevent="dragging = true"
      @dragleave="dragging = false"
      @drop.prevent="drop"
    >
      <Upload />
      <span>{{ modelValue ? "替换文件" : "选择文件" }}</span>
      <small>可拖入一个文件 · 最多 {{ maxMiB }} MiB</small>
    </button>
    <div v-if="modelValue" class="item">
      <Attachment />
      <span :title="fileName">{{ fileName }}</span>
      <small
        v-if="typeof modelValue !== 'string' && !Array.isArray(modelValue)"
        >{{ size(modelValue.size) }}</small
      >
      <button
        type="button"
        :disabled="busy"
        :aria-label="'移除 ' + fileName"
        title="移除文件"
        @click="update(null)"
      >
        <X />
      </button>
    </div>
    <p v-if="message" role="alert">{{ message }}</p>
  </section>
</template>
<script lang="ts" setup>
import { ref, computed } from "vue"
import Upload from "~icons/lucide/upload"
import Attachment from "~icons/lucide/paperclip"
import X from "~icons/lucide/x"
type AttachmentValue = File | string | null | string[]
const props = defineProps<{
  modelValue: AttachmentValue
  name: string
  busy: boolean
  required?: boolean
  maxMiB: number
  files: { id: string; name: string }[]
}>()
const emit = defineEmits<{
  (event: "update:modelValue", value: AttachmentValue): void
}>()
const input = ref<HTMLInputElement>(),
  message = ref(""),
  dragging = ref(false)
const fileName = computed(() => {
  const file = props.modelValue
  if (!file) return ""
  if (typeof file !== "string" && !Array.isArray(file)) return file.name
  // 旧记录可能引用多个文件，整组保留，只有显式替换或移除时才改变引用。
  return (Array.isArray(file) ? file : [file])
    .map((id) => props.files.find((v) => v.id === id)?.name ?? "已保存的附件")
    .join("、")
})
const size = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KiB"
      : (n / 1048576).toFixed(1) + " MiB"
function update(value: AttachmentValue) {
  if (props.busy) return
  message.value = ""
  emit("update:modelValue", value)
}
function add(files: File[]) {
  if (!files.length || props.busy) return
  if (files.length > 1) {
    message.value = "此字段只能选择一个文件"
    return
  }
  if (files.some((f) => f.size > props.maxMiB * 1024 * 1024)) {
    message.value = "单个文件不能超过 " + props.maxMiB + " MiB"
    return
  }
  update(files[0])
}
function select() {
  add(Array.from(input.value?.files ?? []))
  // 重置原生选择器，允许移除之后再次选取同一个文件。
  if (input.value) input.value.value = ""
}
function drop(event: DragEvent) {
  dragging.value = false
  add(Array.from(event.dataTransfer?.files ?? []))
}
</script>
<style scoped>
.attachments {
  display: grid;
  gap: 7px;
  grid-template-columns: minmax(0, 1fr);
  margin: 15px 0 18px;
}
header,
.item,
.pick,
button {
  display: flex;
  align-items: center;
  gap: 8px;
}
header strong {
  font-weight: 500;
  overflow-wrap: anywhere;
}
small,
svg {
  color: var(--secondary-light-color);
}
small {
  font-size: 12px;
}
button {
  cursor: pointer;
  padding: 4px;
  color: var(--secondary-color);
}
button:disabled {
  cursor: default;
  opacity: 0.6;
}
.pick {
  border: 1px dashed var(--divider-color);
  padding: 15px 12px;
  background: var(--primary-light-color);
  border-radius: 8px;
  flex-wrap: wrap;
  justify-content: center;
}
.pick span,
.pick svg,
button:hover,
button:hover svg {
  color: var(--accent-color);
}
.pick:hover,
.dragging {
  border-color: var(--accent-color);
}
.dragging > * {
  pointer-events: none;
}
.item {
  border: 1px solid var(--divider-color);
  padding: 4px 8px;
  border-radius: 7px;
}
.item span {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
}
svg {
  height: 15px;
  width: 15px;
  flex: none;
}
[role="alert"] {
  color: #dc4545;
}
</style>
