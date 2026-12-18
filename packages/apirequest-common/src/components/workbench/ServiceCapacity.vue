<template>
  <section data-testid="service-capacity">
    <p v-if="loading" class="text-secondaryLight" role="status">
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
      <input
        v-model.trim="query"
        type="search"
        aria-label="搜索全部设置"
        class="input w-full rounded border border-divider px-3 py-2"
        placeholder="搜索全部设置，如超时、MCP 或 Mock"
      />
      <div
        v-if="!query"
        class="capacity-tabs grid grid-cols-3 gap-1 rounded-lg bg-primaryLight p-1"
        role="tablist"
        aria-label="限制与容量分类"
        @keydown="navigateTabs"
      >
        <button
          v-for="(group, index) in availableGroups"
          :id="tabId + index"
          :key="group.title"
          type="button"
          role="tab"
          :aria-selected="index === activeTab"
          :aria-controls="tabId + '-panel'"
          :tabindex="index === activeTab ? 0 : -1"
          class="rounded-md px-1 py-2 font-medium transition"
          :class="index === activeTab ? 'bg-primary text-accent shadow-sm' : 'text-secondary hover:text-secondaryDark'"
          @click="activeTab = index"
        >
          {{ group.title }}
        </button>
      </div>
      <p class="text-tiny text-secondaryLight">可选上限填 0 或留空即为不限。</p>
      <p v-if="!filteredGroups.length" class="text-secondaryLight" role="status">没有匹配的设置</p>
      <div
        :id="tabId + '-panel'"
        :role="query ? undefined : 'tabpanel'"
        :aria-labelledby="query ? undefined : tabId + activeTab"
        class="space-y-4"
      >
        <fieldset v-for="group in filteredGroups" :key="group.title" class="space-y-2">
          <legend v-if="query" class="mb-2 font-medium text-secondaryDark">
            {{ group.title }}
          </legend>
          <p v-if="group.hint" class="text-tiny text-secondaryLight">
            {{ group.hint }}
          </p>
          <div class="capacity-fields grid gap-2">
            <label
              v-for="[key, label, unit] in group.fields"
              :key="key"
              class="flex min-w-0 items-center justify-between gap-3 rounded border border-divider p-3"
            >
              <span class="min-w-0 space-y-1">
                <span class="block">{{ label }}</span>
                <span class="block text-tiny text-secondaryLight">
                  生效 {{ formatValue(view.values[key]) }} · 默认
                  {{ formatValue(view.fields[key].default) }} {{ unit }}
                </span>
              </span>
              <input
                :value="draft[key] === 0 ? '' : draft[key]"
                type="number"
                :min="allowsZeroCapacity(key) ? 0 : 1"
                :placeholder="allowsZeroCapacity(key) ? '不限' : undefined"
                :required="!allowsZeroCapacity(key)"
                @input="updateValue(key, $event)"
                class="input w-24 shrink-0"
                :aria-label="label"
                :disabled="saving || loading"
              />
            </label>
          </div>
        </fieldset>
      </div>
      <div class="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-divider bg-primary py-3">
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
        <span class="text-tiny text-secondaryLight">保存后所有分类一起生效</span>
      </div>
      <p v-if="saved" role="status" class="text-secondaryDark">
        已保存，限制与容量已更新。
      </p>
    </form>
  </section>
</template>

<script setup lang="ts">
import { allowsZeroCapacity, type CapacityKey } from "@apirequest/data"
import { setDetailBatchSize, setFolderRequestRate } from "~/helpers/remote-collections"
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue"
import { navigateTabs } from "~/helpers/ui-states"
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
    hint: "任务结果从完成时计时。审批有效期仅影响待审批操作。历史记录的实际保留天数在历史设置中选择。",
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
      ["loadMaxRequests", "压测请求数", "个"],
      ["loadMaxAttempts", "压测总尝试次数", "次"],
      ["executionScriptChars", "Web 执行脚本长度", "字符"],
      ["graphqlComplexity", "GraphQL 查询复杂度", "分"],
      ["syncPreviewCount", "云同步预览缓存数", "份"],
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

const formatValue = (value: number) => value === 0 ? "不限" : value
function updateValue(key: CapacityKey, event: Event) {
  saved.value = false
  const field = event.target as HTMLInputElement
  draft.value[key] = field.value === "" && allowsZeroCapacity(key) ? 0 : field.valueAsNumber
}
const query = ref("")
const form = ref<HTMLFormElement>()
const tabId = useId()
const activeTab = ref(0)
const availableGroups = computed(() => groups.map((group) => ({
  title: group.title,
  hint: "hint" in group ? group.hint : undefined,
  fields: [...group.fields].filter(([key]) => view.value?.fields[key]),
})).filter((group) => group.fields.length))
const filteredGroups = computed(() => {
  const term = query.value.toLowerCase()
  if (!term) return availableGroups.value.slice(activeTab.value, activeTab.value + 1)
  return availableGroups.value.map((group) => ({
    ...group,
    fields: group.fields.filter(([key, label]) =>
      (group.title + label + key).toLowerCase().includes(term)
    ),
  })).filter((group) => group.fields.length)
})

const view = ref<CapacityView>()
const draft = ref<Record<string, number>>({})
const loading = ref(false)
const saving = ref(false)
const saved = ref(false)
const error = ref("")
const controller = new AbortController()
const changed = computed(() =>
  Object.entries(draft.value).some(
    ([key, value]) => value !== view.value?.values[key]
  )
)

function apply(result: CapacityView) {
  view.value = result
  setDetailBatchSize(result.values.detailBatchSize)
  setFolderRequestRate(result.values.workspaceReads, result.values.rateWindowSeconds)
  draft.value = { ...result.values }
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
    apply(await readServiceCapacity(controller.signal))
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
      return !Number.isInteger(value) || value < (allowsZeroCapacity(key) ? 0 : 1)
    })
  )
  if (invalidTab >= 0) {
    query.value = ""
    activeTab.value = invalidTab
    await nextTick()
    form.value?.reportValidity()
    return
  }
  const overrides = Object.fromEntries(
    Object.entries(draft.value).filter(
      ([key, value]) => value !== view.value?.fields[key].default
    )
  )
  saving.value = true
  saved.value = false
  error.value = ""
  try {
    apply(
      await writeServiceCapacity(
        overrides,
        view.value.revision,
        controller.signal
      )
    )
    saved.value = true
  } catch (failure) {
    if (!controller.signal.aborted)
      error.value =
        failure instanceof Error ? failure.message : "无法保存限制与容量"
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
@container (min-width: 38rem) {
  .capacity-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (min-width: 48rem) {
  .capacity-tabs {
    grid-template-columns: repeat(auto-fit, minmax(5rem, 1fr));
  }
}
</style>
