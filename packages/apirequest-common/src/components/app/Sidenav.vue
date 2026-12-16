<template>
  <aside class="workbench-nav">
    <nav :aria-label="t('workbench.navigation')">
      <HoppSmartLink
        v-for="item in visibleItems"
        :key="item.to"
        :to="item.to"
        class="workbench-nav-link"
        :class="{ selected: isSelected(item.to) }"
        :aria-current="isSelected(item.to) ? 'page' : undefined"
        @pointerenter="prepareNavigation(item.to)"
        @focus="prepareNavigation(item.to)"
        @pointerleave="clearPreparedAutomationReports"
        @blur="clearPreparedAutomationReports"
      >
        <component :is="item.icon" class="h-[19px] w-[19px]" />
        <span>{{ t(item.label) }}</span>
      </HoppSmartLink>
    </nav>
    <div class="workbench-nav-foot">
      <WorkbenchLiveUpdates :source="liveSource" />
    </div>
  </aside>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { useRoute } from "vue-router";
import { useColorMode } from "~/composables/theming";
import { useFullI18n } from "~/composables/i18n";
import { useWorkbenchNavigation } from "~/composables/workbenchNavigation";
import WorkbenchLiveUpdates from "~/components/workbench/LiveUpdates.vue";
import { isLocalWorkbench } from "~/platform";
import { readServiceCapacity } from "~/helpers/service-capacity"
import { subscribeWorkbench } from "~/services/workbench-realtime.service";
import { clearPreparedAutomationReports, prefetchAutomationReports } from "~/helpers/workbench-page-data"

const { t, locale } = useFullI18n()
const colorMode = useColorMode()
const route = useRoute()
const prepareNavigation = (path: string) => {
  if (import.meta.env.VITE_WORKBENCH_WEB && path === "/automation" && route.path !== path)
    prefetchAutomationReports()
}
const liveSource = computed(() =>
  route.path.startsWith("/capture") ? "capture" : "backend"
)
let stopLiveConnection: (() => void) | undefined
onMounted(() => {
  if (!isLocalWorkbench()) return
  // 启动、重连或其他页面修改容量后，刷新编辑器和共享校验器。
  stopLiveConnection = subscribeWorkbench("backend", ["capacity"], () => {
    void readServiceCapacity().catch(() => {})
  })
})
onBeforeUnmount(() => {
  stopLiveConnection?.()
  clearPreparedAutomationReports()
})
const { navigation } = useWorkbenchNavigation()
const visibleItems = computed(() =>
  navigation.value.filter(({ visible }) => visible)
)
if (import.meta.env.VITE_WORKBENCH_WEB) {
  watch(
    [visibleItems, () => colorMode.preference, locale],
    ([items, theme]) => {
      try {
        localStorage.setItem(
          "workbench-navigation-layout",
          JSON.stringify({
            links: items.map(({ to, label }) => ({ to, text: t(label) })),
            theme,
          })
        )
      } catch {
        // The next load can use the default layout without browser storage.
      }
    },
    { immediate: true }
  )
}
const isSelected = (path: string) =>
  path === "/" ? route.path === "/" : route.path.startsWith(path)
</script>
<style src="../../../assets/scss/workbench-navigation.css"></style>
