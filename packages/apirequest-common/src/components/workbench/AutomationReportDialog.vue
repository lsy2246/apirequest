<template>
  <HoppSmartModal
    placement="center"
    full-width-body
    styles="report-dialog-shell sm:!max-w-[74rem] sm:!w-[94vw]"
    :aria-label="report?.name || t('workbench.report_details')"
    aria-modal="true"
    @close="emit('close')"
  >
    <template #body>
      <div class="report-dialog" data-testid="automation-report-dialog">
        <header
          class="flex min-w-0 items-center gap-3 border-b border-divider px-5 py-3"
        >
          <IconFileText class="shrink-0 text-secondaryLight" />
          <h2 class="truncate text-base font-semibold text-secondaryDark">
            {{ report?.name || t("workbench.report_details") }}
          </h2>
          <time
            v-if="report"
            class="text-xs text-secondaryLight"
            :datetime="report.createdAt"
            >{{ new Date(report.createdAt).toLocaleString() }}</time
          >
          <span class="flex-1" />
          <AutomationRunControls v-if="report" :report="report" />
          <button
            type="button"
            class="close-button"
            :aria-label="t('action.close')"
            @click="emit('close')"
          >
            <IconX />
          </button>
        </header>
        <div
          v-if="error"
          role="alert"
          class="flex items-center gap-3 px-5 py-2 text-red-500"
        >
          {{ t("workbench.refresh_failed") }} · {{ error }}
          <button class="text-accent" @click="emit('retry')">
            {{ t("action.retry") }}
          </button>
        </div>
        <template v-if="report">
          <details
            v-if="report.events?.length || report.errorDetails?.length"
            class="max-h-36 overflow-auto border-b border-dividerLight px-5 py-2 text-xs"
            :open="!groups.length"
          >
            <summary class="cursor-pointer">
              {{
                t(
                  report.errorDetails?.length
                    ? "workbench.error_details"
                    : "workbench.recovery_events"
                )
              }}
            </summary>
            <pre
              v-if="report.errorDetails?.length"
              class="mt-2 whitespace-pre-wrap break-all"
              >{{ JSON.stringify(report.errorDetails, null, 2) }}</pre>
            <p v-for="(event, i) in report.events" :key="i">
              {{ new Date(event.at).toLocaleString() }} ·
              {{ t(`workbench.recovery_event_${event.action}`) }}
            </p>
          </details>
        </template>
        <div v-if="groups.length" class="report-columns">
          <aside class="report-navigation">
            <div class="space-y-3 border-b border-dividerLight px-3 py-3">
              <label class="search-box">
                <IconSearch class="shrink-0 text-secondaryLight" />
                <input
                  ref="searchInput"
                  v-model="search"
                  type="search"
                  class="min-w-0 flex-1 bg-transparent"
                  :placeholder="t('report_inspector.search')"
                  :aria-label="t('report_inspector.search')"
                />
              </label>
              <div class="flex items-center justify-between gap-1">
                <div
                  class="inline-flex gap-0.5 rounded bg-primaryDark p-0.5"
                  :aria-label="t('action.filter')"
                  role="group"
                >
                  <button
                    v-for="option in filters"
                    :key="option.value"
                    :aria-pressed="filter === option.value"
                    class="filter-button"
                    :class="{ selected: filter === option.value }"
                    @click="filter = option.value"
                  >
                    {{ t(option.label) }}
                  </button>
                </div>
                <span class="text-xs tabular-nums text-secondaryLight">{{
                  t("report_inspector.request_count", { count: visible.length })
                }}</span>
              </div>
            </div>
            <div class="tree-scroll min-h-0 flex-1 overflow-auto px-1 py-2">
              <p v-if="!visible.length" class="px-3 py-5 text-secondaryLight">
                {{ t("automation_cases.no_matches") }}
              </p>
              <div
                v-for="row in treeRows"
                :key="row.key"
                :style="{ paddingInlineStart: `${row.depth * 13}px` }"
              >
                <button
                  v-if="row.kind === 'folder'"
                  type="button"
                  class="folder-row"
                  :aria-expanded="isExpanded(row.key)"
                  @click="toggle(row.key)"
                >
                  <IconChevronRight
                    class="shrink-0"
                    :class="{ 'rotate-90': isExpanded(row.key) }"
                  />
                  <IconFolder class="shrink-0 text-secondaryLight" />
                  <span class="break-words">{{ row.name }}</span>
                </button>
                <template v-else>
                  <div class="flex items-center">
                    <button
                      v-if="row.request.cases.length"
                      type="button"
                      class="tree-toggle"
                      :aria-expanded="isExpanded(row.key)"
                      :aria-label="
                        t('report_inspector.toggle_cases', {
                          name: row.request.name,
                        })
                      "
                      @click="toggle(row.key)"
                    >
                      <IconChevronRight
                        :class="{ 'rotate-90': isExpanded(row.key) }"
                      />
                    </button>
                    <span v-else class="w-6 shrink-0" />
                    <button
                      type="button"
                      class="request-row min-w-0 flex-1"
                      :class="{
                        chosen:
                          currentRequest?.key === row.key &&
                          !selection?.entry.name,
                      }"
                      :aria-pressed="
                        currentRequest?.key === row.key &&
                        !selection?.entry.name
                      "
                      :title="
                        [...row.request.folderPath, row.request.name].join(
                          ' / '
                        )
                      "
                      @click="selectRequest(row.request)"
                    >
                      <span
                        class="shrink-0 font-mono text-tiny font-semibold"
                        :style="{
                          color: getMethodLabelColor(row.request.method || ''),
                        }"
                        >{{ row.request.method }}</span
                      >
                      <span class="min-w-0 flex-1 break-words">{{
                        row.request.name
                      }}</span>
                      <component
                        v-if="row.request.direct"
                        :is="
                          row.request.direct.attempts.some((a) => a.failed)
                            ? IconX
                            : IconCheck
                        "
                        :class="
                          row.request.direct.attempts.some((a) => a.failed)
                            ? 'failure'
                            : 'success'
                        "
                        class="shrink-0"
                        :aria-label="
                          t(
                            row.request.direct.attempts.some((a) => a.failed)
                              ? 'workbench.report_failure'
                              : 'workbench.report_passed'
                          )
                        "
                      />
                    </button>
                  </div>
                  <div
                    v-if="isExpanded(row.key)"
                    class="ml-4 border-l border-divider pl-2"
                  >
                    <button
                      v-for="entry in row.request.cases"
                      :key="entry.key"
                      type="button"
                      class="case-row"
                      :class="{ chosen: entry.key === selection?.entry.key }"
                      :aria-pressed="entry.key === selection?.entry.key"
                      @click="select(row.request, entry)"
                    >
                      <component
                        :is="
                          entry.attempts.some((a) => a.failed)
                            ? IconX
                            : IconCheck
                        "
                        class="mt-0.5 shrink-0"
                        :class="
                          entry.attempts.some((a) => a.failed)
                            ? 'failure'
                            : 'success'
                        "
                        :aria-label="
                          t(
                            entry.attempts.some((a) => a.failed)
                              ? 'workbench.report_failure'
                              : 'workbench.report_passed'
                          )
                        "
                      />
                      <span class="break-words">{{ entry.name }}</span>
                    </button>
                  </div>
                </template>
              </div>
            </div>
          </aside>
          <div v-if="currentRequest" class="detail-pane">
            <p
              v-if="currentRequest.folderPath.length"
              class="border-b border-dividerLight px-5 py-2 text-xs text-secondaryLight"
            >
              {{ currentRequest.folderPath.join(" / ") }}
            </p>
            <template v-if="selection">
              <div
                v-if="selection.entry.attempts.length > 1"
                class="border-b border-dividerLight px-5 py-2"
              >
                <select
                  class="rounded border border-divider bg-primary px-2 py-1"
                  :aria-label="t('collection_runner.jump_to_iteration')"
                  :value="selection.attempt.index"
                  @change="pickIteration"
                >
                  <option
                    v-for="a in selection.entry.attempts"
                    :key="a.index"
                    :value="a.index"
                  >
                    {{
                      t("collection_runner.iteration", {
                        count: a.step.iteration ?? 1,
                      })
                    }}
                    ·
                    {{
                      t(
                        a.failed
                          ? "workbench.report_failure"
                          : "workbench.report_passed"
                      )
                    }}
                  </option>
                </select>
              </div>
              <AutomationReportStep
                @navigate="emit('close')"
                :key="selection.attempt.index"
                v-model:tab="tab"
                :step="selection.attempt.step"
                :failed="selection.attempt.failed"
                :request-name="selection.group.name"
                :case-name="selection.entry.name"
                class="min-h-0 flex-1"
              />
            </template>
            <section v-else class="min-h-0 overflow-auto px-5 py-4">
              <h3 class="text-lg font-semibold text-secondaryDark">
                {{ currentRequest.name }}
              </h3>
              <p class="mt-2 text-secondary">
                {{
                  t(
                    hasDirectRecord
                      ? "report_inspector.direct_filtered"
                      : "report_inspector.no_direct"
                  )
                }}
              </p>
            </section>
          </div>
          <p v-else class="m-auto px-5 text-center text-sm text-secondaryLight">
            {{ t("report_inspector.choose") }}
          </p>
        </div>
        <WorkbenchState
          v-else-if="loading"
          kind="loading"
          :title="t('state.loading')"
        />
        <WorkbenchState
          v-else-if="report"
          :kind="waiting ? 'loading' : 'empty'"
          :title="emptyLabel"
        />
        <WorkbenchState
          v-else-if="!error"
          :title="t('workbench.report_unavailable')"
          :description="t('workbench.report_unavailable_description')"
        />
      </div>
    </template>
  </HoppSmartModal>
</template>
<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue"
import type { WorkbenchReport } from "~/composables/workbenchReports"
import { useI18n } from "~/composables/i18n"
import { getMethodLabelColor } from "~/helpers/rest/labelColoring"
import {
  reportTree,
  reportFolders,
  visibleFolderRows,
  filterReportTree,
  type ReportFilter,
  type ReportRequest,
  type ReportCase,
} from "~/helpers/test-runner/report-tree"
import AutomationReportStep from "./AutomationReportStep.vue"
import AutomationRunControls from "./AutomationRunControls.vue"
import WorkbenchState from "./State.vue"
import IconFolder from "~icons/lucide/folder"
import IconFileText from "~icons/lucide/file-text"
import IconChevronRight from "~icons/lucide/chevron-right"
import IconSearch from "~icons/lucide/search"
import IconCheck from "~icons/lucide/check"
import IconX from "~icons/lucide/x"

const props = defineProps<{
  report?: WorkbenchReport
  loading: boolean
  error: string
}>()
const emit = defineEmits<{ (event: "close" | "retry"): void }>()
const t = useI18n()
const search = ref("")
const filter = ref<ReportFilter>("all")
const filters = [
  { value: "all", label: "filter.all" },
  { value: "failed", label: "workbench.report_failure" },
  { value: "passed", label: "workbench.report_passed" },
] as const
const groups = computed(() =>
  reportTree(props.report?.steps ?? [], props.report?.name)
)
const visible = computed(() =>
  filterReportTree(groups.value, search.value, filter.value)
)
const filtering = computed(
  () => !!search.value.trim() || filter.value !== "all"
)
const waiting = computed(() =>
  ["queued", "preparing", "running", "pausing"].includes(
    props.report?.automation?.status ?? ""
  )
)
const emptyLabel = computed(() => {
  if (waiting.value)
    return t(
      props.report?.automation?.status === "pausing"
        ? "workbench_live.pausing"
        : `workbench.manual_run_${props.report?.automation?.status}`
    )
  return t(
    props.report?.summary.completed
      ? "workbench.report_no_steps"
      : "workbench.report_empty"
  )
})
const tab = ref<"result" | "request">("result")
const opened = ref(new Set<string>())
const collapsedMatches = ref(new Set<string>())
const isExpanded = (key: string) =>
  filtering.value ? !collapsedMatches.value.has(key) : opened.value.has(key)
function toggle(key: string) {
  const set = filtering.value ? collapsedMatches.value : opened.value
  if (set.has(key)) set.delete(key)
  else set.add(key)
}
watch([search, filter], () => collapsedMatches.value.clear())
const folders = computed(() => reportFolders(visible.value))
const treeRows = computed(() => visibleFolderRows(folders.value, isExpanded))
const picked = ref<number>()
const inspectedKey = ref<string>()
const caseKey = ref<string>()
const currentRequest = computed(() =>
  visible.value.find(
    (request) =>
      request.key === inspectedKey.value &&
      (!caseKey.value ||
        request.cases.some((entry) => entry.key === caseKey.value))
  )
)
const selection = computed(() => {
  const group = currentRequest.value
  if (!group) return
  const entry = caseKey.value
    ? group.cases.find((row) => row.key === caseKey.value)
    : group.direct
  if (!entry) return
  const attempt =
    entry.attempts.find((a) => a.index === picked.value) ??
    entry.attempts.find((a) => a.failed) ??
    entry.attempts[0]
  if (attempt) return { group, entry, attempt }
})
const hasDirectRecord = computed(
  () => !!groups.value.find((g) => g.key === currentRequest.value?.key)?.direct
)
function selectRequest(request: ReportRequest) {
  caseKey.value = undefined
  inspectedKey.value = request.key
  picked.value = undefined
  if (!filtering.value) opened.value.add(request.key)
  collapsedMatches.value.delete(request.key)
}
function select(group: ReportRequest, entry: ReportCase) {
  selectRequest(group)
  caseKey.value = entry.key
}
function pickIteration(event: Event) {
  picked.value = Number((event.target as HTMLSelectElement).value)
}
const searchInput = ref<HTMLInputElement>()
const previousFocus = document.activeElement
onMounted(() => searchInput.value?.focus())
onBeforeUnmount(() => {
  if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
    previousFocus.focus()
})
</script>
<style scoped>
:global([role="dialog"]:has(.report-dialog-shell) > div) {
  display: flex !important;
  align-items: center !important;
}
:global([role="dialog"]:has(.report-dialog-shell) > div > span[aria-hidden]) {
  display: none;
}
:global(.report-dialog-shell > .overflow-y-auto) {
  max-height: 90dvh;
}
.report-dialog {
  display: flex;
  flex-direction: column;
  height: min(76dvh, 760px);
  min-height: 0;
}
.report-columns {
  display: grid;
  grid-template-columns: minmax(235px, 31%) minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}
.report-navigation {
  @apply flex min-h-0 min-w-0 flex-col border-r border-dividerLight bg-primaryLight;
}
.detail-pane {
  @apply flex min-h-0 min-w-0 flex-col;
}
.search-box {
  @apply flex items-center gap-2 rounded-md border border-divider bg-primary px-2.5 py-2;
}
.search-box:focus-within {
  @apply border-accent;
}
.search-box input:focus {
  outline: none;
}
.filter-button {
  @apply rounded px-2.5 py-1 text-xs text-secondary;
}
.filter-button.selected {
  @apply bg-primary font-semibold text-secondaryDark shadow-sm;
}
.close-button {
  @apply rounded p-2 text-secondary hover:bg-primaryLight;
}
.folder-row,
.request-row,
.case-row {
  @apply flex w-full items-start gap-2 rounded px-2 py-2 text-left text-xs leading-relaxed hover:bg-primaryDark;
}
.tree-toggle {
  @apply flex h-7 w-6 shrink-0 items-center justify-center rounded text-secondaryLight hover:bg-primaryDark;
}
.folder-row {
  @apply items-center font-semibold text-secondaryDark;
}
.request-row {
  @apply font-semibold text-secondaryDark;
}
.request-row svg {
  @apply mt-0.5;
}
.case-row {
  @apply text-secondary;
}
.chosen {
  @apply font-medium text-secondaryDark;
  background: color-mix(in srgb, var(--accent-color) 10%, var(--primary-color));
}
.failure {
  color: var(--status-critical-error-color);
}
.success {
  color: var(--status-success-color, #25804f);
}
@media (max-width: 640px) {
  .report-dialog {
    height: 91dvh;
  }
  .report-columns {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(130px, 36%) minmax(0, 1fr);
  }
  .report-navigation {
    @apply border-b border-r-0;
  }
}
</style>
