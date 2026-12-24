<template>
  <section class="request-design">
    <DesignInputs v-model="request" :envs="envs" :inherited="inherited" />
    <div class="space-y-5 px-4 pb-5">
      <ExpectedResponses :example-intent="exampleIntent" @consumed="emit('consumed')" :model-value="request" />
      <div>
        <h3 class="mb-3 font-semibold text-secondaryDark">
          {{ t("documentation.description") }}
        </h3>
        <CollectionsDocumentationMarkdownEditor v-model="description" />
      </div>
    </div>
  </section>
</template>
<script setup lang="ts">
import { fieldOwnerKey } from "./reference/owner"
import type { ExampleIntent } from "~/helpers/tab/document"
import { computed, provide } from "vue"
import { useVModel } from "@vueuse/core"
import type { HoppRESTRequest } from "@apirequest/data"
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties"
import type { AggregateEnvironment } from "~/newstore/environments"
import { useI18n } from "~/composables/i18n"
import DesignInputs from "./DesignInputs.vue"
import ExpectedResponses from "./ExpectedResponses.vue"

const props = withDefaults(
  defineProps<{
    exampleIntent?: ExampleIntent
    modelValue: HoppRESTRequest
    inherited?: HoppInheritedProperty
    envs: AggregateEnvironment[]
  }>(),
  { inherited: undefined }
)
const emit = defineEmits<{ consumed: []; "update:modelValue": [HoppRESTRequest] }>()
const request = useVModel(props, "modelValue", emit)
const description = computed({
  get: () => request.value.description ?? "",
  set: (value) => {
    request.value.description = value
  },
})
provide(fieldOwnerKey, request)
const t = useI18n()
</script>
