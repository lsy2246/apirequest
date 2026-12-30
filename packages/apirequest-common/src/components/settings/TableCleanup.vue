<template>
  <details class="table-rules" @toggle="open">
    <summary>数据表变更历史 <span>按表保留 · 默认不自动删除</span></summary>
    <p>
      全局规则分别应用到每张表。达到任一上限就清理较早的历史，填 0
      表示不限。记录本身的有效期在表设置中管理。
    </p>
    <fieldset v-if="values" :disabled="busy">
      <label
        >规则范围
        <select v-model="id">
          <option value="">全局默认</option>
          <option v-for="t in tables" :key="t.id" :value="t.id">
            {{ t.name }}（{{ t.code }}）
          </option>
        </select>
      </label>
      <label v-if="id"
        >使用规则
        <select v-model="mode">
          <option value="inherit">沿用全局</option>
          <option value="custom">单独设置</option>
          <option value="exclude">排除这张表</option>
        </select>
      </label>
      <template v-if="rule">
        <fieldset :disabled="!!id && mode === 'inherit'">
          <label
            ><input type="checkbox" v-model="rule.enabled" />启用自动清理</label
          >
          <label
            >天数<input type="number" min="0" v-model.number="rule.days"
          /></label>
          <label
            >条数<input type="number" min="0" v-model.number="rule.count"
          /></label>
          <label
            >容量（MiB）<input type="number" min="0" v-model.number="rule.miB"
          /></label>
        </fieldset>
      </template>
      <button type="button" :disabled="!dirty" @click="save">保存规则</button>
      <button type="button" @click="load">
        {{ dirty ? "放弃修改" : "刷新" }}
      </button>
      <p v-if="!id">
        选择一张表可预览并手动清理。自动清理按「限制与容量」中的清理间隔运行。
      </p>
      <template v-else-if="rule">
        <button type="button" :disabled="dirty" @click="estimate">
          预览手动清理
        </button>
        <p v-if="preview">
          本次将永久删除 {{ preview.count }} 条历史（{{
            formatBytes(String(preview.bytes))
          }}）。仅由这些历史引用的附件将在超过未引用保留时间后回收。
        </p>
        <button
          type="button"
          v-if="preview?.count"
          class="text-red-500"
          @click="clean"
        >
          确认永久删除 {{ preview.count }} 条历史
        </button>
      </template>
    </fieldset>
    <p v-if="message" role="status">{{ message }}</p>
    <button v-if="!values && !busy" type="button" @click="load">重试</button>
  </details>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue"
import { tablesAPI, type Table } from "~/helpers/data-tables"
import { formatBytes } from "~/helpers/workbench-history-results"
import { tablePolicy } from "@apirequest/data"
type Rule = { enabled: boolean; days: number; count: number; miB: number }
type Policy = Rule & { overrides: Record<string, Rule | null> }
const values = ref<Policy>(),
  tables = ref<Table[]>([]),
  id = ref(""),
  busy = ref(false),
  message = ref("")
const saved = ref(""),
  preview = ref<{ count: number; bytes: number }>()
let revision = 0
const dirty = computed(() => JSON.stringify(values.value) !== saved.value)
const mode = computed({
  get: () =>
    !id.value || !Object.hasOwn(values.value!.overrides, id.value)
      ? "inherit"
      : values.value!.overrides[id.value]
        ? "custom"
        : "exclude",
  set: (v: string) => {
    const { overrides, ...global } = values.value!
    if (v === "inherit") delete overrides[id.value]
    else overrides[id.value] = v === "exclude" ? null : global
  },
})
const rule = computed(
  () =>
    values.value &&
    (mode.value === "inherit" ? values.value : values.value.overrides[id.value])
)
watch(
  [id, values],
  () => {
    preview.value = undefined
    message.value = ""
  },
  { deep: true, flush: "sync" }
)
function open(e: Event) {
  if ((e.target as HTMLDetailsElement).open && !values.value) load()
}
async function run(fn: () => Promise<void>) {
  busy.value = true
  message.value = ""
  try {
    await fn()
  } catch (e) {
    message.value = String(e)
    preview.value = undefined
  } finally {
    busy.value = false
  }
}
function update(result: { values: Policy; revision: number }) {
  values.value = result.values
  revision = result.revision
  saved.value = JSON.stringify(values.value)
}
function load() {
  return run(async () => {
    const [policy, items] = await Promise.all([
      tablesAPI({ op: "retention" }),
      tablesAPI({ op: "tables" }),
    ])
    tables.value = items
    id.value = ""
    update(policy)
  })
}
function save() {
  return run(async () => {
    update(
      await tablesAPI({
        op: "saveRetention",
        revision,
        values: tablePolicy(values.value),
      })
    )
    message.value = "规则已保存"
  })
}
const code = () => tables.value.find((t) => t.id === id.value)?.code
function estimate() {
  return run(async () => {
    preview.value = await tablesAPI({ op: "cleanupPreview", table: code() })
  })
}
function clean() {
  return run(async () => {
    const n = await tablesAPI({
      op: "cleanup",
      table: code(),
      preview: preview.value,
    })
    preview.value = undefined
    message.value = "已删除 " + n + " 条历史"
  })
}
</script>
<style scoped>
.table-rules {
  border-top: 1px solid var(--divider-color);
  margin-top: 1.5rem;
  padding: 1rem 0;
}
summary,
button {
  cursor: pointer;
  font-weight: 600;
}
summary span,
p {
  font-weight: 400;
  color: var(--secondary-light-color);
  line-height: 1.6;
}
fieldset,
label {
  display: flex;
  gap: 0.65rem;
  align-items: center;
  flex-wrap: wrap;
}
fieldset,
p {
  margin: 0.7rem 0;
  flex-basis: 100%;
}
select,
input[type="number"],
button {
  border: 1px solid var(--divider-color);
  border-radius: 0.35rem;
  background: var(--primary-color);
  padding: 0.4rem 0.65rem;
}
input[type="number"] {
  width: 7rem;
}
button:disabled,
input:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
