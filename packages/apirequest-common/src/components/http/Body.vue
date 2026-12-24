<template>
  <div class="flex min-w-0 flex-1 flex-col">
    <div class="body-tools sticky top-upperMobileSecondaryStickyFold z-10 flex shrink-0 flex-wrap items-center gap-x-2 border-b border-dividerLight bg-primary px-3 sm:top-upperSecondaryStickyFold">
      <BodyFormat :model-value="body.contentType" @update:model-value="changeFormat" />
      <div class="ml-auto flex min-w-0 items-center">
        <AppInspection :inspection-results="tabResults" />
        <HoppButtonSecondary
          v-if="!compact || mismatch"
          v-tippy="{ theme: 'tooltip' }"
          :title="t('request.override_help')"
          :label="mismatch ? t('request.overriden') + ': ' + overridenContentType : undefined"
          :icon="mismatch ? IconInfo : IconRefreshCW"
          :class="{ 'text-yellow-500 hover:text-yellow-500': mismatch }"
          @click="contentTypeOverride('headers')"
        />
      </div>
    </div>
    <HttpBodyParameters
      v-if="body.contentType === 'multipart/form-data'"
      v-model="body"
      :envs="envs"
      :scoped-envs="scopedEnvs"
    />
    <HttpURLEncodedParams
      v-else-if="body.contentType === 'application/x-www-form-urlencoded'"
      v-model="body"
      :envs="envs"
      :scoped-envs="scopedEnvs"
    />
    <HttpBodyBinary
      v-else-if="body.contentType === 'application/octet-stream'"
      v-model="body"
    />
    <HttpRawBody
      v-else-if="body.contentType !== null"
      v-model="body"
      :scoped-envs="scopedEnvs"
    />
    <HoppSmartPlaceholder
      v-if="body.contentType == null && !compact"
      :src="`/images/states/${colorMode.value}/upload_single_file.svg`"
      :alt="`${t('empty.body')}`"
      :text="t('empty.body')"
    >
      <template #body> </template>
    </HoppSmartPlaceholder>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from "@composables/i18n";
import { useColorMode } from "@composables/theming";
import { HoppRESTHeader, HoppRESTReqBody } from "@apirequest/data";
import { useVModel } from "@vueuse/core";
import * as A from "fp-ts/Array";
import { pipe } from "fp-ts/function";
import * as O from "fp-ts/Option";
import { computed, toRaw } from "vue";
import { createBodyPicker } from "~/helpers/rest/body-format"
import BodyFormat from "./BodyFormat.vue"
import IconInfo from "~icons/lucide/info";
import IconRefreshCW from "~icons/lucide/refresh-cw";
import { RESTOptionTabs } from "./RequestOptions.vue";
import { AggregateEnvironment } from "~/newstore/environments";
import { useService } from "dioc/vue";
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs";
import { InspectionService } from "~/services/inspection";

const colorMode = useColorMode()
const t = useI18n()

const props = defineProps<{
  compact?: boolean
  body: HoppRESTReqBody
  headers: HoppRESTHeader[]
  envs?: AggregateEnvironment[]
  // Embed-only codemirror scope — `envs` alone must keep workspace editors live
  scopedEnvs?: AggregateEnvironment[]
}>()

const emit = defineEmits<{
  (e: "change-tab", value: RESTOptionTabs): void
  (e: "update:headers", value: HoppRESTHeader[]): void
  (e: "update:body", value: HoppRESTReqBody): void
}>()

const headers = useVModel(props, "headers", emit)
const body = useVModel(props, "body", emit)

const pickBody = createBodyPicker()
function changeFormat(format: HoppRESTReqBody["contentType"]) {
  body.value = pickBody(toRaw(body.value), format)
}

const overridenContentType = computed(() =>
  pipe(
    headers.value,
    A.findLast((h) => h.key.toLowerCase() === "content-type" && h.active),
    O.map((h) => h.value),
    O.getOrElse(() => "")
  )
)

const contentTypeOverride = (tab: RESTOptionTabs) => {
  emit("change-tab", tab)
  if (!isContentTypeAlreadyExist()) {
    // TODO: Fix this

    headers.value.push({
      key: "Content-Type",
      value: "",
      active: true,
      description: "",
    })
  }
}

const isContentTypeAlreadyExist = () => {
  return pipe(
    headers.value,
    A.some((e) => e.key.toLowerCase() === "content-type")
  )
}

const mismatch = computed(() =>
  Boolean(overridenContentType.value && overridenContentType.value !== body.value.contentType)
)

const tabs = useService(WorkspaceTabsService)
const inspectionService = useService(InspectionService)

const tabResults = inspectionService.getResultViewFor(
  tabs.currentTabID.value,
  (result) => result.locations.type === "body-content-type-header"
)
</script>
