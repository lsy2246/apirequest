<template>
  <WorkbenchPage>
    <header class="workbench-page-header">
      <h1 class="text-xl font-semibold text-secondaryDark">
        {{ t("navigation.settings") }}
      </h1>
    </header>
    <nav
      class="settings-tabs"
      role="tablist"
      :aria-label="t('navigation.settings')"
      @keydown="navigateTabs"
    >
      <button
        v-for="item in tabs"
        :key="item.id"
        :id="'prefs-' + item.id"
        type="button"
        role="tab"
        :aria-controls="'prefs-panel-' + item.id"
        :tabindex="item.id === active ? 0 : -1"
        :aria-selected="item.id === active"
        :aria-busy="item.id === requested && item.id !== active"
        @click="selectTab(item.id)"
      >
        {{ item.label
        }}<span
          v-if="panels[item.id]?.dirty"
          class="text-accent"
          aria-label="未保存"
        >
          •</span
        >
      </button>
    </nav>
    <div
      class="workbench-panel settings-content"
      :aria-busy="active !== requested"
      :inert="active !== requested"
    >
      <section
        v-show="active === 'general'"
        role="tabpanel"
        id="prefs-panel-general"
        aria-labelledby="prefs-general"
      >
        <div class="pref-row">
          <span>{{ t("settings.language") }}</span
          ><SmartChangeLanguage />
        </div>
        <div v-if="isLocalWorkbench()" class="pref-row">
          <span>{{ t("app.keyboard_shortcuts") }}</span>
          <HoppButtonSecondary
            :label="t('settings.show_keys')"
            :icon="IconKeyboard"
            outline
            @click="invokeAction('flyouts.keybinds.toggle')"
          />
        </div>
        <section>
          <div class="space-y-4">
            <div v-if="hasPlatformTelemetry" class="flex items-center">
              <WorkbenchToggle
                :on="TELEMETRY_ENABLED"
                @change="showConfirmModal"
              >
                {{ t("settings.telemetry") }}
              </WorkbenchToggle>
            </div>
            <div v-if="!isLocalWorkbench()" class="flex items-center">
              <WorkbenchToggle
                :on="EXPAND_NAVIGATION"
                @change="toggleSetting('EXPAND_NAVIGATION')"
              >
                {{ t("settings.expand_navigation") }}
              </WorkbenchToggle>
            </div>
            <div v-if="!isLocalWorkbench()" class="flex items-center">
              <WorkbenchToggle
                :on="SIDEBAR_ON_LEFT"
                @change="toggleSetting('SIDEBAR_ON_LEFT')"
              >
                {{ t("settings.sidebar_on_left") }}
              </WorkbenchToggle>
            </div>
            <div v-if="hasAIExperimentsSupport" class="flex items-center">
              <WorkbenchToggle
                :on="ENABLE_AI_EXPERIMENTS"
                @change="toggleSetting('ENABLE_AI_EXPERIMENTS')"
              >
                {{ t("settings.ai_experiments") }}
              </WorkbenchToggle>
            </div>
            <div v-if="hasAIRequestNaming" class="flex items-center">
              <div class="flex flex-col space-y-2 w-full">
                <label class="text-secondaryLight">{{
                  t("settings.ai_request_naming_style")
                }}</label>
                <div class="flex flex-col space-y-4">
                  <div class="flex">
                    <WorkbenchSelect
                      v-model="AI_REQUEST_NAMING_STYLE"
                      :options="supportedNamingStyles"
                      :label="t('settings.ai_request_naming_style')"
                      class="w-full"
                    />
                  </div>
                  <div v-if="AI_REQUEST_NAMING_STYLE === 'CUSTOM'" class="flex">
                    <textarea
                      v-model="CUSTOM_NAMING_STYLE"
                      class="flex flex-1 bg-primaryLight px-4 py-2 rounded border border-dividerLight focus:border-divider transition resize-none"
                      :placeholder="
                        t('settings.ai_request_naming_style_custom_placeholder')
                      "
                      rows="4"
                    >
                    </textarea>
                  </div>
                </div>
              </div>
            </div>
            <div v-if="!isLocalWorkbench()" class="flex items-center">
              <WorkbenchToggle
                :on="ENABLE_GQL_IN_REST_WORKSPACE"
                @change="toggleSetting('ENABLE_GQL_IN_REST_WORKSPACE')"
              >
                {{ t("settings.enable_gql_in_rest_workspace") }}
              </WorkbenchToggle>
            </div>
          </div>
        </section>
        <component
          v-for="(item, index) in platform.ui?.additionalSettingsSections"
          :key="index"
          :is="item"
        />
        <section
          v-if="
            openedSections.has('general') &&
            isLocalWorkbench() &&
            workbenchSchedulesAvailable()
          "
          class="general-section"
          aria-labelledby="site-heading"
        >
          <h2 id="site-heading">{{ t("site_settings.title") }}</h2>
          <SiteSettings :ref="(el) => registerPanel('general', el)" />
        </section>
        <section
          v-if="openedSections.has('general')"
          class="general-section"
          aria-labelledby="appearance-heading"
        >
          <h2 id="appearance-heading">{{ t("settings.appearance") }}</h2>
          <div class="pref-row">
            <span
              >{{ t("settings.background") }} ·
              {{ t(getColorModeName(colorMode.preference)) }}</span
            >
            <SmartColorModePicker />
          </div>
          <div v-if="!isLocalWorkbench()" class="pref-row">
            <span>{{ t("settings.accent_color") }} · {{ ACCENT_COLOR }}</span>
            <SmartAccentModePicker />
          </div>
          <SettingsWorkbenchNavigation v-if="isLocalWorkbench()" class="py-5" />
        </section>
      </section>
      <section
        v-for="section in advancedSections"
        v-show="active === section.id"
        :key="section.id"
        role="tabpanel"
        :id="'prefs-panel-' + section.id"
        :aria-labelledby="'prefs-' + section.id"
        class="py-5"
      >
        <component
          v-if="openedSections.has(section.id)"
          :is="section.component"
          :ref="(el) => registerPanel(section.id, el)"
        />
      </section>
      <WorkbenchDataSyncAuto v-if="inSettings && backgroundSyncReady" />
    </div>
    <HoppSmartConfirmModal
      :show="confirmRemove"
      :title="`${t('confirm.remove_telemetry')} ${t(
        'settings.telemetry_helps_us'
      )}`"
      @hide-modal="confirmRemove = false"
      @resolve="
        () => {
          toggleSetting('TELEMETRY_ENABLED')
          confirmRemove = false
        }
      "
    />
  </WorkbenchPage>
</template>

<script setup lang="ts">
import { workbenchSchedulesAvailable } from "~/helpers/workbench-mcp"
import WorkbenchToggle from "~/components/workbench/Toggle.vue"
import WorkbenchPage from "~/components/workbench/Page.vue"
import {
  ref,
  computed,
  defineAsyncComponent,
  onMounted,
  onBeforeUnmount,
  onDeactivated,
  watchPostEffect,
  watch,
  shallowReactive,
  nextTick,
} from "vue"
import { useRouter, useRoute, onBeforeRouteLeave } from "vue-router"
import { navigateTabs } from "~/helpers/ui-states"
import { toggleSetting } from "~/newstore/settings"
import { useSetting } from "@composables/settings"
import { useI18n } from "@composables/i18n"
import { useColorMode } from "@composables/theming"
import { usePageHead } from "@composables/head"
import { isLocalWorkbench, platform } from "~/platform"
import { invokeAction } from "@helpers/actions"
import SettingsWorkbenchNavigation from "~/components/settings/WorkbenchNavigation.vue"
import IconKeyboard from "~icons/lucide/keyboard"
import WorkbenchSelect from "~/components/workbench/Select.vue"
import {
  useAIExperiments,
  useAIExperimentsSupport,
} from "~/composables/ai-experiments"

// 设置路由本身按需加载。面板代码随路由一起准备，数据查询仍在首次打开时发起。
import SiteSettings from "~/components/workbench/SiteSettings.vue"
import WebhookSettings from "~/components/workbench/WebhookSettings.vue"
import WorkbenchDataSync from "~/components/workbench/DataSync.vue"
import ServiceCapacity from "~/components/workbench/ServiceCapacity.vue"
import Cleanup from "~/components/settings/Cleanup.vue"

const t = useI18n()
const colorMode = useColorMode()
const WorkbenchDataSyncAuto = defineAsyncComponent(
  () => import("~/components/workbench/DataSyncAuto.vue")
)
const advancedSections = computed(() =>
  !isLocalWorkbench()
    ? []
    : [
        {
          id: "notifications",
          label: t("settings.channels"),
          component: WebhookSettings,
        },
        { id: "data", label: t("settings.data"), component: WorkbenchDataSync },
        { id: "cleanup", label: t("settings.cleanup"), component: Cleanup },
        {
          id: "capacity",
          label: t("settings.capacity"),
          component: ServiceCapacity,
        },
      ]
)
const tabs = computed(() => [
  { id: "general", label: t("settings.general") },
  ...advancedSections.value,
])
const route = useRoute()
const router = useRouter()
const inSettings = computed(
  () => !route || route.path === "/settings" || route.path === "/settings/"
)
const requested = computed(
  () => tabs.value.find((item) => item.id === route?.query.tab)?.id ?? "general"
)
const active = ref(requested.value)
const openedSections = ref(new Set<string>())
function revealActiveTab() {
  if (!inSettings.value) return
  const tab = document.getElementById("prefs-" + requested.value)
  const strip = tab?.parentElement
  if (!strip || !tab) return
  const bounds = strip.getBoundingClientRect()
  const item = tab.getBoundingClientRect()
  if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right
  if (item.left < bounds.left) strip.scrollLeft -= bounds.left - item.left
}
onMounted(() => window.addEventListener("resize", revealActiveTab))
onBeforeUnmount(() => window.removeEventListener("resize", revealActiveTab))
type Panel = { dirty?: boolean; ready?: boolean; refresh?: () => void }
const panels = shallowReactive<Record<string, Panel>>({})
const stale = new Set<string>()
watch(
  [inSettings, requested],
  ([inside, id]) => {
    if (!inside) return
    if (!openedSections.value.has(active.value)) active.value = id
    openedSections.value.add(id)
    if (stale.delete(id)) panels[id]?.refresh?.()
    void nextTick(revealActiveTab)
  },
  { immediate: true }
)
// 等首屏表单或错误提示就绪再替换原面板。快速连点时只认当前路由，慢响应不能切回旧标签。
watchPostEffect(() => {
  if (!inSettings.value || active.value === requested.value) return
  const id = requested.value
  const needsPanel =
    id !== "general" || (isLocalWorkbench() && workbenchSchedulesAvailable())
  if (needsPanel && (!panels[id] || panels[id].ready === false)) return
  active.value = id
})
onDeactivated(() => {
  // 离开后释放导入文件、清理预览和通知抽屉。用户确认丢弃的草稿也不能随缓存恢复。
  for (const id of openedSections.value) {
    if ((id === "general" || id === "capacity") && !panels[id]?.dirty)
      stale.add(id)
    else openedSections.value.delete(id)
  }
  confirmRemove.value = false
})
function selectTab(tab: string) {
  if (tab !== requested.value)
    void router.push({ path: "/settings", query: { ...route.query, tab } })
}
function registerPanel(id: string, el: unknown) {
  if (el) panels[id] = el as Panel
  else delete panels[id]
}
const dirty = computed(() => Object.values(panels).some((p) => p.dirty))
if (router)
  onBeforeRouteLeave(
    () => !dirty.value || window.confirm(t("settings.discard_changes"))
  )
function warn(e: BeforeUnloadEvent) {
  if (inSettings.value && dirty.value) {
    e.preventDefault()
    e.returnValue = ""
  }
}
onMounted(() => window.addEventListener("beforeunload", warn))
onBeforeUnmount(() => window.removeEventListener("beforeunload", warn))
const backgroundSyncReady = ref(false)
let backgroundSyncRequest: number | undefined
onMounted(() => {
  if (import.meta.env.VITE_WORKBENCH_WEB && isLocalWorkbench()) {
    const activate = () => {
      backgroundSyncReady.value = true
    }
    backgroundSyncRequest =
      typeof requestIdleCallback === "function"
        ? requestIdleCallback(activate, { timeout: 1500 })
        : window.setTimeout(activate, 0)
  }
})
onBeforeUnmount(() => {
  if (backgroundSyncRequest === undefined) return
  if (typeof cancelIdleCallback === "function")
    cancelIdleCallback(backgroundSyncRequest)
  else window.clearTimeout(backgroundSyncRequest)
})

usePageHead({
  title: computed(() => t("navigation.settings")),
})

const ACCENT_COLOR = useSetting("THEME_COLOR")
const TELEMETRY_ENABLED = useSetting("TELEMETRY_ENABLED")
const EXPAND_NAVIGATION = useSetting("EXPAND_NAVIGATION")
const SIDEBAR_ON_LEFT = useSetting("SIDEBAR_ON_LEFT")
const ENABLE_AI_EXPERIMENTS = useSetting("ENABLE_AI_EXPERIMENTS")
const AI_REQUEST_NAMING_STYLE = useSetting("AI_REQUEST_NAMING_STYLE")
const CUSTOM_NAMING_STYLE = useSetting("CUSTOM_NAMING_STYLE")

const ENABLE_GQL_IN_REST_WORKSPACE = useSetting("ENABLE_GQL_IN_REST_WORKSPACE")

const supportedNamingStyles = computed(() => [
  {
    value: "DESCRIPTIVE_WITH_SPACES" as const,
    label: t("settings.ai_request_naming_style_descriptive_with_spaces"),
  },
  {
    value: "camelCase" as const,
    label: t("settings.ai_request_naming_style_camel_case"),
  },
  {
    value: "snake_case" as const,
    label: t("settings.ai_request_naming_style_snake_case"),
  },
  {
    value: "PascalCase" as const,
    label: t("settings.ai_request_naming_style_pascal_case"),
  },
  {
    value: "CUSTOM" as const,
    label: t("settings.ai_request_naming_style_custom"),
  },
])

const hasPlatformTelemetry = Boolean(platform.platformFeatureFlags.hasTelemetry)

const confirmRemove = ref(false)

const hasAIExperimentsSupport = useAIExperimentsSupport()

// Shown wherever the generate-name button is: same capability, same gate.
const { shouldEnableAIFeatures: hasAIRequestNaming } = useAIExperiments(
  "generateRequestName"
)

const showConfirmModal = () => {
  if (TELEMETRY_ENABLED.value) confirmRemove.value = true
  else toggleSetting("TELEMETRY_ENABLED")
}

const getColorModeName = (colorMode: string) => {
  switch (colorMode) {
    case "system":
      return "settings.system_mode"
    case "light":
      return "settings.light_mode"
    case "dark":
      return "settings.dark_mode"
    case "black":
      return "settings.black_mode"
    default:
      return "settings.system_mode"
  }
}
</script>

<style scoped>
.settings-tabs {
  display: flex;
  overflow-x: auto;
  gap: 24px;
  border-bottom: 1px solid var(--divider-color);
  margin-bottom: 20px;
  scrollbar-width: thin;
}
.settings-tabs button {
  flex: 0 0 auto;
  min-width: max-content;
  padding: 10px 0;
  font-size: 14px;
  white-space: nowrap;
  border-bottom: 2px solid transparent;
  color: var(--secondary-color);
}
.settings-tabs button[aria-selected="true"] {
  border-color: var(--accent-color);
  color: var(--accent-color);
  font-weight: 600;
}
.settings-tabs button[aria-busy="true"] {
  animation: pending-tab 0s 180ms forwards;
}
@keyframes pending-tab {
  to {
    color: var(--accent-color);
    border-bottom: 2px dotted currentColor;
  }
}
.settings-tabs button:hover {
  color: var(--secondary-dark-color);
}
.settings-content {
  padding: 0 clamp(12px, 3vw, 24px);
  color: var(--secondary-dark-color);
}
.general-section {
  padding: 20px 0;
  border-top: 1px solid var(--divider-color);
}
.general-section h2 {
  margin-bottom: 10px;
  font-weight: 600;
  font-size: 16px;
}
.general-section .pref-row {
  padding-top: 6px;
}
.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  padding: 16px 0;
  gap: 12px;
  font-weight: 500;
  border-bottom: 1px solid var(--divider-light-color);
}
.pref-row:last-child {
  border-bottom: none;
}
</style>
