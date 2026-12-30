<template>
  <div class="flex flex-col">
    <div class="px-4 py-3">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="text-lg font-semibold text-secondaryDark">
          {{ field.name }}
        </span>
        <span class="text-secondaryLight">:</span>
        <GqlTypeLink :type="field.type" :is-heading="true" />
      </div>
      <AppMarkdown
        v-if="hasDescription"
        type="description"
        class="text-tiny text-secondary leading-snug mt-2"
      >
        {{ description }}
      </AppMarkdown>
    </div>

    <div v-if="deprecationReason" class="bg-yellow-500/10 px-4 py-2">
      <p
        class="text-tiny font-semibold uppercase tracking-wide text-yellow-600"
      >
        {{ t("graphql.deprecated") }}
      </p>
      <AppMarkdown type="deprecation" class="text-tiny text-secondary mt-1">
        {{ deprecationReason }}
      </AppMarkdown>
    </div>

    <GqlArguments v-if="'args' in field" :field="field" :readonly="readonly" />
    <GqlFields :type="resolvedType" :show-add-field="!readonly" />
    <GqlDirectives :field="field" />
  </div>
</template>

<script setup lang="ts">
import { getNamedType } from "graphql"
import type { ExplorerFieldDef } from "~/helpers/graphql/explorer"
import { computed } from "vue"
import { useI18n } from "~/composables/i18n"

const props = defineProps<{
  field: ExplorerFieldDef
  readonly?: boolean
}>()

const t = useI18n()

const hasDescription = computed(() => props.field.description !== null)
const description = computed(() => props.field.description)
const deprecationReason = computed(() => props.field.deprecationReason)

const resolvedType = computed(() => getNamedType(props.field.type))
</script>
