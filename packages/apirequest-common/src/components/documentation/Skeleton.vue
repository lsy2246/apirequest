<template>
  <div
    class="document-skeleton flex min-h-0 flex-1 flex-col"
    aria-hidden="true"
  >
    <div v-if="!contentOnly" class="flex items-center gap-4 border-b border-divider p-4 sm:px-6">
      <div class="h-6 w-24 rounded bg-primaryLight" />
      <div class="h-6 w-40 rounded bg-primaryLight" />
    </div>
    <div class="flex min-h-0 flex-1">
      <div
        v-if="!contentOnly"
        class="w-[clamp(7rem,30vw,20rem)] shrink-0 space-y-4 border-r border-divider p-3 sm:p-4"
      >
        <div
          v-for="row in 6"
          :key="row"
          class="h-3 rounded bg-primaryLight"
          :class="row % 2 ? 'w-3/4' : 'w-2/3'"
        />
      </div>
      <div class="min-w-0 flex-1 space-y-4 p-5 sm:p-8">
        <div class="h-8 w-2/3 rounded bg-primaryLight sm:w-1/3" />
        <div class="h-4 w-3/4 rounded bg-primaryLight" />
        <div class="h-4 w-1/2 rounded bg-primaryLight" />
        <div class="h-24 max-w-2xl rounded bg-primaryLight" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{ contentOnly?: boolean }>()
</script>

<style scoped>
.document-skeleton {
  visibility: hidden;
  animation: show-document-skeleton 0s 180ms forwards;
}

@keyframes show-document-skeleton {
  to {
    visibility: visible;
  }
}
</style>
