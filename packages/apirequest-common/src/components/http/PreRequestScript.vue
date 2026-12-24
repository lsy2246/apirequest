<template>
  <div class="flex flex-1 flex-col">
    <ScriptEditorPanel
      stage="pre-request"
      :wrap-lines="WRAP_LINES"
      @toggle-wrap="toggleNestedSetting('WRAP_LINES', 'httpPreRequest')"
      @clear="clearContent"
    >
      <template #context>
        <HoppButtonSecondary
          v-if="inheritedScripts.length > 0"
          v-tippy="{ theme: 'tooltip' }"
          :title="t('script.view_inherited')"
          :label="
            t('script.inheriting_from_count', {
              count: inheritedScripts.length,
            })
          "
          :icon="IconFileSymlink"
          class="!px-1 !py-0.5 text-yellow-500 hover:text-yellow-500"
          filled
          outline
          @click="showInheritedModal = true"
        />
      </template>
      <template #actions>
        <HoppButtonSecondary
          v-if="shouldEnableAIFeatures && currentRequest"
          v-tippy="{ theme: 'tooltip' }"
          :title="t('ai_experiments.modify_with_ai')"
          :icon="IconSparkles"
          @click="showModifyPreRequestModal"
        />
      </template>

      <MonacoScriptEditor
        v-if="props.isActive !== undefined"
        v-model="preRequestScript"
        :is-active="props.isActive"
        :wrap-lines="WRAP_LINES"
        type="pre-request"
        @ready="emit('ready')"
      />
      <div v-else ref="preRequestEditor" class="absolute inset-0"></div>
    </ScriptEditorPanel>
    <HttpInheritedScriptsModal
      :show="showInheritedModal"
      :scripts="inheritedScripts"
      script-type="preRequestScript"
      @close="showInheritedModal = false"
    />
    <AiexperimentsModifyPreRequestModal
      v-if="isModifyPreRequestModalOpen && currentRequest"
      :current-script="preRequestScript"
      :request-info="currentRequest"
      @close-modal="isModifyPreRequestModalOpen = false"
      @update-script="(updatedScript) => (preRequestScript = updatedScript)"
    />
  </div>
</template>

<script setup lang="ts">
import ScriptEditorPanel from "./ScriptEditorPanel.vue"
import { getRequestOptionComponent } from "~/helpers/request-option-components"
import AiexperimentsModifyPreRequestModal from "@components/aiexperiments/ModifyPreRequestModal.vue";
import { useCodemirror } from "@composables/codemirror";
import { useI18n } from "@composables/i18n";
import { useVModel } from "@vueuse/core";
import { useService } from "dioc/vue";
import { computed, reactive, ref } from "vue";

import { useAIExperiments } from "~/composables/ai-experiments";
import { useNestedSetting } from "~/composables/settings";
import { useReadonlyStream } from "~/composables/stream";
import { invokeAction } from "~/helpers/actions";
import completer from "~/helpers/editor/completion/preRequest";
import linter from "~/helpers/editor/linting/preRequest";
import { hasActualScript } from "@apirequest/js-sandbox/scripting";
import { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties";
import { toggleNestedSetting } from "~/newstore/settings";
import { platform } from "~/platform";
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs";
import IconFileSymlink from "~icons/lucide/file-symlink";
import IconSparkles from "~icons/lucide/sparkles";

const t = useI18n()

const props = withDefaults(defineProps<{
  modelValue: string
  isActive?: boolean
  inheritedProperties?: HoppInheritedProperty
}>(), { isActive: undefined })
const emit = defineEmits<{
  (e: "update:modelValue", value: string): void
  (e: "ready"): void
}>()

const preRequestScript = useVModel(props, "modelValue", emit)

const showInheritedModal = ref(false)

const inheritedScripts = computed(() => {
  return (
    props.inheritedProperties?.scripts?.filter((script) =>
      hasActualScript(script.preRequestScript)
    ) ?? []
  )
})

const preRequestEditor = ref<any | null>(null)
const WRAP_LINES = useNestedSetting("WRAP_LINES", "httpPreRequest")

useCodemirror(
  preRequestEditor,
  preRequestScript,
  reactive({
    extendedEditorConfig: {
      mode: "application/javascript",
      lineWrapping: WRAP_LINES,
      placeholder: `${t("preRequest.javascript_code")}`,
    },
    linter,
    completer,
    environmentHighlights: false,
    contextMenuEnabled: false,
  })
)

const clearContent = () => {
  preRequestScript.value = ""
}
const tabService = useService(WorkspaceTabsService)

const currentRequest = computed(() =>
  tabService.currentActiveTab.value?.document.type === "request"
    ? tabService.currentActiveTab.value.document.debugRequest ?? tabService.currentActiveTab.value.document.request
    : null
)

const { shouldEnableAIFeatures } = useAIExperiments("modifyPreRequestScript")
const isModifyPreRequestModalOpen = ref(false)

const currentUser = useReadonlyStream(
  platform.auth.getCurrentUserStream(),
  platform.auth.getCurrentUser()
)

const showModifyPreRequestModal = () => {
  if (!currentUser.value) {
    invokeAction("workspace.reconnect")
    return
  }
  isModifyPreRequestModalOpen.value = true
}
const MonacoScriptEditor = getRequestOptionComponent("scriptEditor")
</script>

<style lang="scss" scoped>
:deep(.cm-panels) {
  @apply top-upperTertiaryStickyFold #{!important};
}
</style>
