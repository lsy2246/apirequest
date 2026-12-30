<template>
  <div
    v-tippy="{ theme: 'tooltip', delay: [500, 20] }"
    :title="tabName"
    class="flex items-center truncate px-2"
    @dblclick="emit('open-rename-modal')"
    @contextmenu.prevent="options?.tippy?.show()"
    @click.middle="emit('close-tab')"
  >
    <component
      :is="IconGraphql"
      class="mr-2 h-4 w-4 text-accent"
      :class="{
        'border border-dashed border-primaryDark grayscale p-0.5 rounded-sm':
          isResponseExample,
      }"
    />
    <tippy
      ref="options"
      trigger="manual"
      interactive
      theme="popover"
      :on-shown="() => tippyActions!.focus()"
    >
      <span class="truncate">
        {{ tabName }}
      </span>
      <template #content="{ hide }">
        <div
          ref="tippyActions"
          class="flex flex-col focus:outline-none"
          tabindex="0"
          @keyup.r="renameAction?.$el.click()"
          @keyup.d="duplicateAction?.$el.click()"
          @keyup.s="shareRequestAction?.$el.click()"
          @keyup.w="closeAction?.$el.click()"
          @keyup.x="closeOthersAction?.$el.click()"
          @keyup.a.exact="closeAllAction?.$el.click()"
          @keyup.escape="hide()"
        >
          <HoppSmartItem
            v-if="!isResponseExample"
            ref="renameAction"
            :icon="IconFileEdit"
            :label="t('request.rename')"
            :shortcut="['R']"
            @click="
              () => {
                emit('open-rename-modal')
                hide()
              }
            "
          />
          <HoppSmartItem
            v-if="!isResponseExample"
            ref="duplicateAction"
            :icon="IconCopy"
            :label="t('tab.duplicate')"
            :shortcut="['D']"
            @click="
              () => {
                emit('duplicate-tab')
                hide()
              }
            "
          />
          <HoppSmartItem
            v-if="!isResponseExample"
            ref="shareRequestAction"
            :icon="IconShare2"
            :label="
              platform.localDesktop
                ? t('action.copy') + ' cURL'
                : t('tab.share_tab_request')
            "
            :shortcut="['S']"
            @click="
              () => {
                emit('share-tab-request')
                hide()
              }
            "
          />
          <HoppSmartItem
            v-if="isRemovable"
            ref="closeAction"
            :icon="IconXCircle"
            :label="t('tab.close')"
            :shortcut="['W']"
            @click="
              () => {
                emit('close-tab')
                hide()
              }
            "
          />
          <HoppSmartItem
            v-if="isRemovable"
            ref="closeOthersAction"
            :icon="IconXSquare"
            :label="t('tab.close_others')"
            :shortcut="['X']"
            @click="
              () => {
                emit('close-other-tabs')
                hide()
              }
            "
          />
          <HoppSmartItem
            v-if="isRemovable"
            ref="closeAllAction"
            :icon="IconCopyX"
            :label="t('tab.close_all')"
            :shortcut="['A']"
            @click="
              () => {
                hide()
                emit('close-all-tabs')
              }
            "
          />
        </div>
      </template>
    </tippy>
  </div>
</template>

<script setup lang="ts">
import { platform } from "~/platform"
import { computed, ref } from "vue"
import { TippyComponent } from "vue-tippy"
import { LATEST_RESPONSE_NAME } from "~/helpers/tab/saved-response"
import { useI18n } from "~/composables/i18n"
import IconGraphql from "~icons/hopp/graphql"
import IconXCircle from "~icons/lucide/x-circle"
import IconCopyX from "~icons/lucide/copy-x"
import IconXSquare from "~icons/lucide/x-square"
import IconFileEdit from "~icons/lucide/file-edit"
import IconCopy from "~icons/lucide/copy"
import IconShare2 from "~icons/lucide/share-2"
import { HoppTab } from "~/services/tab"
import {
  HoppGQLRequestDocument,
  HoppSavedGQLExampleDocument,
} from "~/helpers/tab/document"

const t = useI18n()

const props = defineProps<{
  tab: HoppTab<HoppGQLRequestDocument | HoppSavedGQLExampleDocument>
  isRemovable: boolean
}>()

const isResponseExample = computed(
  () => props.tab.document.type === "gql-example-response"
)

const tabName = computed(() => {
  if (props.tab.document.type === "gql-example-response") {
    const name = props.tab.document.response?.name
    return name === LATEST_RESPONSE_NAME
      ? t("response.latest")
      : name || t("ui_detail.untitled")
  }
  if (props.tab.document.type === "gql-request") {
    return !props.tab.document.saveContext &&
      props.tab.document.request?.name === "Untitled"
      ? t("ui_detail.untitled")
      : props.tab.document.request?.name || t("ui_detail.untitled")
  }
  return t("ui_detail.untitled")
})

const emit = defineEmits<{
  (event: "open-rename-modal"): void
  (event: "close-tab"): void
  (event: "close-other-tabs"): void
  (event: "close-all-tabs"): void
  (event: "duplicate-tab"): void
  (event: "share-tab-request"): void
}>()

const tippyActions = ref<HTMLDivElement | null>(null)
const options = ref<TippyComponent | null>(null)

const renameAction = ref<{ $el: HTMLElement } | null>(null)
const shareRequestAction = ref<{ $el: HTMLElement } | null>(null)
const closeAction = ref<{ $el: HTMLElement } | null>(null)
const closeAllAction = ref<{ $el: HTMLElement } | null>(null)
const closeOthersAction = ref<{ $el: HTMLElement } | null>(null)
const duplicateAction = ref<{ $el: HTMLElement } | null>(null)
</script>
