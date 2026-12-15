<template>
  <PopoverRoot :open="open" @update:open="setOpen">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="relative flex h-7 w-7 shrink-0 items-center justify-center rounded hover:bg-primaryLight hover:text-accent"
        :class="selected && 'bg-accent/10 text-accent'"
        :aria-label="t('workbench_publications.filter_requests')"
        :title="t('workbench_publications.filter_requests')"
      >
        <IconFilter class="h-4 w-4" />
        <span
          v-if="selected"
          class="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-accent"
        />
      </button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        align="start"
        :side-offset="6"
        :collision-padding="10"
        class="z-50 w-80 max-w-[calc(100vw-20px)] space-y-3 overflow-auto rounded-lg border border-divider bg-primary p-3 text-xs text-secondary shadow-lg"
        style="max-height: var(--reka-popover-content-available-height)"
        :aria-label="t('workbench_publications.filter_requests')"
      >
        <div class="space-y-2">
          <PublicationScope
            v-model="chosen"
            :catalog="catalog"
            :title="t('workbench_publications.display_scope')"
          />
        </div>
        <div class="flex items-center justify-between gap-2">
          <button type="button" class="hover:text-accent" @click="reset">
            {{ t("workbench_publications.clear_filters") }}
          </button>
          <button
            type="button"
            class="rounded bg-accent px-3 py-1.5 font-medium text-accentContrast disabled:opacity-50"
            :disabled="!chosen.size"
            @click="apply"
          >
            {{ t("workbench_publications.apply") }}
          </button>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
<script setup lang="ts">
import { computed, ref } from "vue"
import {
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
} from "reka-ui"
import IconFilter from "~icons/lucide/list-filter"
import { publicationCatalog, type HoppCollection } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import PublicationScope from "../workbench/PublicationScope.vue"

const props = defineProps<{ collection: HoppCollection }>()
const selected = defineModel<Set<string>>()
const t = useI18n()
const open = ref(false)
const catalog = computed(() => publicationCatalog(props.collection))
const chosen = ref(new Set<string>())

function setOpen(value: boolean) {
  if (value) chosen.value = new Set(selected.value)
  open.value = value
}

function apply() {
  selected.value = chosen.value
  open.value = false
}

function reset() {
  selected.value = undefined
  open.value = false
}
</script>
