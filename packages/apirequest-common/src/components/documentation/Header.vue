<template>
  <header class="border-b border-divider bg-primary">
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-4 sm:px-6">
      <span class="text-md font-bold text-secondaryDark break-words">
        {{ title || t("documentation.publish.untitled_project") }}
      </span>
      <span
        v-if="environmentName"
        class="inline-flex min-w-0 items-center gap-2 text-secondary"
      >
        <IconLayers class="svg-icons shrink-0" aria-hidden="true" />
        <span class="break-words">{{ environmentName }}</span>
      </span>
      <slot />
    </div>
  </header>
</template>

<script setup lang="ts">
import { useI18n } from "~/composables/i18n"
import IconLayers from "~icons/lucide/layers"

const t = useI18n()

defineProps<{ title: string; environmentName: string | null }>()
</script>
