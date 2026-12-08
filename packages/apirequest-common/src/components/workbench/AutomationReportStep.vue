<template>
  <article class="step-detail min-w-0" data-testid="report-step-detail">
    <header class="px-5 pb-2 pt-4">
      <p v-if="caseName" class="mb-1 break-words text-xs text-secondary">
        {{ requestName }}
      </p>
      <div class="flex items-start justify-between gap-3">
        <h3 class="break-words text-lg font-semibold text-secondaryDark">
          {{ caseName || requestName }}
        </h3>
        <span class="outcome" :class="failed ? 'failure' : 'success'">
          <component :is="failed ? IconX : IconCheck" />
          {{
            t(failed ? "workbench.report_failure" : "workbench.report_passed")
          }}
        </span>
      </div>
      <div class="mt-2 flex items-baseline gap-2 text-xs">
        <strong
          v-if="step.method"
          class="font-mono"
          :style="{ color: getMethodLabelColor(step.method) }"
          >{{ step.method }}</strong
        >
        <code class="break-all text-secondary">{{
          snapshot?.address ?? step.endpoint
        }}</code>
      </div>
    </header>
    <div class="flex items-center gap-5 border-b border-dividerLight px-5">
      <button
        v-for="item in primaryTabs"
        :key="item"
        type="button"
        class="detail-tab"
        :class="{ current: tab === item }"
        :aria-pressed="tab === item"
        @click="emit('update:tab', item)"
      >
        {{
          t(
            item === "result"
              ? "report_inspector.result"
              : "report_inspector.params"
          )
        }}
      </button>
    </div>
    <div :key="tab" class="min-h-0 space-y-4 overflow-auto px-5 py-4">
      <template v-if="tab === 'request'">
        <p v-if="!snapshot" class="text-secondaryLight">
          {{ t("report_inspector.unrecorded") }}
        </p>
        <template v-else>
          <section v-for="group in requestGroups" :key="group.title">
            <h4>{{ t(group.title) }}</h4>
            <dl>
              <div v-for="(field, i) in group.fields" :key="i" class="field">
                <dt>{{ field.key }}</dt>
                <dd>{{ field.value }}</dd>
              </div>
            </dl>
          </section>
          <section v-if="snapshot.body && snapshot.body.kind !== 'form'">
            <h4>{{ t("report_inspector.body") }}</h4>
            <p v-if="snapshot.body.kind === 'binary'">
              {{ t("report_inspector.binary") }}
            </p>
            <template v-else>
              <pre>{{
                snapshot.body.text || t("workbench.report_empty_body")
              }}</pre>
              <p v-if="snapshot.body.truncated" class="hint">
                {{ t("report_inspector.truncated") }}
              </p>
            </template>
          </section>
          <p v-if="!requestGroups.length && !snapshot.body" class="hint">
            {{ t("report_inspector.empty_params") }}
          </p>
        </template>
      </template>
      <template v-else>
        <div
          v-if="status || step.elapsedMs !== undefined"
          class="flex gap-4 text-xs text-secondary"
        >
          <strong v-if="status" class="font-mono text-secondaryDark"
            >HTTP {{ status }} {{ step.response?.statusText }}</strong
          >
          <span v-if="step.elapsedMs !== undefined"
            >{{ step.elapsedMs }} ms</span
          >
        </div>
        <div v-for="(issue, i) in issues" :key="i" class="issue">
          <IconCircleAlert class="mt-0.5 shrink-0" />
          <div class="min-w-0">
            <p class="whitespace-pre-wrap break-words">{{ issue.message }}</p>
            <code v-if="issue.code" class="text-xs text-secondary">{{
              issue.code
            }}</code>
          </div>
        </div>
        <section v-if="assertions.length" class="space-y-2">
          <h4>{{ t("workbench.report_assertions") }}</h4>
          <div v-for="(test, i) in assertions" :key="i">
            <p
              v-if="test.descriptor"
              class="break-words text-xs text-secondary"
            >
              {{ test.descriptor }}
            </p>
            <p
              v-for="(result, j) in test.expectResults"
              :key="j"
              class="flex items-start gap-2 py-1"
            >
              <component
                :is="result.status === 'pass' ? IconCheck : IconX"
                :class="result.status === 'pass' ? 'success' : 'failure'"
                class="mt-0.5 shrink-0"
                :aria-label="
                  t(
                    result.status === 'pass'
                      ? 'workbench.report_passed'
                      : 'workbench.report_failure'
                  )
                "
              />
              <code class="whitespace-pre-wrap break-all text-xs">{{
                result.message
              }}</code>
            </p>
          </div>
        </section>
        <section v-if="step.response?.headers?.length">
          <h4>{{ t("workbench.report_response_headers") }}</h4>
          <dl>
            <div
              v-for="(field, i) in step.response.headers"
              :key="i"
              class="field"
            >
              <dt>{{ field.key }}</dt>
              <dd>{{ field.value }}</dd>
            </div>
          </dl>
        </section>
        <section v-if="step.response">
          <h4>{{ t("workbench.report_response_body") }}</h4>
          <pre>{{ body || t("workbench.report_empty_body") }}</pre>
          <p v-if="step.response.bodyTruncated" class="hint">
            {{ t("workbench.report_body_truncated") }}
          </p>
        </section>
        <p
          v-if="
            !step.response &&
            (step.responseOmitted || (!issues.length && !assertions.length))
          "
          class="hint"
        >
          {{
            t(
              step.responseOmitted
                ? "workbench.report_response_omitted"
                : status
                  ? "report_inspector.no_response"
                  : "report_inspector.missing_response"
            )
          }}
        </p>
      </template>
    </div>
  </article>
</template>
<script setup lang="ts">
import { computed } from "vue"
import { useI18n } from "~/composables/i18n"
import type { WorkbenchReportStep } from "~/composables/workbenchReports"
import { getMethodLabelColor } from "~/helpers/rest/labelColoring"
import { collectAssertions } from "~/helpers/test-runner/report"
import IconCheck from "~icons/lucide/check"
import IconX from "~icons/lucide/x"
import IconCircleAlert from "~icons/lucide/circle-alert"

const primaryTabs = ["result", "request"] as const
type DetailTab = (typeof primaryTabs)[number]
const props = defineProps<{
  step: WorkbenchReportStep
  failed: boolean
  requestName: string
  caseName: string
  tab: DetailTab
}>()
const emit = defineEmits<{ (e: "update:tab", value: DetailTab): void }>()
const t = useI18n()
const snapshot = computed(() => props.step.requestSnapshot)
const requestGroups = computed(() =>
  [
    { title: "report_inspector.query", fields: snapshot.value?.query ?? [] },
    {
      title: "report_inspector.headers",
      fields: snapshot.value?.headers ?? [],
    },
    {
      title: "report_inspector.body",
      fields:
        snapshot.value?.body?.kind === "form" ? snapshot.value.body.fields : [],
    },
  ].filter((g) => g.fields.length)
)
const status = computed(
  () => props.step.response?.statusCode || props.step.statusCode
)
const assertions = computed(
  () =>
    props.step.assertions ??
    (props.step.testResults ? collectAssertions(props.step.testResults) : [])
)
const issues = computed(() => {
  const recorded = props.step.errorDetails ?? []
  const errors = [
    ...recorded,
    ...(props.step.errors ?? [])
      .filter((code) => !recorded.some((d) => d.code === code))
      .map((code) => ({ code, data: undefined })),
  ]
  return errors
    .filter((e) => !(e.code === "TESTS_FAILING" && assertions.value.length))
    .map(({ code, data }) => {
      const info =
        data && typeof data === "object"
          ? (data as Record<string, unknown>)
          : {}
      const reason = typeof info.code === "string" ? info.code : code
      const message =
        reason === "ERR_INVALID_URL" || data === "case_invalid_url"
          ? t("report_inspector.invalid_url")
          : typeof info.message === "string"
            ? info.message
            : typeof data === "string"
              ? data
              : data && Object.keys(info).length
                ? JSON.stringify(data, null, 2)
                : reason
      return { message, code: message === reason ? "" : reason }
    })
})
const body = computed(() => {
  const response = props.step.response
  if (!response) return ""
  let text = response.body
  if (response.bodyEncoding === "base64")
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
      )
    } catch {
      return text
    }
  return text
})
</script>
<style scoped>
.step-detail {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  min-height: 0;
}
h4 {
  @apply mb-1.5 break-words text-xs font-semibold text-secondaryDark;
}
pre {
  @apply overflow-auto whitespace-pre-wrap break-all rounded-md bg-primaryLight px-3 py-3 font-mono text-xs leading-relaxed text-secondaryDark;
}
.outcome {
  @apply inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-semibold;
  background: color-mix(in srgb, currentColor 8%, transparent);
}
.failure,
.issue {
  color: var(--status-critical-error-color);
}
.success {
  color: var(--status-success-color, #25804f);
}
.issue {
  @apply flex items-start gap-2 rounded-md border px-3 py-2;
  border-color: color-mix(in srgb, currentColor 20%, transparent);
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.detail-tab {
  @apply border-b-2 border-transparent py-2.5 text-sm font-medium text-secondary;
}
.detail-tab.current {
  @apply border-accent text-accent;
}
.field {
  @apply grid grid-cols-[minmax(5rem,1fr)_2fr] gap-3 border-b border-dividerLight py-2 text-xs;
}
dt {
  @apply break-all text-secondary;
}
dd {
  @apply whitespace-pre-wrap break-all font-mono text-secondaryDark;
}
.hint {
  @apply text-xs text-secondaryLight;
}
</style>
