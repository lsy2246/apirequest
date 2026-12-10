<template>
  <div class="flex h-full min-h-0 flex-col bg-primary">
    <WorkbenchPage v-if="!initialData">
      <header class="workbench-page-header">
        <h1>{{ t("workbench_capture.title") }}</h1>
      </header>
      <section class="workbench-panel">
        <WorkbenchState
          :kind="error ? 'error' : 'loading'"
          :title="t(`workbench_capture.${error || 'system_loading'}`)"
        >
          <HoppButtonSecondary
            v-if="error"
            :label="t('action.retry')"
            :disabled="loading"
            outline
            @click="refresh"
          />
        </WorkbenchState>
      </section>
    </WorkbenchPage>
    <CaptureWorkbench v-else :initial-data="initialData" :initial-tool="initialTool" />
  </div>
</template>
<script setup lang="ts">
import WorkbenchPage from "~/components/workbench/Page.vue";
import WorkbenchState from "~/components/workbench/State.vue";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { useRoute } from "vue-router";
import { provideWorkbenchLive } from "~/composables/workbenchLive";
import { useI18n } from "~/composables/i18n";
import CaptureWorkbench from "~/components/capture/Workbench.vue"
import { loadCaptureFirstPage, type CaptureFirstPageData } from "~/helpers/workbench-capture"
import { takeWorkbenchPageData } from "~/helpers/workbench-page-data"
provideWorkbenchLive("capture")
const t = useI18n()
const route = useRoute()
const initialTool = computed(() => {
  const tool = route?.query.tool
  return tool === "system" || tool === "rules" ? tool : undefined
})
const prepared = takeWorkbenchPageData("/capture")
const initialData = shallowRef(prepared?.workbench)
const error = ref(prepared?.error ?? "")
const loading = ref(false)
const controller = new AbortController()
function applyInitialData(result: CaptureFirstPageData) {
  initialData.value = result.workbench
  error.value = result.error ?? ""
}

async function refresh() {
  if (loading.value) return
  loading.value = true
  try {
    const result = await loadCaptureFirstPage(controller.signal)
    if (!controller.signal.aborted) applyInitialData(result)
  } catch (failure) {
    if (!controller.signal.aborted) error.value = (failure as Error).message
  } finally {
    loading.value = false
  }
}
onMounted(() => { if (!prepared) void refresh() })
onBeforeUnmount(() => {
  controller.abort()
})
</script>
