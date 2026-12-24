<template>
  <div class="flex flex-1 flex-col">
    <ScriptEditorPanel
      stage="post-request"
      :wrap-lines="WRAP_LINES"
      @toggle-wrap="toggleNestedSetting('WRAP_LINES', 'httpTest')"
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
          @click="showModifyTestScriptModal"
        />
      </template>

      <MonacoScriptEditor
        v-if="props.isActive !== undefined"
        v-model="testScript"
        :is-active="props.isActive"
        :wrap-lines="WRAP_LINES"
        type="post-request"
        @ready="emit('ready')"
      />
      <div v-else ref="testScriptEditor" class="absolute inset-0"></div>
    </ScriptEditorPanel>
    <HttpInheritedScriptsModal
      :show="showInheritedModal"
      :scripts="inheritedScripts"
      script-type="testScript"
      @close="showInheritedModal = false"
    />
    <AiexperimentsModifyTestScriptModal
      v-if="isModifyTestScriptModalOpen && currentRequest"
      :current-script="testScript"
      :request-info="currentRequest"
      @close-modal="isModifyTestScriptModalOpen = false"
      @update-script="(updatedScript) => (testScript = updatedScript)"
    />
  </div>
</template>

<script setup lang="ts">
import ScriptEditorPanel from "./ScriptEditorPanel.vue"
import { getRequestOptionComponent } from "~/helpers/request-option-components"
import AiexperimentsModifyTestScriptModal from "@components/aiexperiments/ModifyTestScriptModal.vue";
import { useCodemirror } from "@composables/codemirror";
import { useI18n } from "@composables/i18n";
import { useVModel } from "@vueuse/core";
import { useService } from "dioc/vue";
import { computed, reactive, ref } from "vue";
import { useAIExperiments } from "~/composables/ai-experiments";
import { useNestedSetting } from "~/composables/settings";
import { useReadonlyStream } from "~/composables/stream";
import { invokeAction } from "~/helpers/actions";
import completer from "~/helpers/editor/completion/testScript";
import linter from "~/helpers/editor/linting/testScript";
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

const emit = defineEmits(["update:modelValue", "ready"])
const testScript = useVModel(props, "modelValue", emit)

const showInheritedModal = ref(false)

const inheritedScripts = computed(() => {
  return (
    props.inheritedProperties?.scripts?.filter((script) =>
      hasActualScript(script.testScript)
    ) ?? []
  )
})

const testScriptEditor = ref<any | null>(null)
const WRAP_LINES = useNestedSetting("WRAP_LINES", "httpTest")

useCodemirror(
  testScriptEditor,
  testScript,
  reactive({
    extendedEditorConfig: {
      mode: "application/javascript",
      lineWrapping: WRAP_LINES,
      placeholder: `${t("test.javascript_code")}`,
    },
    linter,
    completer,
    environmentHighlights: false,
    contextMenuEnabled: false,
  })
)

const clearContent = () => {
  testScript.value = ""
}
const tabService = useService(WorkspaceTabsService)

const currentRequest = computed(() =>
  tabService.currentActiveTab.value?.document.type === "request"
    ? tabService.currentActiveTab.value.document.debugRequest ?? tabService.currentActiveTab.value.document.request
    : null
)

const { shouldEnableAIFeatures } = useAIExperiments("modifyTestScript")
const isModifyTestScriptModalOpen = ref(false)

const currentUser = useReadonlyStream(
  platform.auth.getCurrentUserStream(),
  platform.auth.getCurrentUser()
)

const showModifyTestScriptModal = () => {
  if (!currentUser.value) {
    invokeAction("workspace.reconnect")
    return
  }
  isModifyTestScriptModalOpen.value = true
}
const MonacoScriptEditor = getRequestOptionComponent("scriptEditor")
</script>

<style lang="scss" scoped>
:deep(.cm-panels) {
  @apply top-upperTertiaryStickyFold #{!important};
}
</style>
