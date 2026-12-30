<template>
  <div class="flex flex-col gap-5 p-5">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="font-semibold text-secondaryDark">
          {{ t("workbench.load_test") }}
        </h2>
        <p class="mt-2 text-tiny text-secondaryLight">
          {{ t("workbench.load_description") }}
        </p>
      </div>
      <HoppButtonSecondary
        v-if="report && !running"
        :icon="IconDownload"
        :label="t('workbench.export_report')"
        @click="downloadWorkbenchReport(report)"
      />
    </div>
    <div
      class="flex items-center gap-3 overflow-hidden rounded border border-divider bg-primaryLight px-4 py-3"
    >
      <strong :style="{ color: getMethodLabelColor(request.method) }">{{
        request.method
      }}</strong>
      <span class="truncate font-mono text-tiny text-secondaryDark">{{
        request.endpoint
      }}</span>
    </div>
    <div v-if="!['GET','HEAD'].includes(request.method)" class="flex flex-wrap items-center gap-3">
      <button type="button" class="text-accent" @click="loadTables">从表选择 JSON 正文</button>
      <template v-if="sources.length">
        <select v-model="source" aria-label="压测数据表" @change="column=''"><option value="">原请求正文</option><option v-for="s in sources" :key="s.code" :value="s.code">{{s.name}}</option></select>
        <template v-if="source">
          <select v-model="column" aria-label="正文字段"><option value="">选择字段</option><option v-for="f in sourceFields" :key="f.name">{{f.name}}</option></select>
          <select v-model="sampleMode" aria-label="取值方式"><option value="sequence">顺序循环</option><option value="shuffle">随机无放回</option><option value="partition">分片循环</option></select>
          <template v-if="sampleMode==='partition'">第<input v-model.number="part" type="number" min="1" class="w-14"/>片，共<input v-model.number="parts" type="number" min="1" class="w-14"/>片</template>
          <span>确认后使用所选字段替换整个 JSON 正文，最多 500 条，不回写。</span>
        </template>
      </template>
    </div>
    <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <label class="flex min-w-0 flex-col gap-2">
        <span>{{ t("workbench.load_mode") }}</span>
        <span class="relative block">
          <select
            v-model="config.mode"
            class="h-9 w-full cursor-pointer appearance-none rounded border border-divider bg-primary px-3 pr-8 text-secondaryDark hover:border-dividerDark focus-visible:border-accent focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="running"
          >
            <option value="requests">{{ t("workbench.by_requests") }}</option>
            <option value="duration">{{ t("workbench.by_duration") }}</option>
          </select>
          <IconChevronDown
            class="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondaryLight"
            aria-hidden="true"
          />
        </span>
      </label>
      <label class="flex flex-col gap-2"
        ><span>{{ t("workbench.concurrency") }}</span
        ><input
          v-model.number="config.concurrency"
          type="number"
          min="1"
          :max="LOAD_TEST_LIMITS.concurrency"
          class="h-9 min-w-0 rounded border border-divider bg-primary px-3"
          :disabled="running"
      /></label>
      <label class="flex flex-col gap-2"
        ><span>{{
          t(
            config.mode === "requests"
              ? "workbench.request_count"
              : "workbench.duration_seconds"
          )
        }}</span
        ><input
          v-if="config.mode === 'requests'"
          v-model.number="config.requests"
          type="number"
          min="1"
          :max="LOAD_TEST_LIMITS.requests || undefined"
          class="h-9 min-w-0 rounded border border-divider bg-primary px-3"
          :disabled="running" /><input
          v-else
          v-model.number="config.durationSeconds"
          type="number"
          min="1"
          :max="LOAD_TEST_LIMITS.durationSeconds || undefined"
          class="h-9 min-w-0 rounded border border-divider bg-primary px-3"
          :disabled="running"
      /></label>
      <label class="flex flex-col gap-2"
        ><span>{{ t("workbench.timeout_ms") }}</span
        ><input
          v-model.number="config.timeoutMs"
          type="number"
          min="1"
          :max="LOAD_TEST_LIMITS.timeoutMs"
          class="h-9 min-w-0 rounded border border-divider bg-primary px-3"
          :disabled="running"
      /></label>
    </div>
    <p class="text-tiny text-secondaryLight">
      {{ t("workbench.load_snapshot_notice") }}
    </p>
    <p v-if="error" role="alert" class="text-red-500">{{ error }}</p>
    <div class="flex gap-3">
      <HoppButtonPrimary
        v-if="!running"
        :icon="IconPlay"
        :label="t('workbench.start_load_test')"
        :disabled="preparing"
        :loading="preparing"
        @click="prepare"
      /><HoppButtonPrimary
        v-else
        :icon="IconSquare"
        :label="t('action.stop')"
        @click="stop"
      />
    </div>
    <template v-if="report">
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div
          v-for="metric in metrics"
          :key="metric.label"
          class="rounded border border-divider bg-primary px-4 py-4"
        >
          <p class="text-tiny text-secondaryLight">{{ t(metric.label) }}</p>
          <strong class="mt-2 block text-xl font-semibold text-secondaryDark">{{
            metric.value
          }}</strong>
        </div>
      </div>
      <div class="rounded border border-divider p-4">
        <h3 class="mb-3 font-semibold">{{ t("workbench.throughput") }}</h3>
        <svg
          v-if="report.series.length"
          viewBox="0 0 800 120"
          class="h-32 w-full"
          role="img"
          :aria-label="t('workbench.throughput')"
        >
          <line
            x1="0"
            y1="115"
            x2="800"
            y2="115"
            stroke="var(--divider-color)"
          />
          <polyline
            :points="chartPoints"
            fill="none"
            stroke="var(--accent-color)"
            stroke-width="2.5"
          />
        </svg>
        <div class="flex flex-wrap gap-2">
          <span
            v-for="(count, status) in report.statuses"
            :key="status"
            class="rounded bg-primaryLight px-3 py-1 text-tiny"
            >{{ loadStatusLabel(status) }}: {{ count }}</span
          >
        </div>
      </div>
      <p v-if="report.state === 'stopped'" class="text-secondaryLight">
        {{ t("workbench.load_stopped") }} {{ report.cancelled }}
      </p>
      <p v-if="report.cleanupIncomplete" role="alert" class="text-red-500">
        {{ t("workbench.cleanup_incomplete") }}
      </p>
      <p v-if="report.state === 'limit'" class="text-secondaryLight">
        {{ t("workbench.load_limit") }}
      </p>
    </template>
    <HoppSmartConfirmModal
      :show="confirming"
      :title="
        t('workbench.confirm_load', {
          target: confirmedTarget,
          concurrency: confirmedConfig?.concurrency,
          amount:
            confirmedConfig?.mode === 'requests'
              ? confirmedConfig.requests
              : `${confirmedConfig?.durationSeconds}s`,
        })
      "
      @hide-modal="confirming = false"
      @resolve="start"
    />
  </div>
</template>
<script setup lang="ts">
import { v4 as uuidV4 } from "uuid"
import { getMethodLabelColor } from "~/helpers/rest/labelColoring"
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue"
import { useWorkbenchUpdateBlocker } from "~/helpers/workbench-update"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import { readServiceCapacity } from "~/helpers/service-capacity"
import { useService } from "dioc/vue"
import type {Table} from "~/helpers/data-tables"
import type { LoadTableSample, HoppRESTRequest } from "@apirequest/data"
import { cloneDeep } from "lodash-es"
import { useI18n } from "~/composables/i18n"
import {
  downloadWorkbenchReport,
  useWorkbenchReports,
} from "~/composables/workbenchReports"
import { KernelInterceptorService } from "~/services/kernel-interceptor.service"
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import {
  LOAD_TEST_LIMITS,
  LoadTestRunner,
  setLoadTestLimits,
  validateLoadTestConfig,
  type LoadTestConfig,
  type LoadTestReport,
} from "~/helpers/load-test/runner"
import { prepareLoadTest } from "~/helpers/load-test/prepare"
import IconChevronDown from "~icons/lucide/chevron-down"
import IconPlay from "~icons/lucide/play"
import IconSquare from "~icons/lucide/square"
import IconDownload from "~icons/lucide/download"
function loadStatusLabel(status: string) {
  if (status === "workbench-429") return "工作台频率超限 (429)"
  if (status === "workbench-503") return "工作台转发不可用 (503)"
  return status
}

const props = defineProps<{
  request: HoppRESTRequest
  inherited?: HoppInheritedProperty
  initialConfig?: Partial<LoadTestConfig>
}>()
const t = useI18n()
onMounted(() => {
  void readServiceCapacity().then(({ values }) => {
    setLoadTestLimits({
      concurrency: values.loadMaxConcurrency,
      requests: values.loadMaxRequests,
      durationSeconds: values.loadMaxDurationSeconds,
      timeoutMs: values.loadMaxTimeoutMs,
      attempts: values.loadMaxAttempts,
    })
  }).catch(() => {})
})
const interceptor = useService(KernelInterceptorService)
const { add } = useWorkbenchReports()
const config = reactive<LoadTestConfig>({
  mode: "requests",
  concurrency: 2,
  requests: 20,
  durationSeconds: 10,
  timeoutMs: 10000,
  ...props.initialConfig,
})
const running = ref(false)
const preparing = ref(false)
useWorkbenchUpdateBlocker(() => running.value || preparing.value)
const confirming = ref(false)
const confirmedTarget = ref("")
const sources=ref<Table[]>([]),source=ref(""),column=ref(""),sampleMode=ref<LoadTableSample["mode"]>("sequence"),part=ref(1),parts=ref(1)
const sourceFields=computed(()=>sources.value.find(t=>t.code===source.value)?.fields.filter(f=>f.type==="json"))
let frozen:LoadTableSample|undefined
async function loadTables(){
  try{
    const {tablesAPI}=await import("~/helpers/data-tables")
    sources.value=(await tablesAPI({op:"tables"})).filter((t:Table)=>t.fields.some(f=>f.type==="json"))
    source.value="";column.value=""
    error.value=sources.value.length?"":"没有包含 JSON 字段的数据表"
  }catch(e){error.value=(e as Error).message}
}
const report = shallowRef<LoadTestReport>()
const runner = shallowRef<LoadTestRunner>()
const relay = shallowRef<Awaited<ReturnType<typeof import("~/helpers/relay-request").serializeRelayRequest>>>()
const life = new AbortController()
let backendID: string | undefined
let refreshTimer: ReturnType<typeof setTimeout> | undefined

async function refreshBackend() {
  if (!alive || !backendID) return
  try {
    const detail = await workbenchMcpAPI<{ status: string; load?: LoadTestReport }>(
      `execution/load/${encodeURIComponent(backendID)}`, undefined, life.signal
    )
    if (life.signal.aborted) return
    if (detail.load) report.value = detail.load
    running.value = detail.status === "running"
    if (!running.value) sessionStorage.removeItem("workbench-active-load-test")
    else refreshTimer = setTimeout(refreshBackend, 500)
  } catch (failure) {
    if (life.signal.aborted) return
    error.value = (failure as Error).message
    refreshTimer = setTimeout(refreshBackend, 1500)
  }
}

async function stop() {
  if (!backendID) return runner.value?.stop()
  try {
    await workbenchMcpAPI(`execution/load/${encodeURIComponent(backendID)}/stop`, {})
  } catch (failure) {
    error.value = (failure as Error).message
  }
}
onMounted(() => {
  if (!import.meta.env.VITE_WORKBENCH_WEB) return
  backendID = sessionStorage.getItem("workbench-active-load-test") ?? undefined
  if (backendID) {
    running.value = true
    void refreshBackend()
  }
})
const error = ref("")
let runName = ""
let confirmedConfig: LoadTestConfig | undefined
let alive = true
const prepare = async () => {
  if (running.value || preparing.value) return
  error.value = ""
  preparing.value = true
  try {
    confirmedConfig = { ...config }
    validateLoadTestConfig(confirmedConfig)
    // 确认和执行使用同一次准备的请求，避免确认期间的编辑改变压测目标。
    runName = props.request.name
    frozen=undefined
    let suffix=""
    if(source.value){
      const table=source.value,key=column.value,mode=sampleMode.value
      if(!key)throw Error("请选择压测正文字段")
      const {tablesAPI}=await import("~/helpers/data-tables")
      const {total,items}=await tablesAPI({op:"find",table,limit:500,select:[key],desc:false})
      if(total>500||!total||items.some((r:any)=>r[key]==null))throw Error("请选择 1 至 500 条且正文非空的数据")
      frozen={bodies:items.map((r:any)=>JSON.stringify(r[key])),mode,part:mode==="partition"?part.value:1,parts:mode==="partition"?parts.value:1}
      suffix=" · "+table+"."+key+"（"+total+" 条）"
    }
    const prepared = await prepareLoadTest(
      cloneDeep(props.request),
      props.inherited,
      interceptor,undefined,frozen
    )
    if (!alive) return
    runner.value = prepared.runner
    relay.value = prepared.relay
    confirmedTarget.value = prepared.target+suffix
    confirming.value = true
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : t("workbench.invalid_load_config")
  } finally {
    preparing.value = false
  }
}
const start = async () => {
  confirming.value = false
  if ((!runner.value && !relay.value) || !confirmedConfig || running.value) return
  running.value = true
  error.value = ""
  if (import.meta.env.VITE_WORKBENCH_WEB && relay.value) {
    try {
      const job = await workbenchMcpAPI<{ id: string }>("execution/load", {
        id: uuidV4(), name: runName, request: relay.value, config: confirmedConfig, sample:frozen,
      })
      backendID = job.id
      sessionStorage.setItem("workbench-active-load-test", backendID)
      await refreshBackend()
    } catch (failure) {
      if (alive) {
        running.value = false
        error.value = (failure as Error).message
      }
    }
    return
  }
  try {
    const result = await runner.value!.run(confirmedConfig, (value) => {
      if (alive) report.value = value
    })
    await add({
      id: result.id,
      kind: "load",
      name: runName,
      createdAt: result.startedAt,
      summary: {
        completed: result.completed,
        failed: result.failed,
        elapsedMs: result.elapsedMs,
      },
      load: result,
    })
  } catch {
    if (alive) error.value = t("workbench.load_failed")
  } finally {
    if (alive) running.value = false
  }
}
onBeforeUnmount(() => {
  alive = false
  life.abort()
  clearTimeout(refreshTimer)
  runner.value?.stop()
})
const metrics = computed(() => {
  const r = report.value
  if (!r) return []
  return [
    { label: "workbench.completed", value: String(r.completed) },
    {
      label: "workbench.requests_per_second",
      value: r.requestsPerSecond.toFixed(1),
    },
    {
      label: "workbench.error_rate",
      value: `${(r.completed ? (r.failed / r.completed) * 100 : 0).toFixed(1)}%`,
    },
    {
      label: "workbench.average_latency",
      value: `${r.averageMs.toFixed(1)} ms`,
    },
    { label: "workbench.p50", value: `${r.p50Ms.toFixed(1)} ms` },
    { label: "workbench.p95", value: `${r.p95Ms.toFixed(1)} ms` },
    { label: "workbench.p99", value: `${r.p99Ms.toFixed(1)} ms` },
    { label: "workbench.max_latency", value: `${r.maxMs.toFixed(1)} ms` },
  ]
})
const chartPoints = computed(() => {
  const points = report.value?.series ?? []
  const max = Math.max(
    1,
    ...points.map((point) => point.succeeded + point.failed)
  )
  return points
    .map(
      (point, index) =>
        `${points.length === 1 ? 400 : (index / (points.length - 1)) * 800},${115 - ((point.succeeded + point.failed) / max) * 100}`
    )
    .join(" ")
})
</script>
