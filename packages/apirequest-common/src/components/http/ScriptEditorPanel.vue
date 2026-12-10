<template>
  <div class="flex min-w-0 flex-1 flex-col">
    <div
      class="sticky top-upperMobileSecondaryStickyFold z-10 flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-dividerLight bg-primary px-3 sm:top-upperSecondaryStickyFold"
    >
      <div class="flex min-w-0 flex-wrap items-center gap-2 py-1">
        <span class="font-semibold text-secondaryLight">JavaScript</span>
        <slot name="context" />
      </div>
      <div class="ml-auto flex shrink-0 items-center">
        <HoppButtonSecondary
          :label="t('script.help')"
          :icon="IconCircleHelp"
          aria-haspopup="dialog"
          @click="showHelp = true"
        />
        <HoppButtonSecondary
          v-tippy="{ theme: 'tooltip' }"
          :title="t('state.linewrap')"
          :aria-pressed="wrapLines"
          :class="{ '!text-accent': wrapLines }"
          :icon="IconWrapText"
          @click="emit('toggle-wrap')"
        />
        <HoppButtonSecondary
          v-tippy="{ theme: 'tooltip' }"
          :title="t('action.clear')"
          :icon="IconTrash2"
          @click="emit('clear')"
        />
        <slot name="actions" />
      </div>
    </div>
    <div class="relative min-h-32 min-w-0 flex-1">
      <div class="absolute inset-0">
        <slot />
      </div>
    </div>

    <HoppSmartModal
      v-if="showHelp"
      dialog
      :title="t('script.help')"
      styles="sm:max-w-xl"
      @close="showHelp = false"
    >
      <template #body>
        <p class="mb-4 text-secondaryLight">
          {{
            t(
              stage === "pre-request"
                ? "helpers.pre_request_script"
                : "helpers.post_request_tests"
            )
          }}
        </p>
        <ul class="space-y-3">
          <li
            v-for="example in examples"
            :key="example.name"
            class="overflow-hidden rounded border border-dividerLight"
          >
            <div class="flex items-center justify-between gap-2 pl-3">
              <h3 class="py-2 font-medium text-secondaryDark">
                {{ t(example.name) }}
              </h3>
              <HoppButtonSecondary
                v-tippy="{ theme: 'tooltip' }"
                :title="t('action.copy')"
                :icon="IconCopy"
                :disabled="copying"
                @click="copy(example.script.trim())"
              />
            </div>
            <pre
              class="overflow-x-auto border-t border-dividerLight bg-primaryLight p-3 text-tiny text-secondaryDark"
            ><code>{{ example.script.trim() }}</code></pre>
          </li>
        </ul>
      </template>
    </HoppSmartModal>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue"
import { useClipboard } from "~/composables/clipboard"
import { useI18n } from "~/composables/i18n"
import preRequestExamples from "~/helpers/preRequestScriptSnippets"
import postRequestExamples from "~/helpers/testSnippets"
import IconCircleHelp from "~icons/lucide/circle-help"
import IconCopy from "~icons/lucide/copy"
import IconTrash2 from "~icons/lucide/trash-2"
import IconWrapText from "~icons/lucide/wrap-text"

const props = defineProps<{
  stage: "pre-request" | "post-request"
  wrapLines: boolean
}>()
const emit = defineEmits<{
  (e: "toggle-wrap"): void
  (e: "clear"): void
}>()

const t = useI18n()
const { copy, copying } = useClipboard()
const showHelp = ref(false)
const examples = computed(() =>
  props.stage === "pre-request" ? preRequestExamples : postRequestExamples
)
</script>
