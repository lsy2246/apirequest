<template>
  <button type="button" class="data-trigger" :title="title" @click.stop="open">
    <Database />{{ title }}
  </button>
  <dialog ref="dialog" @click.stop @close="preview = ''">
    <form @submit.prevent.stop="submit">
      <header>
        <strong>{{ title }}</strong
        ><button type="button" aria-label="关闭" @click="dialog?.close()">
          ×
        </button>
      </header>
      <label
        >数据表<DataSelect
          v-model="code"
          label="数据表"
          :options="
            tables.map((t) => ({
              label: [t.folder, t.name].filter(Boolean).join(' / '),
              value: t.code,
            }))
          "
          @update:model-value="reset"
      /></label>
      <p v-if="!tables.length && !busy">请先在「数据」中新建表。</p>
      <template v-if="table">
        <label v-if="mode === 'doc'"
          >插入内容<select v-model="kind">
            <option value="field">字段值或附件</option>
            <option value="row">记录示例</option>
            <option value="schema">字段说明</option>
          </select></label
        >
        <template v-if="mode !== 'save' && kind !== 'schema'">
          <label
            >选择记录<select v-model="method">
              <option value="first">第一条</option>
              <option value="last">最新一条</option>
              <option value="random">随机</option>
              <option v-if="mode === 'request'" value="next">顺序循环</option>
              <option value="id">指定记录</option>
              <option value="where">按条件</option>
            </select></label
          >
          <template v-if="method === 'id'">
            <div class="search">
              <input
                v-model="search"
                placeholder="输入 ID 或记录内容"
                @keydown.enter.prevent="lookup"
              /><button type="button" @click="lookup">查找</button>
            </div>
            <DataSelect v-model="record" label="记录" :options="matches" />
          </template>
          <template v-if="method === 'where'">
            <DataSelect v-model="key" label="筛选字段" :options="fields" />
            <input v-model="condition" placeholder="字段等于此值" />
          </template>
        </template>
        <label v-if="kind === 'field'"
          >字段<DataSelect v-model="field" label="字段" :options="fields"
        /></label>
        <template v-if="mode === 'request'">
          <label
            >插入位置<select v-model="target">
              <option value="copy">复制引用</option>
              <option value="url">追加到 URL</option>
              <option value="param">新增查询参数</option>
              <option value="header">新增请求头</option>
              <option value="body">追加到正文</option>
            </select></label
          >
          <input
            v-if="['param', 'header'].includes(target)"
            v-model="name"
            :placeholder="field"
            aria-label="参数名"
          />
          <code>{{ token }}</code>
        </template>
        <template v-if="mode === 'doc'"
          ><p>
            预览读取当前数据，插入后保存快照。发布文档时，读者能看到这份内容。
          </p>
          <button type="button" @click="inspect">刷新预览</button></template
        >
        <p v-if="mode === 'save'">
          只写入下方正文。请选择文本或 JSON 字段，并检查是否包含敏感内容。
        </p>
        <pre v-if="preview">{{ preview.slice(0, 1800) }}</pre>
      </template>
      <p role="alert" v-if="error">{{ error }}</p>
      <footer>
        <button type="button" @click="dialog?.close()">取消</button>
        <button
          class="primary"
          :disabled="
            busy ||
            !table ||
            (!field && kind === 'field') ||
            (method === 'id' && !record && kind !== 'schema')
          "
        >
          {{
            mode === "doc"
              ? "插入快照"
              : mode === "save"
                ? "写入记录"
                : target === "copy"
                  ? "复制引用"
                  : "插入引用"
          }}
        </button>
      </footer>
    </form>
  </dialog>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue"
import Database from "~icons/lucide/database"
import DataSelect from "./DataSelect.vue"
import { tablesAPI, types, convert, type Table } from "~/helpers/data-tables"
import { encodeDataWhere, selectDataRow } from "@apirequest/data"
const props = defineProps<{
  mode: "request" | "doc" | "save"
  payload?: string
}>()
const emit = defineEmits<{
  (e: "insert", value: string, position: string, key: string): void
}>()
const title = computed(() =>
  props.mode === "request"
    ? "引用数据"
    : props.mode === "doc"
      ? "插入数据"
      : "存入数据表"
)
const busy = ref(false),
  error = ref(""),
  dialog = ref<HTMLDialogElement>(),
  tables = ref<Table[]>([]),
  code = ref(""),
  field = ref(""),
  method = ref("first"),
  key = ref("id"),
  condition = ref(""),
  kind = ref("field"),
  record = ref(""),
  name = ref(""),
  target = ref("copy"),
  preview = ref(""),
  search = ref("")
const matches = ref<{ label: string; value: string }[]>([])
const table = computed(() => tables.value.find((t) => t.code === code.value))
const fields = computed(() => {
  const opts = (table.value?.fields ?? [])
    .filter((f) => props.mode !== "save" || ["json", "text"].includes(f.type))
    .map((f) => ({ label: f.name + " · " + types[f.type], value: f.name }))
  if (props.mode !== "save") opts.push({ label: "id", value: "id" })
  return opts
})
const selector = computed(() => {
  if (method.value === "id") return "id_" + record.value
  if (method.value !== "where") return method.value
  const f = table.value?.fields.find((f) => f.name === key.value)
  try {
    return encodeDataWhere(
      key.value,
      f ? convert(condition.value, f) : condition.value
    )
  } catch {
    return ""
  }
})
const token = computed(
  () => "<<db." + code.value + "." + selector.value + "." + field.value + ">>"
)
async function attempt(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ""
  try {
    await action()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
function reset() {
  method.value = "first"
  field.value = fields.value[0]?.value ?? ""
  matches.value = []
  record.value = ""
  search.value = ""
  key.value = "id"
  condition.value = ""
  name.value = ""
  kind.value = "field"
}
function open() {
  dialog.value?.showModal()
  preview.value = props.payload ?? ""
  attempt(async () => {
    tables.value = await tablesAPI({ op: "tables" })
    if (!table.value) code.value = tables.value[0]?.code ?? ""
    reset()
  })
}
watch([token, kind], () => {
  if (props.mode === "doc") preview.value = ""
})
watch(method, (m) => {
  if (m === "id") lookup()
})
function lookup() {
  attempt(async () => {
    const reply = await tablesAPI({
      op: "find",
      table: code.value,
      search: search.value,
      limit: 100,
    })
    matches.value = reply.items.map((r: any) => ({
      label: r.id + " · " + JSON.stringify(r).slice(0, 90),
      value: r.id,
    }))
    record.value = matches.value[0]?.value ?? ""
  })
}
let snapshot = ""
async function readSnapshot() {
  const t = table.value!
  if (!selector.value) throw Error("请检查筛选值")
  const row =
    kind.value === "schema"
      ? null
      : await selectDataRow(t.code, selector.value, tablesAPI)
  if (!row && kind.value !== "schema") throw Error("没有符合条件的记录")
  const f = t.fields.find((f) => f.name === field.value)
  const value =
    kind.value === "schema"
      ? t.fields
      : kind.value === "row"
        ? row
        : row[field.value]
  if (value === undefined) throw Error("字段没有值")
  if (kind.value === "field" && f && f.type==="file") {
    const parts: string[] = [],
      labels: string[] = []
    for (const id of Array.isArray(value) ? value : [value]) {
      const file = await tablesAPI({ op: "download", table: t.code, id })
      const mime = String(file.mime)
      if (
        !/^(image\/(png|jpeg|gif|webp)|audio\/(mpeg|ogg|wav)|video\/(mp4|webm))$/.test(
          mime
        )
      )
        throw Error("仅支持常见图片、音频或视频快照")
      const tag = mime.startsWith("image") ? "img" : mime.split("/")[0]
      parts.push(
        "<" +
          tag +
          ' controls src="data:' +
          mime +
          ";base64," +
          file.base64 +
          '">' +
          (tag === "img" ? "" : "</" + tag + ">")
      )
      labels.push(file.name)
    }
    preview.value = labels.join(", ")
    snapshot = parts.join("\n\n")
  } else {
    preview.value = JSON.stringify(value, null, 2)
    const fence = "~".repeat(
      Math.max(
        3,
        ...(preview.value.match(/~+/g) || []).map((v) => v.length + 1)
      )
    )
    snapshot = fence + "json\n" + preview.value + "\n" + fence
  }
}
function inspect() {
  attempt(readSnapshot)
}
function submit() {
  attempt(async () => {
    if (props.mode === "save") {
      const f = table.value!.fields.find((f) => f.name === field.value)!
      const raw = props.payload ?? ""
      if (!raw) throw Error("没有可保存的正文")
      await tablesAPI({
        op: "insert",
        table: code.value,
        data: { [f.name]: f.type === "json" ? JSON.parse(raw) : raw },
      })
    } else if (props.mode === "doc") {
      if (!preview.value) await readSnapshot()
      emit("insert", "\n\n" + snapshot + "\n", "doc", "")
    } else {
      if (!selector.value) throw Error("请检查筛选值")
      if (target.value === "copy")
        await navigator.clipboard.writeText(token.value)
      else emit("insert", token.value, target.value, name.value || field.value)
    }
    dialog.value?.close()
  })
}
</script>
<style scoped>
.data-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  padding: 6px 10px;
  color: var(--accent-color);
  font-size: 13px;
}
dialog {
  margin: auto;
  padding: 20px;
  border: 1px solid var(--divider-color);
  border-radius: 12px;
  color: var(--secondary-color);
  background: var(--primary-color);
  width: min(92vw, 460px);
  max-height: 85vh;
  white-space: normal;
  text-align: left;
  font-weight: 400;
}
dialog::backdrop {
  background: #16213566;
}
form,
label {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1fr);
}
label {
  gap: 5px;
}
header,
footer,
.search {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}
footer {
  justify-content: flex-end;
}
strong {
  font-size: 16px;
}
input,
select,
dialog button {
  min-width: 0;
  border: 1px solid var(--divider-color);
  background: var(--primary-color);
  border-radius: 7px;
  padding: 7px 10px;
  color: inherit;
}
input {
  flex: 1;
}
.primary {
  background: var(--accent-color);
  color: white;
}
button:disabled {
  opacity: 0.55;
}
pre,
code {
  overflow: auto;
  max-height: 150px;
  background: var(--primary-light-color);
  padding: 8px;
}
[role="alert"] {
  color: #dc4545;
}
</style>
