<template>
  <section data-testid="service-capacity">
    <p v-if="loading" class="text-secondaryLight" role="status">
      正在读取服务容量…
    </p>
    <p v-if="error" class="mt-4 text-red-500" role="alert">{{ error }}</p>
    <HoppButtonSecondary
      v-if="!view && !loading"
      class="mt-3"
      label="重试"
      @click="load"
    />
    <form v-if="view" class="space-y-5" @submit.prevent="save">
      <input v-model.trim="query" type="search" aria-label="搜索容量设置"
        class="input w-full rounded border border-divider px-3 py-2"
        placeholder="搜索设置，如审批、用例、超时或 Mock" />
      <p v-if="!filteredGroups.length" class="text-secondaryLight">没有匹配的设置</p>
      <fieldset v-for="group in filteredGroups" :key="group.title" class="space-y-2">
        <legend class="mb-2 font-medium text-secondaryDark">
          {{ group.title }}
        </legend>
        <p v-if="group.hint" class="text-tiny text-secondaryLight">
          {{ group.hint }}
        </p>
        <div class="grid gap-2 sm:grid-cols-2">
          <label
            v-for="[key, label, unit] in group.fields"
            :key="key"
            class="flex min-w-0 items-center justify-between gap-3 rounded border border-divider p-3"
          >
            <span class="min-w-0 space-y-1">
              <span class="block">{{ label }}</span>
              <span class="block text-tiny text-secondaryLight">
                生效 {{ view.values[key] }} · 默认
                {{ view.fields[key].default }} {{ unit }}
              </span>
            </span>
            <input
              v-model.number="draft[key]"
              type="number"
              class="input w-24 shrink-0"
              :aria-label="label"
              :disabled="saving || loading"
              required
            />
          </label>
        </div>
      </fieldset>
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
          label="填入默认值"
          :disabled="saving || loading"
          @click="fillDefaults"
        />
        <HoppButtonSecondary
          type="button"
          label="重新读取"
          :disabled="saving || loading"
          @click="load"
        />
        <span class="text-tiny text-secondaryLight">保存后对新请求生效</span>
      </div>
      <p v-if="saved" role="status" class="text-secondaryDark">
        已保存，服务容量已更新。
      </p>
    </form>
  </section>
</template>

<script setup lang="ts">
import { setDetailBatchSize, setFolderRequestRate } from "~/helpers/remote-collections"
import { computed, onBeforeUnmount, onMounted, ref } from "vue"
import {
  readServiceCapacity,
  writeServiceCapacity,
  type CapacityView,
} from "~/helpers/service-capacity"

const groups = [
  {
    title: "请求频率",
    hint: "按客户端 IP 和接口计数。次数设为 0 可关闭对应限频。目录读取会按工作台读取额度安排请求，遇到 429 时遵循服务端重试时间。",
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
    title: "连接与超时",
    hint: "Web 转发未单独设置超时时使用此值；单次设置更长时间也以此值为上限。降低并发上限后，已在途的请求和已建立的连接可以继续完成。",
    fields: [
      ["relayConcurrency", "Web 转发在途请求", "个 / 服务"],
      ["eventConnections", "实时事件流连接", "条 / 工作区"],
      ["relayTimeoutSeconds", "Web 转发超时", "秒"],
    ],
  },
  {
    title: "数据大小",
    hint: "Web 转发会流式返回上游响应。调试页和历史记录的响应正文超过预览上限时可下载完整文件。配置包的导入与导出共用大小及条目设置。",
    fields: [
      ["detailBatchSize", "工作台接口详情批量大小", "条 / 批"],
      ["relayBodyMiB", "Web 转发请求正文上限", "MiB"],
      ["responsePreviewKiB", "响应正文预览上限", "KiB"],
      ["collectionImportMiB", "集合导入 API 大小", "MiB"],
      ["configImportMiB", "配置包导入大小", "MiB"],
      ["jsonBodyMaxMiB", "普通 JSON 请求体", "MiB"],
      ["syncFileMiB", "同步文件大小", "MiB"],
      ["mockBodyMiB", "Mock 请求体大小", "MiB"],
      ["mockRegexInputKiB", "Mock 正则条件输入上限", "KiB"],
      ["mockRulesMiB", "Mock 规则元数据", "MiB"],
      ["mockFilesMiB", "单个 Mock 的文件总量", "MiB"],
      ["mcpConfigMiB", "单份配置内容上限", "MiB"],
    ],
  },
  {
    title: "列表与导入",
    fields: [
      ["folderPageSize", "目录接口每页条数", "条"],
      ["searchResultSize", "接口搜索结果条数", "条"],
      ["configPageSize", "配置列表每页上限", "条"],
      ["workspaceImportEntries", "配置包导入条目", "条"],
      ["workspaceImportTimeoutSeconds", "配置包导入事务超时", "秒"],
      ["mockRuleCount", "Mock 规则条数", "条"],
    ],
  },
  {
    title: "工作台校验与运行",
    hint: "压测达到请求目标或总尝试次数时结束。",
    fields: [
      ["mcpReasonChars", "MCP 修改理由长度", "字符"],
      ["mcpNameChars", "MCP 名称长度", "字符"],
      ["syncTimeoutSeconds", "同步连接超时", "秒"],
      ["automationMaxIterations", "自动化迭代次数", "次"],
      ["automationMaxDelaySeconds", "自动化迭代间隔", "秒"],
      ["notificationChannels", "通知渠道数量", "个"],
      ["loadMaxConcurrency", "压测并发数", "个"],
      ["loadMaxRequests", "压测请求数", "个"],
      ["loadMaxDurationSeconds", "压测最长时长", "秒"],
      ["loadMaxTimeoutMs", "压测单请求超时", "毫秒"],
      ["loadMaxAttempts", "压测总尝试次数", "次"],
      ["graphqlComplexity", "GraphQL 查询复杂度", "分"],
    ],
  },
  {
    title: "MCP 与审批",
    hint: "降低审批容量不会删除历史。桥接进程在发现工具或读取帮助时刷新参数。",
    fields: [
      ["proposalHistoryLimit", "审批历史总数", "条"],
      ["proposalPageSize", "审批列表每页", "条"],
      ["proposalTtlMinutes", "待审批有效期", "分钟"],
      ["mcpCaseCount", "MCP 单接口用例及批量变更", "条"],
      ["mcpDeleteFolders", "删除预览包含目录数", "个"],
      ["mcpResourceOffset", "资源列表起始偏移上限", "条"],
      ["mcpBridgeConcurrency", "MCP 桥接并发", "个"],
      ["mcpBridgeTimeoutMs", "MCP 桥接请求超时", "毫秒"],
      ["captureRuleCount", "抓包规则数", "条"],
    ],
  },
  {
    title: "测试用例与定时任务",
    hint: "用例超时留空时使用默认值，单独填写的时长优先生效。",
    fields: [
      ["caseDefaultTimeoutMs", "用例默认超时", "毫秒"],
      ["caseFileMiB", "用例单个附件", "MiB"],
      ["caseSearchResults", "用例搜索匹配数", "条"],
      ["pathSuggestions", "路径搜索建议数", "条"],
      ["searchQueryChars", "接口及用例搜索词长度", "字符"],
      ["scheduleIntervalMinutes", "定时运行间隔上限", "分钟"],
      ["scheduleVariables", "定时计划环境覆盖项", "个"],
      ["scheduleValueChars", "定时计划单项覆盖值", "字符"],
      ["executionScriptChars", "Web 执行脚本长度", "字符"],
    ],
  },
  {
    title: "Mock 条件与响应",
    hint: "新建规则的默认时长以相应超时上限为准。",
    fields: [
      ["mockConditions", "单条规则条件数", "个"],
      ["mockSteps", "单条规则步骤数", "个"],
      ["mockResponseChars", "固定响应正文", "字符"],
      ["mockSseEvents", "单次SSE事件数", "个"],
      ["mockSseDurationMs", "SSE响应总间隔", "毫秒"],
      ["mockStepTimes", "单步骤重复次数", "次"],
      ["mockStepDelayMs", "步骤延迟上限", "毫秒"],
      ["mockUpstreamTimeoutMs", "Mock 上游转发超时上限", "毫秒"],
      ["mockDefaultUpstreamMs", "Mock 上游转发默认超时", "毫秒"],
      ["mockScriptChars", "Mock 脚本长度", "字符"],
      ["mockScriptTimeoutMs", "Mock 脚本超时上限", "毫秒"],
      ["mockDefaultScriptMs", "Mock 脚本默认超时", "毫秒"],
      ["mockScriptConcurrency", "Mock 脚本并发", "个"],
      ["mockScriptQueue", "Mock 脚本排队数", "个"],
    ],
  },
  {
    title: "实时连接与消息",
    fields: [
      ["socketMessageKiB", "WebSocket 收发消息", "KiB"],
      ["socketBufferKiB", "WebSocket 转发缓冲", "KiB"],
      ["mockSocketMessageKiB", "Mock 接收消息", "KiB"],
      ["mockSocketPending", "Mock 待处理消息", "条"],
      ["mockSocketLogCount", "Mock 单连接消息记录", "条"],
      ["mockSocketLogKiB", "Mock 消息记录单条长度", "KiB"],
      ["mockSocketMessages", "Mock 回复消息及匹配器数量", "条"],
      ["mockSocketReplyKiB", "Mock 单条回复", "KiB"],
    ],
  },
  {
    title: "历史、报告与同步",
    hint: "分页与摘录只影响显示内容。保留期限仍在历史设置中选择。",
    fields: [
      ["historyPageSize", "历史结果每页", "条"],
      ["historyRetentionDays", "历史保留天数上限", "天"],
      ["historyExcludedRequests", "MCP 历史排除接口数", "个"],
      ["historyMetadataKiB", "历史响应元数据", "KiB"],
      ["historyDownloadMs", "历史链接文件下载超时", "毫秒"],
      ["loadReportPageSize", "压测报告每页", "条"],
      ["snapshotTextChars", "报告请求快照文本", "字符"],
      ["syncPreviewCount", "云同步预览缓存数", "份"],
      ["syncPreviewMinutes", "云同步预览有效期", "分钟"],
    ],
  },
  {
    title: "通知与失败明细",
    fields: [
      ["webhookTimeoutMs", "通知投递超时", "毫秒"],
      ["webhookAttempts", "通知投递总尝试次数", "次"],
      ["webhookFailures", "通知失败步骤数", "条"],
      ["webhookDetails", "每步错误、断言及每条断言消息数", "条"],
      ["feishuFailures", "飞书失败步骤和执行错误数", "条"],
      ["feishuDetails", "飞书每步错误、断言及消息数", "条"],
    ],
  },
] as const

const query = ref("")
const filteredGroups = computed(() => {
  const term = query.value.toLowerCase()
  return groups.map((group) => ({
    ...group,
    hint: "hint" in group ? group.hint : undefined,
    fields: [...group.fields].filter(([key, label]) =>
      view.value?.fields[key] && (group.title + label + key).toLowerCase().includes(term)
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
        failure instanceof Error ? failure.message : "无法读取服务容量"
  } finally {
    loading.value = false
  }
}
async function save() {
  if (!view.value || saving.value || loading.value || !changed.value) return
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
        failure instanceof Error ? failure.message : "无法保存服务容量"
  } finally {
    saving.value = false
  }
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>
