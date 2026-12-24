<template>
  <input
    class="min-w-24 flex-1 bg-transparent p-1"
    :aria-label="name + ' 说明'"
    placeholder="说明"
    :value="description"
    @input="update(($event.target as HTMLInputElement).value)"
  />
</template>
<script setup lang="ts">
import { computed } from "vue"
import type { HoppRESTRequest, Reference } from "@apirequest/data"

const props = defineProps<{
  name: string
  request: HoppRESTRequest
}>()
const notes = computed(() => props.request.documentation?.body ?? [])
const description = computed(
  () => notes.value.find((row) => row.key === props.name)?.description ?? ""
)
function update(value: string) {
  const rows = notes.value.filter((row) => row.key !== props.name)
  if (value) rows.push({ key: props.name, description: value })
  const doc: Reference = (props.request.documentation ??= {})
  if (rows.length) doc.body = rows
  else delete doc.body
  if (!Object.keys(doc).length) delete props.request.documentation
}
</script>
