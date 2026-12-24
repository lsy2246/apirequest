<template>
  <section v-if="rows.length" class="space-y-2">
    <h3 class="font-semibold">字段说明</h3>
    <div v-for="(row, i) in rows" :key="i" class="flex flex-wrap gap-3">
      <span>{{ row.area }}</span
      ><code>{{ row.key }}</code> <span>{{ row.description }}</span>
    </div>
  </section>
</template>
<script setup lang="ts">
import { computed } from "vue"
import { visibleFieldNotes } from "~/helpers/visible-field-notes"
import type {
  HoppRESTRequest,
  HoppGQLRequest,
} from "@apirequest/data"
const props = defineProps<{
  request: HoppRESTRequest | HoppGQLRequest
}>()
const rows = computed(() => visibleFieldNotes(props.request))
</script>
