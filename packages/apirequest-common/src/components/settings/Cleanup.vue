<template>
  <section class="cleanup">
    <div class="flex flex-wrap items-center gap-3">
      <strong class="mr-auto text-secondaryDark"
        >{{ t("retention.estimate") }} · {{ size(total) }}</strong
      >
      <HoppButtonSecondary
        :label="t('action.refresh')"
        :disabled="loading"
        @click="load"
      />
      <HoppButtonPrimary
        :label="t('retention.manual')"
        :disabled="!readySelection.length"
        @click="manual(readySelection)"
      />
    </div>
    <div class="meter" aria-hidden="true">
      <span
        v-for="(kind, i) in kinds"
        :key="kind"
        :style="{ background: colors[i], flexGrow: stats[kind]?.bytes || 0 }"
      />
    </div>
    <p v-if="error" role="alert" class="text-red-500">{{ error }}</p>
    <div class="category column-labels">
      <label
        ><input
          type="checkbox"
          :disabled="!available.length"
          :checked="allSelected"
          :indeterminate="!!readySelection.length && !allSelected"
          @change="selected = allSelected ? [] : [...available]"
        />{{ t("retention.category") }}</label
      >
      <span>{{ t("retention.quantity") }}</span
      ><span>{{ t("retention.bytes") }}</span
      ><span>{{ t("history_results.automatic") }}</span>
    </div>
    <div v-for="(kind, i) in kinds" :key="kind" class="category">
      <label
        ><input
          v-model="selected"
          type="checkbox"
          :value="kind"
          :disabled="!stats[kind]"
        /><i :style="{ background: colors[i] }" />{{ name(kind) }}</label
      >
      <span>{{
        stats[kind]?.count.toLocaleString() ?? (isLoading(kind) ? "…" : "—")
      }}</span>
      <span>{{ stats[kind] ? size(stats[kind]!.bytes) : "—" }}</span>
      <span
        class="rule"
        :class="{ 'text-secondaryLight': !getRule(kind).enabled }"
        ><template v-if="kind === 'history' && state?.historyConflict">{{
          t("retention.conflict")
        }}</template
        ><template v-else
          >{{ summary(kind)
          }}<template v-if="kind === 'history' && getRule('responses').enabled"
            ><br />{{ name("responses") }} ·
            {{ summary("responses") }}</template
          ></template
        ></span
      >
      <div class="actions">
        <button type="button" :disabled="!state" @click="edit(kind)">
          {{ t("retention.rule") }}
        </button>
        <button v-if="stats[kind]" type="button" @click="manual([kind])">
          {{ t("retention.manual") }}
        </button>
        <button v-else-if="isLoading(kind)" type="button" disabled>
          {{ t("state.loading") }}
        </button>
        <button v-else type="button" @click="state ? loadStats(kind) : load()">
          {{ t("action.retry") }}
        </button>
      </div>
    </div>
    <p class="mt-3 text-secondaryLight">{{ t("retention.safety") }}</p>
    <Drawer
      v-if="editing"
      :title="
        name(editing === 'responses' ? 'history' : editing) +
        ' · ' +
        t('history_results.automatic')
      "
      :dirty="dirty"
      :busy="busy"
      @close="editing = undefined"
    >
      <form class="editor" @submit.prevent="save">
        <fieldset class="editor" :disabled="busy">
          <HistoryContent
            v-if="historyRule && draft.content"
            v-model="draft.content"
          />
          <div v-else-if="historyRule && !unified" class="space-y-2">
            <span>{{ t("retention.scope") }}</span>
            <WorkbenchSelect
              :model-value="editing"
              :label="t('retention.scope')"
              :options="scopeOptions"
              @update:model-value="switchRule"
            />
            <p class="text-secondaryLight">{{ t("retention.independent") }}</p>
          </div>
          <label
            ><input v-model="draft.enabled" type="checkbox" />{{
              t("history_results.enable_auto")
            }}</label
          >
          <p class="text-secondaryLight">{{ t("retention.timing") }}</p>

          <label
            >{{ t("history_results.retention_days")
            }}<input
              v-model.number="draft.days"
              type="number"
              min="0"
              :max="historyRule ? serviceLimits.historyRetentionDays : 36500"
              required
          /></label>
          <label
            >{{ t("retention.keep")
            }}<input
              v-model.number="draft.count"
              type="number"
              min="0"
              max="100000000"
              required
          /></label>
          <p class="text-secondaryLight">{{ t("retention.ruleHint") }}</p>
          <template v-if="editing === 'capture' || historyRule">
            <label
              >{{ t("retention.max")
              }}<input
                v-model.number="draft.maxMiB"
                type="number"
                min="0"
                max="100000000"
                required
            /></label>
            <label v-if="draft.maxMiB"
              >{{ t("retention.target")
              }}<input
                v-model.number="draft.targetMiB"
                type="number"
                min="1"
                :max="draft.maxMiB - 1"
                required
            /></label>
          </template>
          <details
            v-if="historyRule && unified && draft.exclusions"
            class="border-t border-divider pt-4"
            @toggle="
              exclusionsOpen = ($event.target as HTMLDetailsElement).open
            "
          >
            <summary class="cursor-pointer font-medium">
              {{ t("history_results.excluded_requests") }}
            </summary>
            <div v-if="exclusionsOpen" class="mt-3 space-y-2">
              <p class="text-secondaryLight">{{ t("retention.follow") }}</p>
              <HistoryExclusions v-model:follow="draft.exclusions" compact />
            </div>
          </details>
        </fieldset>
        <p v-if="!validRule" class="text-red-500">
          {{ t("retention.invalid") }}
        </p>
        <p v-if="message" role="alert" class="text-red-500">{{ message }}</p>
        <p v-if="trial" role="status">
          {{
            t("history_results.preview_report", {
              count: trial.count,
              size: size(trial.bytes),
            })
          }}
          · {{ t("retention.skipped") }} {{ trial.skipped }}
        </p>
        <HoppButtonPrimary
          type="submit"
          :label="
            draft.enabled && !trial
              ? t('history_results.preview_cleanup')
              : t('action.save')
          "
          :loading="busy"
          :disabled="
            busy ||
            exclusionsDirty ||
            (!dirty && !(historyRule && state?.historyConflict)) ||
            !validRule
          "
        />
      </form>
      <details
        v-if="historyRule && !unified"
        class="mt-5 border-t border-divider pt-4"
        @toggle="exclusionsOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary class="cursor-pointer font-medium">
          {{ t("history_results.excluded_requests") }}
        </summary>
        <div v-if="exclusionsOpen" class="mt-3 flex flex-col gap-3">
          <template v-if="exclusions">
            <HistoryExclusions v-model="exclusions" compact />
            <HoppButtonSecondary
              :label="t('retention.saveExclusions')"
              :disabled="busy || !exclusionsDirty"
              @click="saveExclusions"
            />
          </template>
          <button
            v-else-if="exclusionError"
            type="button"
            @click="loadExclusions"
          >
            {{ t("action.retry") }}
          </button>
          <span v-else>{{ t("state.loading") }}</span>
          <p v-if="exclusionError" role="alert" class="text-red-500">
            {{ t("history_results.error") }}
          </p>
        </div>
      </details>
    </Drawer>
    <Drawer
      v-if="targets.length"
      :title="t('retention.manual')"
      :busy="busy"
      @close="close"
    >
      <div class="editor">
        <strong v-if="!jobs.length">{{ targets.map(name).join(" · ") }}</strong>
        <fieldset v-if="!jobs.length" class="editor" :disabled="busy">
          <HistoryContent v-if="manualHistory" v-model="manualContent" />
          <div
            v-else-if="
              !unified &&
              (targets.includes('history') || targets.includes('responses'))
            "
            class="space-y-2"
          >
            <span>{{ t("retention.scope") }}</span>
            <WorkbenchSelect
              :model-value="
                targets.includes('responses') ? 'responses' : 'history'
              "
              :options="scopeOptions"
              :label="t('retention.scope')"
              @update:model-value="switchManual"
            />
          </div>
          <WorkbenchSelect
            v-model="mode"
            :label="t('retention.rule')"
            :options="ruleOptions"
          />
          <label v-if="mode === 'days' || mode === 'count'"
            >{{
              mode === "days"
                ? t("history_results.older_than_days")
                : t("retention.keep")
            }}
            <input v-model.number="amount" type="number" min="1" />
          </label>
          <template v-if="mode === 'range'">
            <label
              >{{ t("retention.from")
              }}<input v-model="from" type="datetime-local"
            /></label>
            <label
              >{{ t("retention.before")
              }}<input v-model="before" type="datetime-local"
            /></label>
          </template>
          <div v-if="manualHistory" class="min-w-0 space-y-3">
            <label class="flex items-center gap-2">
              <input v-model="limited" type="checkbox" data-limit-requests />
              {{ t("retention.specify") }}
              <span v-if="!limited" class="text-secondaryLight"
                >· {{ t("filter.all") }}</span
              >
            </label>
            <HistoryExclusions
              v-if="limited"
              v-model="requestIds"
              manual
              compact
            />
            <p v-if="limited && !requestIds.length" class="text-secondaryLight">
              {{ t("retention.chooseRequest") }}
            </p>
          </div>
          <input
            v-else
            v-model.trim="search"
            type="search"
            maxlength="256"
            :placeholder="t('retention.search')"
            :aria-label="t('action.search')"
          />
          <WorkbenchSelect
            v-if="
              targets.length === 1 && ['automation', 'ai'].includes(targets[0])
            "
            v-model="status"
            :label="t('action.filter')"
            :options="statusOptions"
          />
          <WorkbenchSelect
            v-if="targets.length === 1 && targets[0] === 'automation'"
            v-model="trigger"
            :label="t('action.filter')"
            :options="[
              { value: '', label: t('filter.all') },
              { value: 'manual', label: t('retention.manualRun') },
              { value: 'schedule', label: t('workbench_schedule.run') },
            ]"
          />
          <input
            v-if="
              targets.length === 1 &&
              ['automation', 'mock'].includes(targets[0])
            "
            v-model.trim="group"
            :placeholder="t('retention.group')"
            :aria-label="t('retention.group')"
          />
          <WorkbenchSelect
            v-if="targets.length === 1 && targets[0] === 'responses'"
            v-model="trigger"
            :label="t('history_results.result_type')"
            :options="resultTypes"
          />
          <p class="text-secondaryLight">{{ t("retention.safety") }}</p>
          <HoppButtonPrimary
            :label="t('history_results.preview_cleanup')"
            :disabled="busy || !validCriteria"
            :loading="busy"
            @click="preview"
          />
        </fieldset>
        <template v-else>
          <div v-for="job in jobs" :key="job.kind" class="space-y-2">
            <div class="flex flex-wrap justify-between gap-2">
              <strong>{{ name(job.kind) }}</strong
              ><span
                >{{ job.count }} · {{ size(job.bytes) }} ·
                {{ t("retention.skipped") }} {{ job.skipped }}</span
              >
            </div>
            <p
              v-if="job.kind === 'history' && manualHistory"
              class="text-secondaryLight"
            >
              {{ contentText }} ·
              {{ limited ? t("retention.specify") : t("filter.all") }}
            </p>
            <details v-if="job.samples.length" class="text-secondaryLight">
              <summary class="cursor-pointer">
                {{ t("retention.quantity") }} {{ job.count + job.remaining }} →
                {{ job.remaining }}
              </summary>
              <p
                v-for="(sample, i) in job.samples"
                :key="i"
                class="mt-1 truncate"
              >
                {{ new Date(sample.time).toLocaleString() }} ·
                {{ sample.name || name(job.kind) }}
              </p>
            </details>
          </div>
          <p v-if="!started" class="text-red-500">
            {{ t("retention.irreversible") }}
          </p>
          <template v-else>
            <progress class="w-full" :max="planned || 1" :value="processed" />
            <p role="status">
              {{ processed }} / {{ planned }} · {{ t("retention.removed") }}
              {{ removed }} · {{ t("retention.skipped") }}
              {{
                processed - removed + jobs.reduce((n, j) => n + j.skipped, 0)
              }}
            </p>
          </template>
          <HoppButtonSecondary
            v-if="busy"
            :label="t('action.stop')"
            :disabled="stopped"
            @click="stopped = true"
          />
          <div v-else class="flex flex-wrap justify-end gap-3">
            <HoppButtonSecondary :label="t('action.edit')" @click="resetJobs" />
            <HoppButtonPrimary
              v-if="!started"
              :label="
                t('history_results.confirm_cleanup') + ' (' + planned + ')'
              "
              :disabled="!planned"
              @click="execute"
            />
            <HoppButtonPrimary
              v-else-if="processed < planned"
              :label="t('action.retry')"
              @click="execute"
            />
            <HoppButtonPrimary
              v-else
              :label="t('action.close')"
              @click="close"
            />
          </div>
        </template>
        <p v-if="message" role="alert" class="text-red-500">{{ message }}</p>
      </div>
    </Drawer>
    <p class="mt-2 text-secondaryLight">上述自动清理和规则试算会跳过最近 5 分钟的 Mock 数据及最近 1 小时的其他数据。手动全部清理不受此时间保护。</p>
    <TableCleanup />
  </section>
</template>

<script setup lang="ts">
import {
  computed,
  watch,
  onMounted,
  onBeforeUnmount,
  ref,
  shallowRef,
} from "vue"
import {
  historyDefaults,
  retentionCriteria,
  retentionDefault,
  retentionKinds,
  retentionRule,
  type RetentionKind,
  type RetentionStats,
  type RetentionCriteria,
} from "@apirequest/data"
import {
  categoryStats,
  prepareRetention,
  retentionSettings,
  saveRetention,
  type RetentionSettings,
  type CleanupJob,
} from "~/helpers/retention"
import { formatBytes } from "~/helpers/workbench-history-results"
import { serviceLimits } from "~/helpers/service-limits"
import { useI18n } from "~/composables/i18n"
import { workbenchSchedulesAvailable } from "~/helpers/workbench-mcp"
import WorkbenchSelect from "../workbench/Select.vue"
import Drawer from "./Drawer.vue"
import TableCleanup from "./TableCleanup.vue"
import HistoryContent from "./HistoryContent.vue"
import HistoryExclusions from "../history/Exclusions.vue"
import {
  historyResultAPI,
  type HistoryResultPolicy,
} from "~/helpers/workbench-history-results"

const t = useI18n()
// 桌面端的本地历史库沿用自己的保留策略，不能把部分清理指令交给只支持整条删除的旧执行器。
const unified = workbenchSchedulesAvailable()
const name = (kind: RetentionKind) => t(`retention.${kind}`)
const size = (bytes: number) => formatBytes(String(bytes))
const kinds = retentionKinds.filter((k) => k !== "responses")
const colors = [
  "#4581dc",
  "#21a98a",
  "#9772dc",
  "#e8a139",
  "#31a8c6",
  "#d96b89",
]
const state = shallowRef<RetentionSettings>()
const stats = ref<Partial<Record<RetentionKind, RetentionStats>>>({})
const available = computed(() => kinds.filter((k) => stats.value[k]))
const total = computed(() =>
  Object.values(stats.value).reduce((n, r) => n + r.bytes, 0)
)
const selected = ref<RetentionKind[]>([])
// 刷新时保留勾选，但只有统计已返回的分类能进入本次清理。
const readySelection = computed(() =>
  selected.value.filter((k) => stats.value[k])
)
const allSelected = computed(
  () =>
    !!available.value.length &&
    readySelection.value.length === available.value.length
)
const readingSettings = ref(false)
const pending = ref(new Set<RetentionKind>())
const isLoading = (kind: RetentionKind) =>
  readingSettings.value || pending.value.has(kind)
const loading = computed(() => readingSettings.value || pending.value.size > 0)
const busy = ref(false),
  error = ref(""),
  message = ref("")
const editing = ref<RetentionKind>()
const historyRule = computed(
  () => editing.value === "history" || editing.value === "responses"
)
const scopeOptions = computed(() => [
  { value: "history" as const, label: t("retention.fullHistory") },
  { value: "responses" as const, label: t("retention.responsesOnly") },
])
const resultTypes = computed(() => [
  { value: "", label: t("filter.all") },
  ...["json", "text", "image", "video", "file"].map((value) => ({
    value,
    label: t(`history_results.kinds.${value}`),
  })),
])
const exclusionsOpen = ref(false)
const exclusions = ref<string[]>()
const originalExclusions = ref<string[]>([])
const exclusionError = ref(false)
const exclusionsDirty = computed(
  () =>
    !unified &&
    historyRule.value &&
    !!exclusions.value &&
    JSON.stringify(exclusions.value) !==
      JSON.stringify(originalExclusions.value)
)
async function loadExclusions() {
  exclusionError.value = false
  exclusions.value = undefined
  try {
    const policy = await historyResultAPI<HistoryResultPolicy>("policy")
    originalExclusions.value = policy.excludedRequestIds
    exclusions.value = [...policy.excludedRequestIds]
  } catch {
    exclusionError.value = true
  }
}
async function saveExclusions() {
  if (busy.value || !exclusionsDirty.value) return
  busy.value = true
  exclusionError.value = false
  try {
    const policy = await historyResultAPI<HistoryResultPolicy>("policy", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ excludedRequestIds: exclusions.value }),
    })
    originalExclusions.value = policy.excludedRequestIds
    trial.value = undefined
  } catch {
    exclusionError.value = true
  } finally {
    busy.value = false
  }
}
const draft = ref(retentionDefault("history"))
const trial = shallowRef<CleanupJob>()
watch(
  draft,
  () => {
    trial.value = undefined
  },
  { deep: true }
)
function getRule(kind: RetentionKind) {
  const rule = state.value?.rules[kind] ?? retentionDefault(kind)
  if (kind !== "history" || !unified) return rule
  return {
    ...rule,
    content: rule.content ?? historyDefaults(),
    exclusions: rule.exclusions ?? { ids: [], folders: [], except: [] },
  }
}
const validRule = computed(
  () =>
    retentionRule.safeParse(draft.value).success &&
    (!historyRule.value ||
      draft.value.days <= serviceLimits.value.historyRetentionDays)
)
const dirty = computed(
  () =>
    busy.value ||
    exclusionsDirty.value ||
    (!!editing.value &&
      JSON.stringify(draft.value) !== JSON.stringify(getRule(editing.value)))
)
defineExpose({ dirty })
function summary(kind: RetentionKind) {
  const rule = getRule(kind)
  if (!rule.enabled) return t("retention.off")
  return [
    rule.days ? t("retention.days", { n: rule.days }) : "",
    rule.count ? t("retention.records", { n: rule.count }) : "",
    rule.maxMiB ? rule.maxMiB + " → " + rule.targetMiB + " MiB" : "",
  ]
    .filter(Boolean)
    .join(" / ")
}
async function loadStats(kind: RetentionKind) {
  if (!state.value || pending.value.has(kind)) return
  pending.value.add(kind)
  delete stats.value[kind]
  try {
    stats.value[kind] = await categoryStats(kind, state.value)
  } catch {
    selected.value = selected.value.filter((k) => k !== kind)
  } finally {
    pending.value.delete(kind)
  }
}
// 桌面端独立维护按天清理任务，只在界面合并显示，避免后台循环重复执行。
async function readSettings() {
  const current = await retentionSettings()
  if (!workbenchSchedulesAvailable()) {
    const policy = await historyResultAPI<HistoryResultPolicy>("policy")
    if (policy.autoCleanup) {
      const rule = current.rules.responses
      current.rules.responses = {
        ...(rule?.enabled ? rule : retentionDefault("responses")),
        days: policy.retentionDays,
        enabled: true,
      }
    }
  }
  return current
}
async function load() {
  if (loading.value) return
  readingSettings.value = true
  error.value = ""
  stats.value = {}
  try {
    state.value = await readSettings()
    kinds.forEach((kind) => void loadStats(kind))
  } catch {
    state.value = undefined
    selected.value = []
    error.value = t("history_results.error")
  } finally {
    readingSettings.value = false
  }
}
function edit(kind: RetentionKind) {
  if (kind === "history" && !historyRule.value) {
    exclusionsOpen.value = false
    if (!unified) void loadExclusions()
  }
  trial.value = undefined
  message.value = ""
  draft.value = JSON.parse(JSON.stringify(getRule(kind)))
  editing.value = kind
}
function switchRule(kind: RetentionKind) {
  if (kind === editing.value || (kind !== "history" && kind !== "responses"))
    return
  if (
    editing.value &&
    JSON.stringify(draft.value) !== JSON.stringify(getRule(editing.value)) &&
    !window.confirm(t("settings.discard_changes"))
  )
    return
  edit(kind)
}
async function save() {
  if (
    exclusionsDirty.value ||
    !state.value ||
    !editing.value ||
    !validRule.value ||
    busy.value
  )
    return
  busy.value = true
  try {
    if (draft.value.enabled && !trial.value) {
      trial.value = await prepareRetention(
        { kind: editing.value, rule: draft.value },
        state.value,
        false,
        true
      )
      return
    }
    const rule = draft.value
    if (editing.value === "responses" && !workbenchSchedulesAvailable()) {
      state.value = await saveRetention(
        "responses",
        {
          ...rule,
          days: 0,
          enabled: rule.enabled && !!(rule.count || rule.maxMiB),
        },
        state.value.revision
      )
      await historyResultAPI("policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          autoCleanup: rule.enabled && rule.days > 0,
          retentionDays: rule.days || undefined,
        }),
      })
      state.value = await readSettings()
    } else {
      state.value = await saveRetention(
        editing.value,
        rule,
        state.value.revision
      )
    }
    editing.value = undefined
  } catch {
    message.value = t("retention.reload")
  } finally {
    busy.value = false
  }
}
const targets = ref<RetentionKind[]>([]),
  jobs = shallowRef<CleanupJob[]>([])
const mode = ref("days"),
  amount = ref(30),
  search = ref(""),
  group = ref(""),
  requestIds = ref<string[]>([]),
  limited = ref(false),
  manualContent = ref(historyDefaults()),
  from = ref(""),
  before = ref("")
const status = ref(""),
  trigger = ref("")
const stopped = ref(false),
  started = ref(false),
  removed = ref(0),
  processed = ref(0)
const manualHistory = computed(
  () => unified && targets.value.includes("history")
)
const planned = computed(() => jobs.value.reduce((n, j) => n + j.count, 0))
const contentText = computed(() =>
  (["record", "body", "attachments"] as const)
    .filter((k) => manualContent.value[k])
    .map((k) => t(`retention.${k}`))
    .join(" · ")
)
const savedAvailable = computed(() =>
  targets.value.every((k) => getRule(k).enabled)
)
const ruleOptions = computed(() => [
  { value: "days", label: t("history_results.older_than_days") },
  { value: "count", label: t("retention.keep") },
  { value: "range", label: t("retention.range") },
  {
    value: "saved",
    label: t("retention.saved"),
    disabled: !savedAvailable.value,
  },
  { value: "all", label: t("retention.all") },
])
// 状态值原样传回预览接口，空字符串仍表示不过滤。
const statusOptions = computed(() => [
  { value: "", label: t("filter.all") },
  ...(targets.value[0] === "ai"
    ? ["applied", "rejected", "revoked", "expired", "failed", "conflict"].map(
        (value) => ({ value, label: t(`workbench_mcp.statuses.${value}`) })
      )
    : [
        { value: "passed", label: t("workbench_live.completed") },
        { value: "failed", label: t("workbench_live.failed") },
        { value: "stopped", label: t("workbench.report_stopped") },
        { value: "interrupted", label: t("workbench.recovery_unavailable") },
      ]),
])
// 只替换本批的历史范围，不扩大勾选集合，也不沿用另一范围的类型过滤。
function switchManual(kind: RetentionKind) {
  if (kind !== "history" && kind !== "responses") return
  targets.value = targets.value.map((k) =>
    k === "history" || k === "responses" ? kind : k
  )
  trigger.value = ""
  if (mode.value === "saved" && !savedAvailable.value) mode.value = "days"
}
function manual(rows: RetentionKind[]) {
  targets.value = [...rows]
  limited.value = false
  requestIds.value = []
  manualContent.value = { ...(getRule("history").content ?? historyDefaults()) }
  amount.value = getRule(rows[0]).days || 30
  mode.value = "days"
  status.value =
    trigger.value =
    search.value =
    group.value =
    from.value =
    before.value =
    message.value =
      ""
}
function criteria(kind: RetentionKind): RetentionCriteria {
  const range = mode.value === "range"
  return {
    kind,
    rule: {
      ...(mode.value === "saved"
        ? getRule(kind)
        : {
            enabled: false,
            days: mode.value === "days" ? amount.value : 0,
            count: mode.value === "count" ? amount.value : 0,
            maxMiB: 0,
            targetMiB: 0,
          }),
      ...(kind === "history" && unified
        ? { content: manualContent.value, exclusions: undefined }
        : {}),
    },
    // 指定接口只限制本批中的请求历史，绝不影响一起预览的其他类别。
    requestIds:
      kind === "history" && manualHistory.value && limited.value
        ? requestIds.value
        : undefined,
    all: range || mode.value === "all",
    search: manualHistory.value ? undefined : search.value,
    group: group.value || undefined,
    status: status.value || undefined,
    type: trigger.value || undefined,
    from: range ? Date.parse(from.value) : undefined,
    before: range ? Date.parse(before.value) : undefined,
  }
}
const validCriteria = computed(
  () =>
    !(["days", "count"].includes(mode.value) && !(amount.value > 0)) &&
    targets.value.every((k) => retentionCriteria.safeParse(criteria(k)).success)
)
async function preview() {
  if (!state.value || busy.value || !validCriteria.value) return
  busy.value = true
  message.value = ""
  const next: CleanupJob[] = []
  try {
    for (const kind of targets.value)
      next.push(await prepareRetention(criteria(kind), state.value))
    jobs.value = next
  } catch {
    for (const job of next) void job.cancel()
    message.value = t("retention.reload")
  } finally {
    busy.value = false
  }
}
let index = 0
async function execute() {
  if (busy.value) return
  if (
    !started.value &&
    mode.value === "all" &&
    !window.confirm(t("retention.irreversible"))
  )
    return
  busy.value = started.value = true
  stopped.value = false
  message.value = ""
  try {
    while (index < jobs.value.length && !stopped.value) {
      const job = jobs.value[index]
      if (!job.count) {
        index++
        continue
      }
      // 前面的分类可能耗时较长，只为本批仍在排队的预览续期。
      const waiting = jobs.value
        .slice(index + 1)
        .flatMap((job) => (job.previewToken ? [job.previewToken] : []))
      const result = await job.step(waiting)
      removed.value += result.removed
      processed.value += result.processed
      if (!result.remaining) index++
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  } catch {
    message.value = t("retention.reload")
  } finally {
    busy.value = false
    // 其他分类可能还在统计，清理后只刷新本次涉及的分类。
    targets.value.forEach(
      (kind) => void loadStats(kind === "responses" ? "history" : kind)
    )
  }
}
function resetJobs() {
  stopped.value = true
  for (const job of jobs.value) void job.cancel()
  jobs.value = []
  started.value = false
  processed.value = removed.value = index = 0
  message.value = ""
}
function close() {
  resetJobs()
  targets.value = []
}
onMounted(load)
onBeforeUnmount(close)
</script>

<style scoped>
.meter {
  display: flex;
  height: 8px;
  margin: 16px 0 20px;
  background: var(--primary-light-color);
  border-radius: 8px;
  overflow: hidden;
  gap: 1px;
}
.category {
  display: grid;
  grid-template-columns:
    minmax(155px, 1.3fr) 0.65fr 0.8fr minmax(130px, 1.3fr)
    minmax(126px, auto);
  align-items: center;
  gap: 12px;
  min-height: 58px;
  border-bottom: 1px solid var(--divider-light-color);
  font-variant-numeric: tabular-nums;
  padding: 8px;
}
.column-labels {
  font-weight: 500;
  font-size: 13px;
  background: var(--primary-light-color);
  min-height: 40px;
  color: var(--secondary-light-color);
}
.column-labels label {
  font-size: inherit;
}
.category label,
.actions,
.editor label {
  display: flex;
  align-items: center;
  gap: 10px;
}
.category i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
.actions {
  justify-content: flex-end;
  gap: 16px;
}
.actions button {
  color: var(--accent-color);
}
.rule {
  text-align: start;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
input,
progress {
  accent-color: var(--accent-color);
}
.editor {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}
form.editor,
div.editor {
  padding-top: 24px;
}
.editor label:has(input:not([type="checkbox"])) {
  justify-content: space-between;
  flex-wrap: wrap;
}
.editor input:not([type="checkbox"]) {
  background: var(--primary-color);
  color: inherit;
  border: 1px solid var(--divider-color);
  height: 38px;
  border-radius: 6px;
  padding: 0 10px;
  min-width: 0;
  max-width: 100%;
}
.editor input[type="number"] {
  width: 128px;
}
.cleanup {
  container-type: inline-size;
}
.category span {
  overflow-wrap: anywhere;
}
@container (max-width:780px) {
  .category {
    grid-template-columns: minmax(120px, 1fr) auto auto;
    gap: 8px;
    font-size: 12px;
    padding: 12px 0;
  }
  .rule {
    grid-column: 1/2;
  }
  .actions {
    grid-column: 2/4;
    flex-wrap: wrap;
    gap: 8px;
  }
  .column-labels span:last-child {
    display: none;
  }
}
</style>
