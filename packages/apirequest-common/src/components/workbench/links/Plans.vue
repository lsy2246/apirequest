<template>
  <FormFrame
    :title="t('links.plans') + ' · ' + entry.name"
    @close="!busy && emit('close')"
  >
    <template #body>
      <p v-if="error" role="alert" class="text-red-500">{{ error }}</p>
      <p v-if="busy">{{ t("state.loading") }}</p>
      <p v-else-if="!plans.length">{{ t("workbench_mcp.no_plans") }}</p>
      <p v-else class="mb-3 text-secondary">{{ t("links.planHint") }}</p>
      <div
        v-for="plan in plans"
        :key="plan.id"
        class="flex items-center gap-3 border-b border-dividerLight py-3"
      >
        <label class="flex flex-1 items-center gap-2">
          <input
            v-model="selected"
            :value="plan.id"
            type="checkbox"
            :disabled="
              busy ||
              !plan.config?.selectedCaseIDs ||
              !plan.config?.selectedRequestIDs
            "
          />
          {{ plan.name }}
          <span class="text-xs text-secondary">{{
            plan.config?.selectedCaseIDs ? "" : t("links.allCases")
          }}</span>
        </label>
      </div>
    </template>
    <template #footer>
      <HoppButtonPrimary
        :disabled="busy || !changes.length"
        :label="t('links.reviewPlan') + ' · ' + changes.length"
        @click="save"
      />
    </template>
  </FormFrame>
</template>
<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from "vue"
import type { RequestCase } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import {
  listWorkbenchConfigs,
  workbenchMcpAPI,
  workbenchSchedulesAvailable,
  type SavedWorkbenchPlan,
} from "~/helpers/workbench-mcp"
import FormFrame from "../FormFrame.vue"

import { planWithCase } from "./relations"

const props = defineProps<{ entry: RequestCase; requestID: string }>()
const emit = defineEmits<{ close: [] }>()
const t = useI18n(),
  busy = ref(false),
  error = ref("")
const plans = shallowRef<SavedWorkbenchPlan[]>([])
const selected = ref<string[]>([])

const included = (p: SavedWorkbenchPlan) =>
  !!p.config?.selectedCaseIDs?.includes(props.entry.id)
const changes = computed(() =>
  plans.value
    .filter((p) => included(p) !== selected.value.includes(p.id))
    .map((p) => p.id)
)
onMounted(async () => {
  busy.value = true
  try {
    plans.value = await listWorkbenchConfigs("automation")
    selected.value = plans.value.filter(included).map((p) => p.id)
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
})
async function save() {
  if (busy.value || !changes.value.length) return
  busy.value = true
  error.value = ""
  try {
    const updates = changes.value.map((id) => ({
      id,
      include: selected.value.includes(id),
    }))
    if (workbenchSchedulesAvailable()) {
      await workbenchMcpAPI("automation/plan-cases", {
        requestID: props.requestID,
        caseID: props.entry.id,
        changes: updates,
      })
    } else {
      for (const { id, include } of updates) {
        const path = "configs/automation/" + encodeURIComponent(id)
        const plan = await workbenchMcpAPI<SavedWorkbenchPlan>(path)
        const { config, collectionID, requestID, environmentID } = planWithCase(
          plan,
          props.requestID,
          props.entry.id,
          include
        )
        if (!config.selectedCaseIDs.length)
          throw new Error("计划中至少保留一条用例")
        await workbenchMcpAPI(path, {
          config,
          collectionID,
          requestID: requestID ?? null,
          environmentID,
        })
      }
    }
    emit("close")
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
</script>
