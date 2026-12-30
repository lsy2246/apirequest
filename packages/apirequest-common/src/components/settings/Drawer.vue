<template>
  <dialog
    ref="panel"
    :aria-label="title"
    class="settings-drawer"
    @cancel.prevent="dismiss"
  >
    <header
      class="flex items-center justify-between gap-3 border-b border-divider pb-4"
    >
      <h2 class="text-base font-semibold text-secondaryDark">{{ title }}</h2>
      <button
        type="button"
        :disabled="busy"
        :aria-label="t('action.close')"
        class="rounded p-2 hover:bg-primaryLight"
        @click="dismiss"
      >
        <IconX />
      </button>
    </header>
    <slot />
  </dialog>
</template>
<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from "vue"
import IconX from "~icons/lucide/x"
import { useI18n } from "~/composables/i18n"
const t = useI18n()
const props = defineProps<{ title: string; busy?: boolean; dirty?: boolean }>()
const emit = defineEmits<{ (e: "close"): void }>()
const panel = ref<HTMLDialogElement>()
function dismiss() {
  if (
    !props.busy &&
    (!props.dirty || window.confirm(t("settings.discard_changes")))
  )
    emit("close")
}
onMounted(() => panel.value?.showModal?.())
onBeforeUnmount(() => panel.value?.close?.())
</script>
<style scoped>
.settings-drawer {
  position: fixed;
  inset: 0 0 0 auto;
  margin: 0;
  width: min(100%, 480px);
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  overflow: auto;
  padding: 24px;
  background: var(--primary-color);
  color: var(--secondary-dark-color);
  border: none;
  border-inline-start: 1px solid var(--divider-color);
  box-shadow: var(--workbench-shadow);
}
.settings-drawer::backdrop {
  background: rgb(10 18 32 / 28%);
}
</style>
