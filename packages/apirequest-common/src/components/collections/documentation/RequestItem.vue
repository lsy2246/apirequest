<template>
  <div
    class="rounded py-1 space-x-2 flex min-w-0 items-center group cursor-pointer"
    :class="{ 'bg-accent/10': selected }"
    :aria-current="selected ? 'page' : undefined"
    @click.stop="$emit('request-select', actualRequest)"
  >
    <span v-if="isGql" class="flex flex-shrink-0 items-center px-1">
      <IconGraphql class="svg-icons h-3.5 w-3.5 text-accent" />
    </span>
    <span
      v-else
      class="text-tiny px-1 rounded-sm"
      :class="getMethodClass(requestMethod)"
    >
      {{ requestMethod }}
    </span>
    <span
      class="text-secondaryLight text-xs truncate transition-colors group-hover:text-secondaryDark"
      :title="requestName"
      :class="{ '!text-accent font-semibold': selected }"
    >
      {{ requestName }}
    </span>
  </div>
</template>

<script lang="ts" setup>
import { HoppGQLRequest, HoppRESTRequest, isGQLRequest } from "@apirequest/data";
import { computed } from "vue";
import IconGraphql from "~icons/hopp/graphql";

type HoppRequest = HoppRESTRequest | HoppGQLRequest

const props = defineProps<{
  request: HoppRequest
  depth?: number
  activeId?: string
}>()

defineEmits<{
  (e: "request-select", request: HoppRequest): void
}>()

const actualRequest = computed<HoppRequest>(() => {
  return props.request
})
const selected = computed(() => !!props.activeId &&
  props.activeId === (props.request.id || props.request._ref_id)
)

const isGql = computed<boolean>(() => isGQLRequest(props.request))

const requestName = computed<string>(() => {
  return props.request.name || "Untitled Request"
})

const requestMethod = computed<string>(() => {
  if (isGql.value) return ""
  return (props.request as HoppRESTRequest).method
})

/**
 * Returns the appropriate CSS class for styling the request method badge
 * @param method The HTTP method
 * @returns CSS class string for the method badge
 */
function getMethodClass(method: string): string {
  const methodLower: string = method?.toLowerCase() || ""

  switch (methodLower) {
    case "get":
      return "bg-green-500/10 text-green-500"
    case "post":
      return "bg-blue-500/10 text-blue-500"
    case "put":
      return "bg-orange-500/10 text-orange-500"
    case "delete":
      return "bg-red-500/10 text-red-500"
    case "patch":
      return "bg-teal-500/10 text-teal-500"
    default:
      return "bg-gray-500/10 text-secondaryLight"
  }
}
</script>
