<template>
  <WorkbenchPage>
    <header class="workbench-page-header">
      <div>
        <h1 class="text-xl font-semibold text-secondaryDark">
          {{ t("workbench.data") }}
        </h1>
      </div>
      <div class="tools">
        <button @click="refresh">刷新</button>
        <button @click="folderForm()">新建文件夹</button>
        <button class="primary" @click="create()">＋ 新建表</button>
      </div>
    </header>
    <p v-if="error" role="alert">{{ error }}</p>
    <main :aria-busy="busy">
      <aside>
        <div
          v-if="drag?.folder || up(dragFolder)"
          class="move-out"
          @dragover.prevent
          @drop.prevent="move('', groups['']?.length ?? 0)"
        >
          {{ dragFolder ? "移至最外层" : "移出文件夹" }}
        </div>
        <input
          v-else
          v-model="filter"
          type="search"
          placeholder="查找表或文件夹"
          aria-label="查找表"
        />
        <section
          v-for="folder in visible"
          :key="folder"
          :style="{ paddingLeft: Math.min(depth(folder), 4) * 10 + 'px' }"
          @dragover.prevent
          @drop.prevent="move(folder, groups[folder]?.length || 0)"
        >
          <div v-if="folder" class="folder">
            <button
              draggable="true"
              @dragstart="dragFolder = folder"
              @dragend="dragFolder = ''"
              @click="toggle(folder)"
              :aria-expanded="!!filter || !collapsed.includes(folder)"
              :title="folder"
            >
              <component
                :is="!filter && collapsed.includes(folder) ? Closed : Opened"
              /><span>{{ leaf(folder) }}</span>
            </button>
            <button
              class="more"
              :aria-label="'管理 ' + folder"
              @click="folderForm(folder, true)"
            >
              •••
            </button>
          </div>
          <template v-if="filter || !collapsed.includes(folder)">
            <button
              v-for="(item, i) in groups[folder]"
              :key="item.id"
              :class="{ chosen: item.code === code, nested: !!folder }"
              :title="item.name + ' · ' + item.code"
              draggable="true"
              @dragstart="drag = item"
              @dragend="drag = undefined"
              @dragover.prevent
              @drop.stop.prevent="move(folder, i)"
              @click="pick(item.code)"
            >
              <IconTable class="h-4 w-4 shrink-0" /><span>{{ item.name }}</span
              ><small>{{ item.counts?.rows }}</small>
            </button>
          </template>
        </section>
        <p v-if="!visible.length" class="hint">没有匹配的表或文件夹</p>
      </aside>
      <article v-if="current && draft">
        <div ref="tableHeading" class="tools table-heading">
          <div class="grow">
            <strong>{{ current.name }}</strong
            ><button class="link" title="复制表代码" @click="copyCode">
              <code>{{ current.code }}</code> <CopyIcon />{{
                copied ? " 已复制" : ""
              }}
            </button>
          </div>
          <button @click="create(current)">复制表结构</button>
        </div>
        <nav>
          <button
            v-for="label in tabs"
            :key="label"
            :class="{ active: tab === label }"
            @click="change(label)"
          >
            {{ label }}
          </button>
        </nav>
        <template v-if="tab === '数据记录'">
          <div class="tools record-bar">
            <form class="tools" @submit.prevent="go(0)">
              <input
                v-model="search"
                type="search"
                placeholder="搜索记录"
              /><button aria-label="搜索记录"><Search /></button>
            </form>
            <span class="grow" />
            <button v-if="selected.length" class="danger" @click="removeRows">
              删除 {{ selected.length }} 条
            </button>
            <button @click="importer?.click()">导入</button
            ><input
              ref="importer"
              hidden
              type="file"
              accept=".csv,.json"
              @change="importData"
            />
            <DataSelect
              menu
              label="导出"
              placeholder="导出"
              model-value=""
              :options="formats"
              @update:model-value="downloadRows"
            />
            <button class="primary" @click="edit()">＋ 新增记录</button>
          </div>
          <div class="gridwrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="选择本页"
                      :checked="
                        rows.length > 0 && selected.length === rows.length
                      "
                      @change="
                        selected =
                          selected.length === rows.length
                            ? []
                            : rows.map((row) => row.id)
                      "
                    />
                  </th>
                  <th v-for="name in columns" :key="name">
                    <button @click="order(name)">
                      {{ name }}{{ sort === name ? (desc ? " ↓" : " ↑") : "" }}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows" :key="row.id" @dblclick="edit(row)">
                  <td>
                    <input
                      v-model="selected"
                      type="checkbox"
                      :value="row.id"
                      aria-label="选择记录"
                    />
                  </td>
                  <td v-for="name in columns" :key="name">
                    <button
                      v-if="name === 'id'"
                      class="link"
                      :title="row.id"
                      @click="edit(row)"
                    >
                      {{ row.id.slice(0, 8) }}…
                    </button>
                    <div
                      v-else-if="fileFields.includes(name)"
                      class="attachment-list"
                    >
                      <button
                        v-for="id in fileIds(row[name])"
                        :key="id"
                        class="link"
                        @click="openFile(id)"
                      >
                        {{ files.find((f) => f.id === id)?.name || "文件" }}
                      </button>
                    </div>
                    <span v-else :title="show(row[name])">{{
                      show(row[name])
                    }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-if="!rows.length" class="empty">
              {{
                search ? "未找到记录" : "暂无记录，可以手动新增或导入 CSV、JSON"
              }}
            </p>
          </div>
          <footer class="tools">
            <span>共 {{ total }} 条</span><span class="grow" /><button
              :disabled="page === 0"
              @click="go(page - 1)"
            >
              上一页</button
            >{{ page + 1 }} / {{ Math.max(1, Math.ceil(total / pageSize))
            }}<button
              :disabled="(page + 1) * pageSize >= total"
              @click="go(page + 1)"
            >
              下一页
            </button>
          </footer>
        </template>
        <template v-if="tab === '字段设置'">
          <div class="tools">
            <button @click="draft.fields.push({ name: '', type: 'text' })">
              ＋ 添加字段</button
            ><span class="grow" /><button class="primary" @click="saveSchema">
              保存字段
            </button>
          </div>
          <div class="schema">
            <div class="columns labels">
              <span title="字母开头，限 63 位字母、数字或下划线">字段名称</span
              ><span>字段类型</span><span>默认值</span><span>必填</span
              ><span>唯一</span><span>操作</span>
            </div>
            <div v-for="(f, i) in draft.fields" :key="i" class="fieldrow">
              <div class="columns">
                <input
                  v-model.trim="f.name"
                  maxlength="63"
                  placeholder="字母开头，最多 63 位"
                  aria-label="字段名称"
                />
                <DataSelect
                  label="字段类型"
                  :options="fieldTypes"
                  :model-value="f.type"
                  @update:model-value="changeType(f, $event)"
                />
                <select
                  v-if="['boolean', 'enum'].includes(f.type)"
                  :value="show(f.default)"
                  @change="setDefault(f, $event)"
                  aria-label="默认值"
                >
                  <option value="">无</option>
                  <option
                    v-for="v in f.type === 'boolean'
                      ? ['true', 'false']
                      : f.values"
                    :key="v"
                  >
                    {{ v }}
                  </option>
                </select>
                <span
                  v-else-if="['file', 'relation'].includes(f.type)"
                  class="muted"
                  >—</span
                >
                <input
                  v-else
                  :key="f.type"
                  :value="show(f.default)"
                  :type="f.type === 'integer' ? 'number' : 'text'"
                  :placeholder="f.type === 'time' ? 'ISO 时间' : '默认值'"
                  aria-label="默认值"
                  @change="setDefault(f, $event)"
                />
                <input v-model="f.required" type="checkbox" aria-label="必填" />
                <input
                  v-model="f.unique"
                  :disabled="f.type === 'json'"
                  type="checkbox"
                  aria-label="唯一"
                />
                <button
                  class="link danger"
                  aria-label="移除字段"
                  @click="draft.fields.splice(i, 1)"
                >
                  <Trash />
                </button>
              </div>
              <input
                v-if="f.type === 'enum'"
                :value="f.values?.join(',')"
                placeholder="枚举选项，用逗号分隔"
                @change="
                  f.values = target($event)
                    .value.split(/[,，]/)
                    .map((v) => v.trim())
                    .filter(Boolean)
                "
              />
            </div>
          </div>
          <p class="hint">
            系统自动维护 id、version、createdAt、updatedAt 和 expiresAt。
          </p>
        </template>
        <template v-if="tab === '变更历史'">
          <div v-for="c in changes" :key="c.id" class="field">
            <div class="tools">
              <strong>{{ c.action }}</strong
              ><code>{{
                c.rowId
                  ? c.rowId.slice(0, 8) + " · v" + c.version
                  : c.count + " 条"
              }}</code
              >{{ new Date(c.time).toLocaleString()
              }}<span class="grow" /><button
                v-if="c.before"
                @click="restore(c)"
              >
                恢复变更前版本
              </button>
            </div>
            <p>{{ c.source }} · {{ c.changed.join(", ") }}</p>
            <details v-if="c.before || c.after">
              <summary>查看变更</summary>
              <pre>{{
                JSON.stringify({ before: c.before, after: c.after }, null, 2)
              }}</pre>
            </details>
          </div>
          <p v-if="!changes.length" class="empty">暂无变更</p>
          <div v-if="historyPage || hasOlder" class="tools history-pages">
            <button
              :disabled="busy || historyPage === 0"
              @click="showHistory(historyPage - 1)"
            >
              上一页
            </button>
            <span>第 {{ historyPage + 1 }} 页</span>
            <button
              :disabled="busy || !hasOlder"
              @click="showHistory(historyPage + 1)"
            >
              下一页
            </button>
          </div>
        </template>
        <form
          v-if="tab === '表设置'"
          class="settings"
          @submit.prevent="saveSchema"
        >
          <div class="pair">
            <label>表名<input v-model.trim="draft.name" required /></label>
            <label
              >文件夹<DataSelect
                label="文件夹"
                v-model="draft.folder"
                :options="options"
            /></label>
          </div>
          <div class="pair retention" :class="{ custom: draft.ttlHours !== 0 }">
            <label
              >新记录保留时间
              <DataSelect
                label="新记录保留时间"
                no-search
                :options="retentionOptions"
                :model-value="draft.ttlHours === 0 ? 'forever' : 'hours'"
                @update:model-value="chooseRetention"
              />
            </label>
            <label v-if="draft.ttlHours !== 0"
              >小时数
              <input
                aria-label="小时数"
                type="number"
                v-model.number="draft.ttlHours"
                required
                min="1"
              />
            </label>
          </div>
          <div class="tools">
            <button class="primary" :disabled="busy">保存设置</button>
          </div>
          <div class="usage">
            <strong>用量</strong>
            <span
              >有效记录 {{ usage.rows ?? current.counts?.rows ?? 0 }} 条 ·
              待过期清理 {{ usage.expired ?? 0 }} 条 ·
              {{ size(usage.rowBytes) }}</span
            >
            <span
              >历史 {{ usage.history ?? 0 }} 条 ·
              {{ size(usage.historyBytes) }}</span
            >
            <span
              >附件 {{ usage.files ?? current.counts?.files ?? 0 }} 个 ·
              {{ size(usage.bytes) }}（其中未引用 {{ usage.unused ?? 0 }} 个 ·
              {{ size(usage.unusedBytes) }}）</span
            >
            <span
              >合计 {{ size(usage.totalBytes) }} ·
              按记录、历史正文及附件内容估算，不含索引</span
            >
          </div>
          <div class="tools">
            <button type="button" class="danger" @click="clearRows">
              清空记录</button
            ><span class="grow" /><button
              type="button"
              class="danger"
              @click="drop"
            >
              删除表
            </button>
          </div>
        </form>
      </article>
      <article v-else class="empty">
        <p>新建一张表，开始管理数据</p>
        <button class="primary" @click="create()">新建表</button>
      </article>
    </main>
    <dialog
      ref="dialog"
      @cancel="busy && $event.preventDefault()"
      :class="{ record: mode === 'row' }"
      @close="closePreview"
    >
      <form v-if="mode === 'folder'" @submit.prevent="saveFolder">
        <h2>{{ original ? "管理文件夹" : "新建文件夹" }}</h2>
        <label
          >文件夹名称<input
            required
            v-model.trim="folderName"
            pattern="[^/]+"
            placeholder="输入文件夹名称"
        /></label>
        <label
          >上级文件夹<DataSelect
            label="上级文件夹"
            v-model="parent"
            :options="parents"
        /></label>
        <div v-if="original" class="tools">
          <button type="button" @click="folderForm(original)">
            新建子文件夹
          </button>
          <button type="button" @click="create(undefined, original)">
            新建表
          </button>
          <button type="button" @click="shift(-1)">上移</button
          ><button type="button" @click="shift(1)">下移</button>
          <button type="button" class="danger" @click="removeFolder">
            删除空文件夹
          </button>
        </div>
        <div class="tools">
          <span class="grow" /><button type="button" @click="dialog?.close()">
            取消</button
          ><button class="primary" :disabled="busy">
            {{ original ? "保存" : "创建" }}
          </button>
        </div>
      </form>
      <form v-else-if="mode === 'table'" @submit.prevent="add">
        <h2>{{ copy ? "复制表结构" : "新建表" }}</h2>
        <label
          >表名<input
            required
            v-model.trim="form.name"
            placeholder="输入表名"
            @input="suggest(target($event).value)"
        /></label>
        <label
          >表代码<input
            required
            v-model.trim="form.code"
            pattern="[a-zA-Z][a-zA-Z0-9_]{0,62}"
            maxlength="63"
            placeholder="字母开头，限 63 位字母、数字或下划线"
            @input="manual = true"
        /></label>
        <label
          >文件夹<DataSelect
            label="文件夹"
            v-model="form.folder"
            :options="options"
        /></label>
        <p class="hint">表代码用于引用数据，创建后不可修改。</p>
        <div class="tools">
          <span class="grow" /><button type="button" @click="dialog?.close()">
            取消</button
          ><button class="primary" :disabled="busy">创建</button>
        </div>
      </form>
      <form v-else-if="mode === 'row' && current" @submit.prevent="saveRow">
        <header>
          <h2>{{ editing ? "编辑记录" : "新增记录" }}</h2>
          <code v-if="editing">{{ editing.id }} · v{{ editing.version }}</code>
        </header>
        <div ref="scroller" class="record-body">
          <template v-for="f in current.fields" :key="f.name">
            <DataAttachments
              v-if="fileFields.includes(f.name)"
              :key="editKey + f.name"
              v-model="values[f.name]"
              :name="f.name"
              :files="files"
              :maxMiB="limits.fileMiB"
              :busy="busy"
              :required="f.required" />
            <label v-else
              >{{ f.name }}{{ f.required ? " *" : "" }}
              <select
                v-if="['boolean', 'enum'].includes(f.type)"
                v-model="values[f.name]"
              >
                <option value="">未设置</option>
                <option
                  v-for="v in f.type === 'boolean'
                    ? ['true', 'false']
                    : f.values"
                  :key="v"
                >
                  {{ v }}
                </option>
              </select>
              <textarea
                v-else-if="f.type === 'json'"
                v-model="values[f.name]"
                rows="2"
                spellcheck="false"
                autocapitalize="off"
                @input="grow($event.target as HTMLTextAreaElement)"
              />
              <input
                v-else
                v-model="values[f.name]"
                :type="f.type === 'integer' ? 'number' : 'text'"
                :placeholder="types[f.type]"
              /> </label
          ></template>
        </div>
        <div class="tools record-footer">
          <p v-if="error" role="alert">{{ error }}</p>
          <small v-if="progress">{{ progress }}</small>
          <button type="button" :disabled="busy" @click="dialog?.close()">
            取消
          </button>
          <button class="primary" :disabled="busy">保存</button>
        </div>
      </form>
      <template v-else-if="preview"
        ><h2>{{ preview.name }}</h2>
        <img
          v-if="preview.mime.startsWith('image/')"
          :src="preview.url"
          alt="文件预览"
        />
        <video
          v-else-if="preview.mime.startsWith('video/')"
          controls
          :src="preview.url"
        />
        <audio
          v-else-if="preview.mime.startsWith('audio/')"
          controls
          :src="preview.url"
        />
        <div class="tools">
          <button @click="dialog?.close()">关闭</button
          ><a :href="preview.url" :download="preview.name">下载文件</a>
        </div>
      </template>
      <p v-if="error && mode !== 'row'" role="alert">{{ error }}</p>
    </dialog>
  </WorkbenchPage>
</template>
<script setup lang="ts">
import { nextTick, computed, ref, onMounted, onBeforeUnmount } from "vue"
import { dataLimits } from "@apirequest/data"
import { workbenchSchedulesAvailable } from "~/helpers/workbench-mcp"
import { workbenchFetch } from "~/helpers/workbench-update"
import Search from "~icons/lucide/search"
import Sheet from "~icons/lucide/sheet"
import IconTable from "~icons/lucide/table-2"
import WorkbenchPage from "~/components/workbench/Page.vue"
import {
  tablesAPI as api,
  types,
  convert,
  importRows,
  exportRows,
  type Column,
  type Table,
} from "~/helpers/data-tables"
import { useI18n } from "~/composables/i18n"
import DataAttachments from "~/components/workbench/DataAttachments.vue"
import DataSelect from "~/components/workbench/DataSelect.vue"
import Closed from "~icons/lucide/folder"
import Opened from "~icons/lucide/folder-open"
import Trash from "~icons/lucide/trash-2"
import CopyIcon from "~icons/lucide/copy"
import Text from "~icons/lucide/type"
import NumberIcon from "~icons/lucide/hash"
import Decimal from "~icons/lucide/calculator"
import Bool from "~icons/lucide/toggle-left"
import Time from "~icons/lucide/calendar"
import List from "~icons/lucide/list"
import Json from "~icons/lucide/braces"
import FileIcon from "~icons/lucide/file"
import Forever from "~icons/lucide/infinity"
import Timer from "~icons/lucide/timer"
import Link from "~icons/lucide/link"
const t = useI18n()
const icons: Record<string, any> = {
  text: Text,
  integer: NumberIcon,
  decimal: Decimal,
  boolean: Bool,
  time: Time,
  enum: List,
  json: Json,
  file: FileIcon,
  relation: Link,
}
const fieldTypes = Object.entries(types).map(([value, label]) => ({
  value,
  label,
  icon: icons[value],
}))
function changeType(f: Column, type: string) {
  if (f.type === type) return
  f.type = type
  delete f.default
  delete f.values
  if (type === "json") f.unique = false
}
const tabs = ["数据记录", "字段设置", "变更历史", "表设置"]
const tab = ref(tabs[0]),
  filter = ref(""),
  code = ref(""),
  tables = ref<Table[]>([]),
  draft = ref<Table>(),
  drag = ref<Table>()
const busy = ref(false),
  error = ref(""),
  dialog = ref<HTMLDialogElement>(),
  mode = ref(""),
  importer = ref<HTMLInputElement>()
const rows = ref<any[]>([]),
  changes = ref<any[]>([]),
  files = ref<any[]>([]),
  selected = ref<string[]>([])
const sort = ref("createdAt"),
  desc = ref(true),
  page = ref(0),
  total = ref(0),
  search = ref("")
const copy = ref<Table>(),
  form = ref({ name: "", folder: "", code: "" })
const editing = ref<any>(),
  values = ref<Record<string, any>>({}),
  preview = ref<any>()
const current = computed(() => tables.value.find((m) => m.code === code.value))
const columns = computed(() => [
  "id",
  ...(current.value?.fields.map((f) => f.name) ?? []),
  "createdAt",
  "updatedAt",
  "expiresAt",
  "version",
])
const fileFields = computed(
  () =>
    current.value?.fields.filter((f) => f.type === "file").map((f) => f.name) ??
    []
)
const folders = ref<string[]>([]),
  collapsed = ref<string[]>([]),
  dragFolder = ref(""),
  original = ref(""),
  parent = ref(""),
  folderName = ref("")
const retentionOptions = [
  {
    value: "forever",
    label: "永久保留",
    detail: "新记录不会自动过期",
    icon: Forever,
  },
  {
    value: "hours",
    label: "自定义时长",
    detail: "从创建时起按小时保留",
    icon: Timer,
  },
]
let customHours = 24
function chooseRetention(option: string) {
  const m = draft.value
  if (!m) return
  if (m.ttlHours > 0) customHours = m.ttlHours
  m.ttlHours = option === "hours" ? customHours : 0
}
const limits = ref({ ...dataLimits })
const pageSize = computed(() => Math.min(25, limits.value.queryRows))
const usage = ref<Record<string, number>>({})
function size(n = 0) {
  return n < 1024
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KiB"
      : (n / 1048576).toFixed(1) + " MiB"
}
const leaf = (path: string) => path.split("/").at(-1) || ""
const depth = (path: string) => (path ? path.split("/").length - 1 : 0)
const up = (path: string) => path.split("/").slice(0, -1).join("/")
const join = (dir: string, name: string) => (dir ? dir + "/" + name : name)
const ordered = computed(() => {
  const list: string[] = []
  function visit(dir: string) {
    for (const path of folders.value)
      if (path && up(path) === dir) {
        list.push(path)
        visit(path)
      }
  }
  visit("")
  return list
})
// 空路径仍表示表或文件夹位于最外层，只在选择器里提供对应操作。
const folderOptions = computed(() =>
  ordered.value.map((value) => ({
    value,
    label: value,
    icon: Closed,
    depth: depth(value),
  }))
)
const options = computed(() => [
  { value: "", label: "不放入文件夹" },
  ...folderOptions.value,
])
const parents = computed(() => [
  { value: "", label: "无上级文件夹" },
  ...folderOptions.value.filter(
    (o) =>
      !original.value ||
      (o.value !== original.value && !o.value.startsWith(original.value + "/"))
  ),
])
const visible = computed(() => {
  const paths = ordered.value.filter((p) =>
    filter.value
      ? groups.value[p]?.length ||
        p.toLowerCase().includes(filter.value.toLowerCase())
      : !collapsed.value.some((c) => p.startsWith(c + "/"))
  )
  if (groups.value[""]?.length) paths.push("")
  return paths
})
function toggle(path: string) {
  collapsed.value = collapsed.value.includes(path)
    ? collapsed.value.filter((c) => c !== path)
    : [...collapsed.value, path]
}
function folderForm(path = "", manage = false) {
  mode.value = "folder"
  error.value = ""
  original.value = manage ? path : ""
  parent.value = manage ? up(path) : path
  folderName.value = manage ? leaf(path) : ""
  dialog.value?.showModal()
}
function directory(from: string, to: string, before?: string) {
  return guard(async () => {
    if (from !== to || before !== undefined)
      await api({ op: "folder", from, to, before })
    dialog.value?.close()
    collapsed.value = collapsed.value.filter((c) => !to.startsWith(c + "/"))
    filter.value = ""
    await sync()
  })
}
function saveFolder() {
  return directory(original.value, join(parent.value, folderName.value))
}
function removeFolder() {
  if (confirm("删除空文件夹「" + original.value + "」？"))
    directory(original.value, "")
}
function shift(n: number) {
  const same = folders.value.filter((p) => up(p) === up(original.value))
  const i = same.indexOf(original.value)
  if (!same[i + n]) return
  directory(original.value, original.value, same[n < 0 ? i - 1 : i + 2] || "")
}
function clearRows() {
  const m = current.value!
  if (
    confirm(
      "确认清空「" +
        m.name +
        "」中的全部记录？操作将保留变更历史和引用的附件，只能逐条恢复。"
    )
  )
    guard(async () => {
      await cmd("clear", { id: m.id, ifVersion: m.version })
      page.value = 0
      await sync()
    })
}
const copied = ref(false)
async function copyCode() {
  try {
    await navigator.clipboard.writeText(code.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 1200)
  } catch {
    error.value = "无法复制，请手动选中表代码"
  }
}
let manual = false
let fallback = ""
function suggest(name: string) {
  if (manual) return
  const ascii = name
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase()
  const base = ascii
    ? (/^[a-z]/.test(ascii) ? ascii : "t_" + ascii).slice(0, 57)
    : fallback
  let candidate = base,
    n = 1
  while (tables.value.some((m) => m.code === candidate))
    candidate = base + "_" + ++n
  form.value.code = candidate
}
const groups = computed(() => {
  const result: Record<string, Table[]> = Object.create(null)
  for (const m of tables.value
    .filter((m) =>
      (m.folder + " " + m.name + " " + m.code)
        .toLowerCase()
        .includes(filter.value.toLowerCase())
    )
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))) {
    ;(result[m.folder] ??= []).push(m)
  }
  return result
})
const show = (v: any) =>
  v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)
const target = (e: Event) => e.target as HTMLInputElement
const tableHeading = ref<HTMLElement>()
const editKey = ref(0),
  progress = ref("")
const historyPage = ref(0),
  hasOlder = ref(false)
async function loadHistory(index: number) {
  const n = Math.min(25, Math.max(1, limits.value.queryRows - 1))
  const result = await cmd("history", {
    offset: index * n,
    limit: Math.min(n + 1, limits.value.queryRows),
  })
  historyPage.value = index
  hasOlder.value =
    result.length > n ||
    (limits.value.queryRows === 1 &&
      result.length === 1 &&
      (await cmd("history", { offset: index + 1, limit: 1 })).length > 0)
  changes.value = result.slice(0, n)
}
function showHistory(index: number) {
  guard(async () => {
    await loadHistory(index)
    tableHeading.value?.scrollIntoView({ block: "nearest" })
  })
}
const fileIds = (v: any): string[] => (v ? [v] : [])
const cmd = (op: string, params: Record<string, unknown> = {}) =>
  api({ op, table: code.value, ...params })
async function guard(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ""
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function load() {
  selected.value = []
  if (!current.value) return
  if (tab.value === tabs[0]) {
    const result = await cmd("find", {
      sort: sort.value,
      desc: desc.value,
      search: search.value,
      offset: page.value * pageSize.value,
      limit: pageSize.value,
    })
    rows.value = result.items
    total.value = result.total
    const ids = rows.value.flatMap((row) =>
      fileFields.value.flatMap((name) => fileIds(row[name]))
    )
    files.value = ids.length ? await cmd("files", { ids }) : []
  } else if (tab.value === tabs[2]) await loadHistory(0)
  else if (tab.value === tabs[3]) {
    customHours = current.value.ttlHours || 24
    usage.value = await cmd("usage")
  }
}
async function sync() {
  const catalog = await api({ op: "catalog" })
  limits.value = catalog.limits ?? { ...dataLimits }
  tables.value = catalog.tables
  folders.value = catalog.folders
  if (!current.value) code.value = tables.value[0]?.code ?? ""
  draft.value = current.value
    ? JSON.parse(JSON.stringify(current.value))
    : undefined
  await load()
}
function refresh() {
  return guard(sync)
}
function go(n: number) {
  page.value = n
  reload()
}
function reload() {
  return guard(load)
}
function pick(id: string) {
  if (busy.value) return
  code.value = id
  page.value = 0
  sort.value = "createdAt"
  search.value = ""
  rows.value = []
  changes.value = []
  change(tabs[0])
}
function change(label: string) {
  if (busy.value) return
  tab.value = label
  draft.value = JSON.parse(JSON.stringify(current.value))
  reload()
}
function order(name: string) {
  desc.value = sort.value === name ? !desc.value : true
  sort.value = name
  page.value = 0
  reload()
}
function move(folder: string, i: number) {
  if (dragFolder.value) {
    const from = dragFolder.value
    dragFolder.value = ""
    if (folder !== from) directory(from, join(folder, leaf(from)))
    return
  }
  const m = drag.value
  if (!m) return
  const group = groups.value[folder] ?? []
  const left = group[i - 1]?.order,
    right = group[i]?.order
  const order =
    left == null
      ? (right ?? 0) - 1
      : right == null
        ? left + 1
        : (left + right) / 2
  drag.value = undefined
  guard(async () => {
    await api({
      op: "schema",
      table: m.code,
      meta: { ...m, folder, order },
      ifVersion: m.version,
    })
    await sync()
  })
}
function create(m?: Table, folder?: string) {
  copy.value = m
  manual = false
  fallback = "table_" + Math.random().toString(36).slice(2, 10)
  mode.value = "table"
  error.value = ""
  form.value = {
    code: "",
    name: m ? m.name + " 副本" : "",
    folder: folder ?? m?.folder ?? current.value?.folder ?? "",
  }
  suggest(form.value.name)
  dialog.value?.showModal()
}
function add() {
  guard(async () => {
    const m = await api({
      op: "create",
      meta: {
        ...form.value,
        order: Date.now(),
        fields: copy.value?.fields ?? [],
      },
    })
    collapsed.value = collapsed.value.filter(
      (c) => c !== m.folder && !m.folder?.startsWith(c + "/")
    )
    code.value = m.code
    tab.value = tabs[0]
    page.value = 0
    sort.value = "createdAt"
    filter.value = ""
    search.value = ""
    dialog.value?.close()
    await sync()
  })
}
function setDefault(f: Column, e: Event) {
  try {
    const v = target(e).value
    if (v === "") delete f.default
    else f.default = convert(v, f)
    error.value = ""
  } catch {
    error.value = "默认值格式有误"
  }
}
function saveSchema() {
  guard(async () => {
    const m = draft.value!
    if (
      current.value?.fields.some(
        (f) => !m.fields.some((n) => n.name === f.name)
      ) &&
      !confirm("移除字段可能影响引用该字段的脚本，确认保存？")
    )
      return
    await cmd("schema", { meta: m, ifVersion: m.version })
    await sync()
  })
}
function drop() {
  guard(async () => {
    const m = current.value!
    if (
      !confirm(
        "永久删除「" +
          m.name +
          "」及 " +
          m.counts?.rows +
          " 条记录、" +
          m.counts?.files +
          " 个文件和历史？"
      )
    )
      return
    await cmd("drop", { id: m.id, ifVersion: m.version })
    tab.value = tabs[0]
    sort.value = "createdAt"
    page.value = 0
    await sync()
  })
}
const scroller = ref<HTMLElement>()
// 让表单承担纵向滚动，避免滚轮在正文、对话框和背景之间跳转。
function grow(el: HTMLTextAreaElement) {
  if (CSS.supports("field-sizing", "content")) return
  const top = scroller.value?.scrollTop ?? 0
  el.style.height = "auto"
  el.style.height = el.scrollHeight + 2 + "px"
  if (scroller.value) scroller.value.scrollTop = top
}
function edit(row?: any) {
  editKey.value++
  mode.value = "row"
  editing.value = row
  error.value = ""
  values.value = {}
  for (const f of current.value!.fields) {
    const v = row ? row[f.name] : f.default
    values.value[f.name] = fileFields.value.includes(f.name)
      ? (v ?? null)
      : f.type === "json" && v != null
        ? JSON.stringify(v, null, 2)
        : show(v)
  }
  nextTick(() => {
    dialog.value?.showModal()
    scroller.value?.querySelectorAll("textarea").forEach(grow)
    if (scroller.value) scroller.value.scrollTop = 0
  })
}
function saveRow() {
  guard(async () => {
    const data: Record<string, unknown> = {}
    const attachments: Column[] = []
    for (const f of current.value!.fields) {
      const v = values.value[f.name]
      if (fileFields.value.includes(f.name)) {
        if (f.required && !v) throw Error("请选择附件 " + f.name)
        attachments.push(f)
      } else data[f.name] = convert(v, f)
    }
    // 选取时仅暂存本地文件，保存时上传。已成功的部分替换为 ID，重试不会重复上传。
    try {
      for (const f of attachments) {
        const item = values.value[f.name]
        if (item instanceof File) {
          progress.value = "上传 " + f.name
          const uploaded = await upload(item)
          values.value[f.name] = uploaded.id
          files.value.push(uploaded)
        }
        data[f.name] = values.value[f.name] ?? null
      }
    } finally {
      progress.value = ""
    }
    const r = editing.value
    await cmd(r ? "update" : "insert", {
      id: r?.id,
      ifVersion: r?.version,
      data,
    })
    dialog.value?.close()
    await sync()
  })
}
function removeRows() {
  guard(async () => {
    if (!confirm("删除选中的 " + selected.value.length + " 条记录？")) return
    const items = rows.value
      .filter((r) => selected.value.includes(r.id))
      .map((r) => ({ op: "delete", id: r.id, ifVersion: r.version }))
    await cmd("batch", { items })
    page.value = 0
    await sync()
  })
}
function restore(c: any) {
  guard(async () => {
    const r = await cmd("get", { id: c.rowId })
    if (
      !confirm(
        "将记录恢复至这次变更之前？当前版本为 " + (r?.version ?? "已删除")
      )
    )
      return
    await cmd("restore", { change: c.id, ifVersion: r?.version ?? 0 })
    await sync()
  })
}
function importData(e: Event) {
  const f = target(e).files?.[0]
  target(e).value = ""
  if (!f) return
  guard(async () => {
    if (f.size > limits.value.importMiB * 1048576)
      throw Error("导入文件不能超过 " + limits.value.importMiB + " MiB")
    const items = importRows(
      await f.text(),
      /\.csv$/i.test(f.name),
      current.value!.fields
    )
    if (!confirm("新增 " + items.length + " 条记录？")) return
    // 按记录数和字节数分批发送。失败时报告已提交数量，避免盲目重试产生重复记录。
    let completed = 0
    try {
      const encoder = new TextEncoder()
      while (completed < items.length) {
        let size = 0
        const batch: Record<string, unknown>[] = []
        while (batch.length < 500 && completed + batch.length < items.length) {
          const row: Record<string, unknown> = items[completed + batch.length]
          size += encoder.encode(JSON.stringify(row)).length + 1
          if (
            batch.length &&
            size > Math.min(4, limits.value.importMiB) * 1048576 - 128
          )
            break
          batch.push(row)
        }
        await cmd("insertMany", { items: batch })
        completed += batch.length
      }
    } catch (e) {
      await sync()
      throw Error(
        "已导入 " +
          completed +
          " / " +
          items.length +
          " 条，后续批次未完成。" +
          (e as Error).message
      )
    }
    await sync()
  })
}
const formats = [
  { value: "JSON", label: "JSON", detail: "保留结构和数据类型", icon: Json },
  { value: "CSV", label: "CSV", detail: "用电子表格打开", icon: Sheet },
]
function downloadRows(format: string) {
  guard(async () => {
    const csv = format === "CSV"
    const writer = exportRows(current.value!, csv)
    const chunk = Math.min(limits.value.queryRows, 100)
    for (let offset = 0; offset < total.value; offset += chunk) {
      const part = await cmd("find", {
        search: search.value,
        sort: sort.value,
        desc: desc.value,
        offset,
        limit: chunk,
      })
      writer.append(part.items)
    }
    writer.save()
  })
}
async function transferFile(suffix: string, file?: File) {
  const base = import.meta.env.VITE_BACKEND_API_URL.replace(/\/$/, "")
  const response = await workbenchFetch(
    base +
      "/workbench-mcp/tables/" +
      encodeURIComponent(code.value) +
      "/file" +
      suffix,
    {
      method: file ? "POST" : "GET",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "X-Workbench-Local": "1",
        ...(file ? { "Content-Type": "application/octet-stream" } : {}),
      },
      body: file,
    }
  )
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw Error(error.message ?? "文件传输失败")
  }
  return response
}
async function upload(file: File) {
  if (workbenchSchedulesAvailable()) {
    const params = new URLSearchParams({ name: file.name, mime: file.type })
    return (await transferFile("?" + params, file)).json()
  }
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.onerror = () => reject(reader.error ?? Error("文件读取失败"))
    reader.readAsDataURL(file)
  })
  return cmd("upload", { name: file.name, mime: file.type, base64 })
}
function openFile(id: string) {
  guard(async () => {
    const web = workbenchSchedulesAvailable()
    const f = web
      ? files.value.find((item) => item.id === id)
      : await cmd("download", { id })
    if (!f) throw Error("附件不存在")
    const mime =
      /^(image\/(png|jpeg|webp|gif)|video\/(mp4|webm)|audio\/(mpeg|ogg|wav))$/.test(
        f.mime
      )
        ? f.mime
        : "application/octet-stream"
    const bytes = web
      ? await (await transferFile("/" + encodeURIComponent(id))).blob()
      : Uint8Array.from(atob(f.base64), (ch) => ch.charCodeAt(0))
    preview.value = {
      ...f,
      mime,
      url: URL.createObjectURL(new Blob([bytes], { type: mime })),
    }
    mode.value = "file"
    dialog.value?.showModal()
  })
}
function closePreview() {
  if (preview.value) URL.revokeObjectURL(preview.value.url)
  preview.value = undefined
}
onBeforeUnmount(closePreview)
onMounted(refresh)
</script>
<style scoped>
main {
  display: grid;
  grid-template-columns: 210px minmax(0, 1fr);
  border: 1px solid var(--divider-color);
  border-radius: 12px;
  background: var(--primary-color);
  min-height: 490px;
}
aside,
article {
  padding: 20px;
  min-width: 0;
}
aside {
  border-right: 1px solid var(--divider-color);
  padding: 16px 12px;
}
h3,
.hint,
small {
  font-size: 12px;
  color: var(--secondary-light-color);
  margin: 14px 0 8px;
}
h2,
strong {
  font-size: 16px;
  font-weight: 600;
  color: var(--secondary-dark-color);
}
aside button,
aside input {
  width: 100%;
}
aside button {
  display: flex;
  align-items: center;
  gap: 8px;
  border: none;
  text-align: left;
}
aside span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
small {
  margin: 0;
}
.tools,
nav {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.grow {
  flex: 1;
}
nav,
.field {
  border-bottom: 1px solid var(--divider-color);
  padding: 12px 0;
  margin-bottom: 14px;
}
article > .tools,
dialog .tools,
details {
  margin: 12px 0;
}
input:not([type="checkbox"], [type="file"]),
button,
select,
textarea {
  color: inherit;
  background: var(--primary-color);
  border: 1px solid var(--divider-color);
  border-radius: 7px;
  padding: 8px 10px;
  max-width: 100%;
}
button,
summary,
select {
  cursor: pointer;
}
button:hover,
.chosen {
  background: var(--primary-light-color);
}
nav button,
th button,
aside button,
.link {
  border: none;
}
.active,
.link,
a,
.chosen {
  color: var(--accent-color);
}
.active {
  box-shadow: inset 0 -2px var(--accent-color);
  border-radius: 0;
}
button.primary {
  background: var(--accent-color);
  color: var(--accent-contrast-color, #fff);
  border: 0;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.danger,
[role="alert"] {
  color: #e35454;
}
[role="alert"] {
  padding: 10px;
}
.history-pages {
  justify-content: flex-end;
}
.attachment-list {
  display: grid;
  gap: 4px;
  white-space: normal;
}
.attachment-list button.link {
  text-align: left;
  overflow-wrap: anywhere;
}
.gridwrap,
pre {
  overflow: auto;
  border: 1px solid var(--divider-color);
  border-radius: 8px;
}
table {
  width: 100%;
  text-align: left;
  white-space: nowrap;
}
td,
th {
  padding: 8px 10px;
  border-bottom: 1px solid var(--divider-color);
  max-width: 230px;
  overflow: hidden;
  text-overflow: ellipsis;
}
th,
pre {
  background: var(--primary-light-color);
}
pre {
  padding: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
td button,
th button {
  padding: 3px;
}
.empty {
  text-align: center;
  padding: 72px 12px;
}
.empty p {
  margin: 16px;
}
footer {
  margin-top: 18px;
}
dialog {
  width: min(92vw, 520px);
  padding: 24px;
  border-radius: 12px;
  background: var(--primary-color);
  color: var(--secondary-dark-color);
  margin: auto;
  overflow: auto;
  max-height: 88vh;
}
dialog::backdrop {
  background: #10182866;
}
dialog label {
  display: grid;
  gap: 6px;
  margin: 14px 0;
  overflow-wrap: anywhere;
}
img,
video {
  max-width: 100%;
  max-height: 56vh;
  margin: 16px auto;
}
.workbench-page:has(dialog[open]) {
  overflow: hidden;
}
dialog {
  overscroll-behavior: contain;
}
dialog.record {
  padding: 0;
  overflow: hidden;
  width: min(92vw, 620px);
  max-height: 90dvh;
}
.record form {
  display: flex;
  flex-direction: column;
  max-height: 90dvh;
  min-height: 0;
}
.record header,
.record .record-footer {
  flex: none;
  padding: 14px 20px;
  margin: 0;
}
.record header {
  border-bottom: 1px solid var(--divider-color);
}
.record code {
  font-size: 12px;
  color: var(--secondary-light-color);
  overflow-wrap: anywhere;
}
.record .record-footer {
  justify-content: flex-end;
  border-top: 1px solid var(--divider-color);
}
.record-footer p {
  flex: 1;
  min-width: 0;
  max-height: 64px;
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 0;
}
.record-body {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 0 18px 3px 22px;
  scroll-padding-block: 14px;
}
.record-body label {
  grid-template-columns: minmax(0, 1fr);
}
.record-body textarea {
  field-sizing: content;
  min-height: 72px;
  min-width: 0;
  width: 100%;
  resize: none;
  overflow: hidden;
  font:
    13px/1.6 ui-monospace,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}
.record-bar {
  gap: 6px;
}
.record-bar form {
  flex: 1 1 130px;
  min-width: 110px;
  flex-wrap: nowrap;
  position: relative;
}
.record-bar form input {
  width: 100%;
  min-width: 0;
  padding-right: 32px;
}
.record-bar form button {
  position: absolute;
  right: 3px;
  padding: 6px;
  border: 0;
  background: transparent;
}
.record-bar > span {
  display: none;
}
article {
  container-type: inline-size;
  padding: 16px;
}
article > .table-heading {
  margin: 0 0 6px;
  flex-wrap: nowrap;
}
.table-heading .grow {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
}
.table-heading strong,
.table-heading code {
  overflow-wrap: anywhere;
}
.table-heading > button {
  flex-shrink: 0;
}
.table-heading .link {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0;
  color: var(--secondary-light-color);
  font-size: 12px;
}
.table-heading svg,
.folder svg,
.columns svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}
nav {
  padding: 4px 0 8px;
  gap: 4px;
}
nav button {
  padding: 8px;
}
aside {
  max-height: max(490px, calc(100vh - 145px));
  overflow: auto;
}
aside section {
  margin-top: 5px;
}
aside button {
  padding: 7px 8px;
}
.folder {
  display: flex;
  align-items: center;
  color: var(--secondary-dark-color);
  font-weight: 500;
}
.folder button {
  min-width: 0;
}
.folder .more {
  width: auto;
  font-size: 11px;
  color: var(--secondary-light-color);
  padding: 8px 5px;
}
aside button.nested {
  padding-left: 18px;
}
.move-out {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 8px;
  text-align: center;
  color: var(--accent-color);
  background: var(--primary-color);
  border: 1px dashed currentColor;
  border-radius: 6px;
}
.settings {
  display: grid;
  gap: 18px;
  max-width: 740px;
  margin-top: 20px;
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.pair label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.pair input,
.pair select {
  min-width: 0;
  width: 100%;
}
.usage {
  border-block: 1px solid var(--divider-color);
  padding: 14px 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 18px;
  font-size: 12px;
}
.usage strong {
  font-size: 13px;
}
.schema {
  font-size: 13px;
}
.columns {
  display: grid;
  align-items: center;
  grid-template-columns:
    minmax(0, 1fr) minmax(106px, 1fr) minmax(0, 1fr)
    30px 30px 30px;
  gap: 6px;
}
.columns > input:not([type="checkbox"]),
.columns select {
  min-width: 0;
  width: 100%;
  padding: 7px 6px;
}
.columns input[type="checkbox"],
.columns button.link {
  justify-self: center;
  padding: 5px;
}
.fieldrow {
  padding: 8px 0;
  border-bottom: 1px solid var(--divider-color);
}
.fieldrow > input {
  margin-top: 6px;
  width: 100%;
}
.labels,
.muted {
  font-size: 12px;
  color: var(--secondary-light-color);
}
.labels {
  padding: 7px 0;
  background: var(--primary-light-color);
}
.labels span:nth-child(n + 4) {
  text-align: center;
}
.pair.retention.custom {
  grid-template-columns: minmax(0, 1fr) minmax(90px, 28%);
  max-width: 460px;
}
.pair.retention:not(.custom) {
  grid-template-columns: minmax(0, 1fr);
  max-width: 460px;
}
@container (max-width:390px) {
  .pair {
    grid-template-columns: 1fr;
  }
  .schema {
    overflow-x: auto;
  }
  .columns {
    min-width: 390px;
  }
  nav button {
    padding: 6px 2px;
    font-size: 12px;
  }
}
@media (max-width: 760px) {
  main {
    display: block;
  }
  aside {
    max-height: 200px;
    border-right: none;
    border-bottom: 1px solid var(--divider-color);
  }
}
</style>
