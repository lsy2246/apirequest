<script setup lang="ts">

type BinaryBody = {
  contentType: "application/octet-stream"
  body: File | null
}

const props = defineProps<{
  modelValue: BinaryBody
}>()

const emit = defineEmits<{
  (e: "update:modelValue", value: BinaryBody): void
}>()

const handleFileChange = (e: Event) => {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]

  if (file) {
    emit("update:modelValue", {
      body: file,
      contentType: "application/octet-stream",
    })
  } else {
    emit("update:modelValue", {
      body: null,
      contentType: "application/octet-stream",
    })
  }
}
</script>
<template>
  <div class="flex items-center px-4 py-2">
    <HoppSmartFileChip v-if="props.modelValue.body">{{
      props.modelValue.body.name
    }}</HoppSmartFileChip>

    <label :for="`attachment-binary-body`" class="p-0">
      <input
        :id="`attachment-binary-body`"
        :name="`attachment-binary-body`"
        type="file"
        class="cursor-pointer p-1 text-tiny text-secondaryLight transition file:mr-2 file:cursor-pointer file:rounded file:border-0 file:bg-primaryLight file:px-4 file:py-1 file:text-tiny file:text-secondary file:transition hover:text-secondaryDark hover:file:bg-primaryDark hover:file:text-secondaryDark"
        @change="handleFileChange"
      />
    </label>
  </div>
</template>
