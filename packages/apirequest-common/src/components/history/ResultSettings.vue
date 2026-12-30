<template>
  <div class="shrink-0">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <HoppButtonSecondary
        :label="title ?? t('history_results.cleanup')"
        :disabled="!policy"
        outline
        @click="showCleanup = true"
      />
    </div>
    <p v-if="error" role="alert" class="mt-2 text-red-500">
      {{ t("history_results.error") }}
      <button class="underline" @click="loadPolicy">
        {{ t("action.retry") }}
      </button>
    </p>

    <HoppSmartModal
      v-if="showCleanup && policy"
      dialog
      :title="t('history_results.cleanup')"
      styles="sm:max-w-xl"
      @close="showCleanup = false"
    >
      <template #body>
        <fieldset :disabled="busy" class="flex min-w-0 flex-col gap-5">
          <section class="flex flex-col gap-3">
            <h3 class="font-semibold text-secondaryDark">
              {{ t("history_results.automatic") }}
            </h3>
            <div class="flex flex-wrap items-center gap-4">
              <WorkbenchToggle v-model="autoCleanup" :disabled="busy">
                {{ t("history_results.enable_auto") }}
              </WorkbenchToggle>
              <label class="flex items-center gap-2">
                {{ t("history_results.retention_days") }}
                <input
                  v-model.number="retentionDays"
                  type="number"
                  min="1"
                  :max="serviceLimits.historyRetentionDays"
                  list="history-retention-days"
                  class="w-20 rounded border border-divider bg-primary px-3 h-9"
                />
              </label>
              <datalist id="history-retention-days">
                <option value="7" />
                <option value="30" />
                <option value="90" />
              </datalist>
            </div>
            <HistoryExclusions v-model="excluded" />
            <div>
              <HoppButtonPrimary
                :label="t('action.save')"
                :disabled="busy || !validDays(retentionDays)"
                :loading="operation === 'save'"
                @click="saveCleanupPolicy"
              />
            </div>
          </section>
          <section class="flex flex-col gap-3 border-t border-divider pt-4">
            <h3 class="font-semibold text-secondaryDark">
              {{ t("history_results.manual") }}
            </h3>
            <div class="flex flex-wrap items-center gap-3">
              <label class="flex items-center gap-2">
                {{ t("history_results.older_than_days") }}
                <input
                  v-model.number="days"
                  type="number"
                  min="1"
                  :max="serviceLimits.historyRetentionDays"
                  class="w-20 rounded border border-divider bg-primary px-3 h-9"
                />
              </label>
              <select
                v-model="kind"
                :aria-label="t('history_results.result_type')"
                class="rounded border border-divider bg-primary px-3 h-9"
              >
                <option value="">{{ t("filter.all") }}</option>
                <option v-for="type in kinds" :key="type" :value="type">
                  {{ t(`history_results.kinds.${type}`) }}
                </option>
              </select>
              <HoppButtonSecondary
                :label="t('history_results.preview_cleanup')"
                :disabled="busy || policyDirty || !validDays(days)"
                outline
                :loading="operation === 'preview'"
                @click="previewCleanup"
              />
            </div>
            <p v-if="policyDirty" class="text-secondaryLight">
              {{ t("history_results.save_policy_first") }}
            </p>
            <p v-if="preview" role="status">
              {{
                t("history_results.preview_report", {
                  count: preview.count,
                  size: formatBytes(preview.bytes),
                })
              }}
            </p>
            <div v-if="preview?.count">
              <HoppButtonPrimary
                :label="t('history_results.confirm_cleanup')"
                :disabled="busy || policyDirty"
                :loading="operation === 'cleanup'"
                @click="executeCleanup"
              />
            </div>
            <p v-if="completed" role="status">
              {{
                t("history_results.cleaned_report", {
                  count: completed.count,
                  size: formatBytes(completed.bytes),
                })
              }}
            </p>
            <p v-if="error" role="alert" class="text-red-500">
              {{ t("history_results.error") }}
            </p>
          </section>
        </fieldset>
      </template>
    </HoppSmartModal>
  </div>
</template>

<script setup lang="ts">
import { serviceLimits } from "~/helpers/service-limits"
import WorkbenchToggle from "~/components/workbench/Toggle.vue"
import { computed, onMounted, ref, watch } from "vue"
import HistoryExclusions from "./Exclusions.vue"
import { useI18n } from "~/composables/i18n"

import {
  formatBytes,
  historyResultAPI,
  type HistoryCleanupReport,
  type HistoryResultKind,
  type HistoryResultPolicy,
} from "~/helpers/workbench-history-results"

defineProps<{ title?: string }>()
const emit = defineEmits<{ (e: "changed"): void }>()
const t = useI18n()

const policy = ref<HistoryResultPolicy>()
const busy = ref(false)
const operation = ref("")
const error = ref(false)
const showCleanup = ref(false)
const autoCleanup = ref(false)
const retentionDays = ref(30)
const excluded = ref<string[]>([])
const days = ref(30)
const kind = ref<HistoryResultKind | "">("")
const kinds: HistoryResultKind[] = ["json", "text", "image", "video", "file"]
const preview = ref<HistoryCleanupReport>()
const completed = ref<HistoryCleanupReport>()
const policyDirty = computed(() => {
  const saved = policy.value
  return (
    !!saved &&
    (autoCleanup.value !== saved.autoCleanup ||
      retentionDays.value !== saved.retentionDays ||
      JSON.stringify(excluded.value) !==
        JSON.stringify(saved.excludedRequestIds))
  )
})

const validDays = (value: number) =>
  Number.isInteger(value) &&
  value >= 1 &&
  value <= serviceLimits.value.historyRetentionDays

function syncPolicy(value: HistoryResultPolicy) {
  policy.value = value
  autoCleanup.value = value.autoCleanup
  retentionDays.value = value.retentionDays
  excluded.value = [...value.excludedRequestIds]
}

async function execute(action: () => Promise<void>, name = "load") {
  if (busy.value) return
  busy.value = true
  operation.value = name
  error.value = false
  try {
    await action()
  } catch {
    error.value = true
  } finally {
    busy.value = false
    operation.value = ""
  }
}

const json = (method: string, body: unknown) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

function loadPolicy() {
  return execute(async () => {
    const value = await historyResultAPI<HistoryResultPolicy>("policy")
    syncPolicy(value)
    days.value = value.retentionDays
  })
}

function saveCleanupPolicy() {
  void execute(async () => {
    syncPolicy(
      await historyResultAPI<HistoryResultPolicy>(
        "policy",
        json("PUT", {
          autoCleanup: autoCleanup.value,
          retentionDays: retentionDays.value,
          excludedRequestIds: excluded.value,
        })
      )
    )
    preview.value = undefined
  }, "save")
}

const criteria = () => ({ days: days.value, kind: kind.value || undefined })

function previewCleanup() {
  void execute(async () => {
    completed.value = undefined
    const selected = criteria()
    const report = await historyResultAPI<HistoryCleanupReport>(
      "cleanup/preview",
      json("POST", selected)
    )
    if (
      selected.days === days.value &&
      selected.kind === (kind.value || undefined) &&
      !policyDirty.value
    ) {
      preview.value = report
    }
  }, "preview")
}

function executeCleanup() {
  const expected = preview.value
  if (!expected?.count || policyDirty.value) return
  void execute(async () => {
    completed.value = await historyResultAPI<HistoryCleanupReport>(
      "cleanup",
      json("POST", { ...criteria(), expected })
    )
    preview.value = undefined
    emit("changed")
    policy.value = await historyResultAPI<HistoryResultPolicy>("policy")
  }, "cleanup")
}

watch([days, kind, policyDirty], () => {
  preview.value = undefined
})
watch(showCleanup, (visible) => {
  if (visible) void loadPolicy()
})
onMounted(loadPolicy)
</script>
