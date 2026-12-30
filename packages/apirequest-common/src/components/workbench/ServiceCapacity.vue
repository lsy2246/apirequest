<template>
  <section data-testid="service-capacity">
    <p v-if="loading && !view" class="text-secondaryLight" role="status">
      正在读取限制与容量…
    </p>
    <p v-if="error" class="mt-4 text-red-500" role="alert">{{ error }}</p>
    <HoppButtonSecondary
      v-if="!view && !loading"
      class="mt-3"
      label="重试"
      @click="load"
    />
    <form v-if="view" ref="form" class="space-y-3" @submit.prevent="save">
      <div class="capacity-tools">
        <label class="capacity-search">
          <Search aria-hidden="true" />
          <input
            v-model.trim="query"
            type="search"
            aria-label="搜索全部设置"
            placeholder="搜索全部设置"
          />
        </label>
        <WorkbenchSelect
          label="限制与容量分类"
          :model-value="query ? '' : String(activeTab)"
          :options="categoryOptions"
          placeholder="全部分类"
          :disabled="!!query"
          @update:model-value="activeTab = Number($event)"
        />
      </div>
      <p class="text-tiny text-secondaryLight">可选上限填 0 或留空即为不限。</p>
      <p v-if="!filteredGroups.length" role="status">没有匹配的设置</p>
      <div class="space-y-4">
        <fieldset
          v-for="group in filteredGroups"
          :key="group.title"
          class="space-y-2"
        >
          <legend v-if="query" class="mb-2 font-medium text-secondaryDark">
            {{ group.title }}
          </legend>
          <p v-if="group.hint" class="text-tiny text-secondaryLight">
            {{ group.hint }}
          </p>
          <div
            class="capacity-row capacity-head text-secondaryLight"
            aria-hidden="true"
          >
            <span>参数名称</span><span>当前生效</span><span>默认值</span
            ><span>配置值</span><span>单位</span>
          </div>
          <label
            v-for="[key, label, unit] in group.fields"
            :key="key"
            class="capacity-row"
            :class="{
              'bg-primaryLight text-accent': draft[key] !== view.values[key],
            }"
          >
            <span>{{ label }}</span>
            <span class="text-secondaryLight"
              ><span class="small">生效 </span
              >{{ formatValue(view.values[key]) }}</span
            >
            <span class="text-secondaryLight"
              ><span class="small">默认 </span
              >{{ formatValue(view.fields[key].default) }}</span
            >
            <input
              :value="draft[key] === 0 ? '' : draft[key]"
              type="number"
              :min="
                key === 'mockMemoryMiB' ? 8 : allowsZeroCapacity(key) ? 0 : 1
              "
              :max="key === 'mockMemoryMiB' ? 256 : undefined"
              :placeholder="allowsZeroCapacity(key) ? '不限' : undefined"
              :required="!allowsZeroCapacity(key)"
              @input="updateValue(key, $event)"
              class="input min-w-0 w-full"
              :aria-label="label"
              :disabled="saving || loading"
            />
            <span class="text-secondaryLight">{{ unit }}</span>
          </label>
        </fieldset>
      </div>
      <div
        class="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-divider bg-primary py-3"
      >
        <HoppButtonPrimary
          type="submit"
          label="保存容量设置"
          :loading="saving"
          :disabled="saving || loading || !changed"
        />
        <HoppButtonSecondary
          type="button"
          outline
          label="填入全部默认值"
          :disabled="saving || loading"
          @click="fillDefaults"
        />
        <HoppButtonSecondary
          type="button"
          label="重新读取"
          :disabled="saving || loading"
          @click="load"
        />
        <span class="text-tiny text-secondaryLight"
          >已修改 {{ changedCount }} 项 · 保存所有已修改的分类</span
        >
      </div>
      <p v-if="saved" role="status" class="text-secondaryDark">
        已保存，限制与容量已更新。
      </p>
    </form>
  </section>
</template>

<script setup lang="ts">
import {
  allowsZeroCapacity as serviceAllowsZero,
  dataLimits,
  type CapacityKey,
} from "@apirequest/data"
import WorkbenchSelect from "./Select.vue"
import Search from "~icons/lucide/search"
import { tablesAPI } from "~/helpers/data-tables"
import {
  setDetailBatchSize,
  setFolderRequestRate,
} from "~/helpers/remote-collections"
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue"

import {
  readServiceCapacity,
  writeServiceCapacity,
  type CapacityView,
} from "~/helpers/service-capacity"

const groups = [
  {
    title: "请求频率",
    hint: "按客户端 IP 和接口分别计数。",
    fields: [
      ["rateWindowSeconds", "计数窗口", "秒"],
      ["workspaceReads", "工作台读取", "次 / 窗口"],
      ["batchReads", "批量读取", "次 / 窗口"],
      ["externalMcp", "外部 MCP", "次 / 窗口"],
      ["publicMock", "Mock 请求", "次 / 窗口"],
      ["relayRequests", "Web 转发", "次 / 窗口"],
    ],
  },
  {
    title: "超时时间",
    hint: "Web 转发超时留空时按单次请求设置执行。用例单独设置的超时优先。",
    fields: [
      ["relayTimeoutSeconds", "Web 转发超时", "秒"],
      ["executionTimeoutMs", "单次脚本执行超时", "毫秒"],
      ["caseDefaultTimeoutMs", "用例默认超时", "毫秒"],
      ["loadMaxTimeoutMs", "压测单请求超时", "毫秒"],
      ["mcpBridgeTimeoutMs", "MCP 桥接请求超时", "毫秒"],
      ["webhookTimeoutMs", "通知投递超时", "毫秒"],
      ["workspaceImportTimeoutSeconds", "配置包导入事务超时", "秒"],
      ["syncTimeoutSeconds", "同步连接超时", "秒"],
      ["historyDownloadMs", "历史链接文件下载超时", "毫秒"],
      ["mockUpstreamTimeoutMs", "Mock 上游转发超时上限", "毫秒"],
      ["mockDefaultUpstreamMs", "Mock 上游转发默认超时", "毫秒"],
      ["mockScriptTimeoutMs", "Mock 脚本超时上限", "毫秒"],
      ["mockDefaultScriptMs", "Mock 脚本默认超时", "毫秒"],
    ],
  },
  {
    title: "间隔与时长",
    fields: [
      ["automationMaxDelaySeconds", "自动化迭代间隔", "秒"],
      ["loadMaxDurationSeconds", "压测最长时长", "秒"],
      ["mockStepDelayMs", "Mock 步骤延迟上限", "毫秒"],
      ["mockSseDurationMs", "Mock SSE 响应总间隔", "毫秒"],
    ],
  },
  {
    title: "保留期限",
    hint: "任务结果从完成时计时。审批有效期仅影响待审批操作。实际保留规则在「记录清理」中设置。",
    fields: [
      ["taskResultMinutes", "临时任务结果保留时间", "分钟"],
      ["proposalTtlMinutes", "待审批有效期", "分钟"],
      ["historyRetentionDays", "历史保留天数上限", "天"],
      ["syncPreviewMinutes", "云同步预览有效期", "分钟"],
    ],
  },
  {
    title: "并发与队列",
    fields: [
      ["relayConcurrency", "Web 转发在途请求", "个 / 服务"],
      ["eventConnections", "实时事件流连接", "条 / 工作区"],
      ["mcpBridgeConcurrency", "MCP 桥接并发", "个"],
      ["loadMaxConcurrency", "压测并发数", "个"],
      ["mockScriptConcurrency", "Mock 脚本并发", "个"],
      ["mockScriptQueue", "Mock 脚本排队数", "个"],
      ["mockSocketPending", "Mock 待处理消息", "条"],
    ],
  },
  {
    title: "分页与批量",
    hint: "分页大小只影响每次读取的数量。",
    fields: [
      ["folderPageSize", "目录接口每页条数", "条"],
      ["configPageSize", "配置列表每页上限", "条"],
      ["proposalPageSize", "审批列表每页", "条"],
      ["historyPageSize", "历史结果每页", "条"],
      ["loadReportPageSize", "压测报告每页", "条"],
      ["detailBatchSize", "工作台接口详情批量大小", "条 / 批"],
    ],
  },
  {
    title: "数据大小",
    hint: "MCP 和请求正文仍受 JSON 传输大小约束。响应超过预览上限时可下载完整文件。",
    fields: [
      ["jsonBodyMaxMiB", "JSON 传输大小（含 MCP）", "MiB"],
      ["relayBodyMiB", "Web 转发请求正文上限", "MiB"],
      ["scriptedResponseMiB", "脚本响应大小", "MiB"],
      ["responsePreviewKiB", "响应正文预览上限", "KiB"],
      ["collectionImportMiB", "集合导入 API 大小", "MiB"],
      ["configImportMiB", "配置包导入大小", "MiB"],
      ["syncFileMiB", "同步文件大小", "MiB"],
      ["caseFileMiB", "用例单个附件", "MiB"],
      ["historyMetadataKiB", "历史响应元数据", "KiB"],
      ["snapshotTextChars", "报告请求快照文本", "字符"],
      ["mockBodyMiB", "Mock 请求体大小", "MiB"],
      ["mockRegexInputKiB", "Mock 正则条件输入上限", "KiB"],
      ["mockRulesMiB", "Mock 规则元数据", "MiB"],
      ["mockFilesMiB", "单个 Mock 的文件总量", "MiB"],
      ["socketMessageKiB", "WebSocket 收发消息", "KiB"],
      ["socketBufferKiB", "WebSocket 转发缓冲", "KiB"],
      ["mockSocketMessageKiB", "Mock 接收消息", "KiB"],
      ["mockSocketLogKiB", "Mock 消息记录单条长度", "KiB"],
      ["mockSocketReplyKiB", "Mock 单条回复", "KiB"],
    ],
  },
  {
    title: "规则与执行",
    hint: "压测达到请求目标或总尝试次数时结束。",
    fields: [
      ["mockScriptChars", "Mock 脚本长度", "字符"],
      ["mockSocketMessages", "Mock 回复消息及匹配器数量", "条"],
      ["mockSocketLogCount", "Mock 单连接消息记录", "条"],
      ["automationMaxIterations", "自动化迭代次数", "次"],
      ["loadSampleRows", "压测数据快照记录上限", "条"],
      ["loadSampleMiB", "压测数据快照大小", "MiB"],
      ["loadMaxRequests", "压测请求数", "个"],
      ["loadMaxAttempts", "压测总尝试次数", "次"],
      ["executionScriptChars", "Web 执行脚本长度", "字符"],
      ["graphqlComplexity", "GraphQL 查询复杂度", "分"],
      ["syncPreviewCount", "云同步预览缓存数", "份"],
    ],
  },
  {
    title: "数据表",
    hint: "仅回收记录、默认值和历史都未引用的附件。查询上限按页计算。表代码和字段名最多 63 个字符，文件名最多 200 个字符，MIME 最多 100 个字符，幂等键最多 200 个字符。Mock 脚本另设 512 KiB 栈和 1 MiB 响应上限。单次数据操作超时适用于 Web 请求和自动化脚本。",
    fields: [
      ["queryRows", "数据查询每页上限", "条"],
      ["mockMemoryMiB", "Mock 脚本内存（8–256）", "MiB"],
      ["tableCallTimeoutMs", "脚本单次数据操作超时", "毫秒"],
      ["recordMiB", "单条记录大小", "MiB"],
      ["fileMiB", "单个附件大小", "MiB"],
      ["importMiB", "导入文件大小", "MiB"],
      ["scriptCalls", "脚本数据操作次数", "次 / 执行"],
      ["scriptReadMiB", "脚本累计读取量", "MiB / 执行"],
      ["scriptUploadMiB", "脚本累计上传量", "MiB / 执行"],
      ["unusedHours", "未引用附件保留时间", "小时"],
      ["cleanupMinutes", "数据清理间隔", "分钟"],
    ],
  },
  {
    title: "通知与明细",
    fields: [
      ["webhookAttempts", "通知投递总尝试次数", "次"],
      ["webhookFailures", "通知失败步骤数", "条"],
      ["webhookDetails", "每步错误、断言及每条断言消息数", "条"],
      ["feishuFailures", "飞书失败步骤和执行错误数", "条"],
      ["feishuDetails", "飞书每步错误、断言及消息数", "条"],
    ],
  },
] as const

type TableKey = keyof typeof dataLimits
type Setting = CapacityKey | TableKey
type TableSettings = { values: typeof dataLimits; revision: number }
const isTableKey = (key: string): key is TableKey =>
  Object.hasOwn(dataLimits, key)
const allowsZeroCapacity = (key: Setting) =>
  !isTableKey(key) && serviceAllowsZero(key)
const formatValue = (value: number) => (value === 0 ? "不限" : value)
function updateValue(key: Setting, event: Event) {
  saved.value = false
  const field = event.target as HTMLInputElement
  draft.value[key] =
    field.value === "" && allowsZeroCapacity(key) ? 0 : field.valueAsNumber
}
const query = ref("")
const form = ref<HTMLFormElement>()

const activeTab = ref(0)
const availableGroups = computed(() =>
  groups
    .map((group) => ({
      title: group.title,
      hint: "hint" in group ? group.hint : undefined,
      fields: [...group.fields].filter(([key]) => view.value?.fields[key]),
    }))
    .filter((group) => group.fields.length)
)
const categoryOptions = computed(() =>
  availableGroups.value.map(({ title }, index) => ({
    value: String(index),
    label: title,
  }))
)
const filteredGroups = computed(() => {
  const term = query.value.toLowerCase()
  if (!term)
    return availableGroups.value.slice(activeTab.value, activeTab.value + 1)
  return availableGroups.value
    .map((group) => ({
      ...group,
      fields: group.fields.filter(([key, label]) =>
        (group.title + label + key).toLowerCase().includes(term)
      ),
    }))
    .filter((group) => group.fields.length)
})

// 数据表和服务容量分别持有版本号，沿用两端原有配置，避免用默认值覆盖既有设置。
const service = ref<CapacityView>()
const tables = ref<TableSettings>()
const tableFields = Object.fromEntries(
  Object.entries(dataLimits).map(([key, value]) => [key, { default: value }])
)
const view = computed<CapacityView | undefined>(() => {
  if (!service.value || !tables.value) return service.value
  return {
    revision: service.value.revision,
    fields: { ...service.value.fields, ...tableFields },
    values: { ...service.value.values, ...tables.value.values },
  }
})
const draft = ref<Record<string, number>>({})
const loading = ref(false)
const saving = ref(false)
const saved = ref(false)
const error = ref("")
const controller = new AbortController()
const changedCount = computed(
  () =>
    Object.entries(draft.value).filter(
      ([key, value]) => value !== view.value?.values[key]
    ).length
)
const changed = computed(() => changedCount.value > 0)
defineExpose({
  dirty: changed,
  ready: computed(() => !!view.value || !!error.value),
  refresh: () => {
    if (!saving.value && !changed.value) void load()
  },
})

function apply(result: CapacityView) {
  service.value = result
  setDetailBatchSize(result.values.detailBatchSize)
  setFolderRequestRate(
    result.values.workspaceReads,
    result.values.rateWindowSeconds
  )
  Object.assign(draft.value, result.values)
}
function fillDefaults() {
  if (!view.value) return
  draft.value = Object.fromEntries(
    Object.entries(view.value.fields).map(([key, field]) => [
      key,
      field.default,
    ])
  )
  saved.value = false
}
async function load() {
  if (loading.value) return
  loading.value = true
  error.value = ""
  saved.value = false
  try {
    const [capacity, limits] = await Promise.allSettled([
      readServiceCapacity(controller.signal),
      tablesAPI({ op: "limits" }),
    ])
    if (controller.signal.aborted) return
    if (capacity.status === "rejected") throw capacity.reason
    draft.value = {}
    apply(capacity.value)
    tables.value = limits.status === "fulfilled" ? limits.value : undefined
    if (tables.value) Object.assign(draft.value, tables.value.values)
    else error.value = "未能读取数据表限制，请重新读取。"
  } catch (failure) {
    if (!controller.signal.aborted)
      error.value =
        failure instanceof Error ? failure.message : "无法读取限制与容量"
  } finally {
    loading.value = false
  }
}
async function save() {
  if (!view.value || saving.value || loading.value || !changed.value) return
  // 未显示的分类不会触发表单原生校验，先定位到其中的无效输入。
  const invalidTab = availableGroups.value.findIndex((group) =>
    group.fields.some(([key]) => {
      const value = draft.value[key]
      return (
        !Number.isSafeInteger(value) ||
        value < (allowsZeroCapacity(key) ? 0 : 1) ||
        (key === "mockMemoryMiB" && (value < 8 || value > 256))
      )
    })
  )
  if (invalidTab >= 0) {
    query.value = ""
    activeTab.value = invalidTab
    await nextTick()
    form.value?.reportValidity()
    return
  }
  const changes = Object.keys(draft.value).filter(
    (key) => draft.value[key] !== view.value!.values[key]
  )
  saving.value = true
  saved.value = false
  error.value = ""
  let tablesSaved = false
  try {
    // 两个接口均做版本检查。先确认数据表已保存，再更新服务参数；失败时只重试未保存的项。
    if (tables.value && changes.some(isTableKey)) {
      const values = Object.fromEntries(
        Object.keys(dataLimits).map((key) => [key, draft.value[key]])
      )
      const result: TableSettings = await tablesAPI({
        op: "saveLimits",
        values,
        revision: tables.value.revision,
      })
      tables.value = result
      Object.assign(draft.value, result.values)
      tablesSaved = true
    }
    if (service.value && changes.some((key) => !isTableKey(key))) {
      const overrides = Object.fromEntries(
        Object.entries(draft.value).filter(
          ([key, value]) =>
            !isTableKey(key) && value !== service.value!.fields[key].default
        )
      )
      apply(
        await writeServiceCapacity(
          overrides,
          service.value.revision,
          controller.signal
        )
      )
    }
    saved.value = true
  } catch (failure) {
    if (!controller.signal.aborted)
      error.value =
        (tablesSaved ? "数据表设置已保存，其他设置未保存。" : "") +
        (failure instanceof Error ? failure.message : "无法保存限制与容量")
  } finally {
    saving.value = false
  }
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<style scoped>
section {
  container-type: inline-size;
}

.capacity-tools {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 176px;
  align-items: stretch;
  gap: 12px;
}
.capacity-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  min-height: 36px;
  border: 1px solid var(--divider-color);
  border-radius: var(--workbench-radius);
}
.capacity-search:focus-within {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
}
.capacity-search svg {
  color: var(--secondary-light-color);
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
.capacity-search input {
  min-width: 0;
  flex: 1;
  background: transparent;
  outline: none;
}
@container (max-width: 380px) {
  .capacity-tools {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
}
.capacity-row {
  display: grid;
  grid-template-columns:
    minmax(0, 2fr) repeat(2, minmax(0, 1fr)) minmax(90px, 1fr)
    minmax(60px, 1fr);
  align-items: center;
  gap: 10px;
  margin-top: 0 !important;
  min-height: 48px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--divider-light-color);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.capacity-head {
  font-size: 12px;
  min-height: 38px;
  background: var(--primary-light-color);
}
.small {
  display: none;
}
@container (max-width:36rem) {
  .capacity-row {
    grid-template-columns: 1fr 1fr 86px;
    gap: 4px;
    font-size: 12px;
  }
  .capacity-row > span:first-child {
    grid-column: 1/3;
    font-size: 13px;
  }
  .capacity-row input {
    grid-area: 1/3;
  }
  .capacity-head {
    display: none;
  }
  .small {
    display: inline;
  }
}
</style>
