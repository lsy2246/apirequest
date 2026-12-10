<template>
  <section class="workbench-panel p-5 sm:p-8" data-testid="service-capacity">
    <h3 class="heading">服务容量</h3>
    <p v-if="loading" class="mt-4 text-secondaryLight" role="status">
      正在读取服务容量…
    </p>
    <p v-if="error" class="mt-4 text-red-500" role="alert">{{ error }}</p>
    <HoppButtonSecondary
      v-if="!view && !loading"
      class="mt-3"
      label="重试"
      @click="load"
    />
    <form v-if="view" class="mt-4 space-y-5" @submit.prevent="save">
      <fieldset v-for="group in groups" :key="group.title" class="space-y-2">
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
              :max="key === 'mcpConfigMiB' ? 99 : undefined"
              required
            />
          </label>
        </div>
      </fieldset>
      <div class="flex flex-wrap items-center gap-2">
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
    hint: "Web 转发会流式返回上游响应。单份 MCP 配置最高 99 MiB，受桥接接口的 100 MiB 输入容量约束。",
    fields: [
      ["detailBatchSize", "工作台接口详情批量大小", "条 / 批"],
      ["relayBodyMiB", "Web 转发请求正文上限", "MiB"],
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
    hint: "压测请求数不能超过压测总尝试次数。",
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
] as const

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
