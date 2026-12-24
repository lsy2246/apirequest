<template>
  <HoppSmartModal
    dialog
    :title="
      t(
        publication
          ? 'workbench_publications.settings'
          : 'workbench_publications.new'
      )
    "
    @close="close"
  >
    <template #body>
      <form
        id="documentation-publication-form"
        class="space-y-4"
        @submit.prevent="save"
      >
        <fieldset :disabled="saving" class="space-y-4">
          <label class="block space-y-1">
            <span>{{ t("workbench_publications.title") }}</span>
            <input
              v-model="title"
              required
              class="w-full rounded border border-divider bg-primary px-3 py-2 text-secondaryDark"
            />
          </label>
          <section v-if="webPublication" class="min-w-0 space-y-2">
            <label for="publication-slug" class="block">发布地址</label>
            <div class="flex min-w-0 items-center overflow-hidden rounded border border-divider bg-primary focus-within:border-accent">
              <span class="shrink-0 border-r border-divider bg-primaryLight px-3 py-2 font-mono text-secondaryLight">/view/</span>
              <input
                id="publication-slug"
                v-model.trim="slug"
                class="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-secondaryDark outline-none"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                :placeholder="previous ? '输入地址名称' : '例如 a，留空自动生成'"
                :aria-invalid="!validAddress"
                aria-describedby="publication-address-help"
                @input="saveError = ''"
              />
            </div>
            <p id="publication-address-help" class="text-xs" :class="validAddress ? 'text-secondaryLight' : 'text-red-500'">
              可用英文字母、数字、短横线和下划线，最多 64 个字符。域名使用站点设置。
            </p>
            <div v-if="validAddress && slug" class="space-y-1 rounded bg-primaryLight px-3 py-2 text-xs">
              <div v-for="suffix in ['', '.json']" :key="suffix" class="flex items-baseline gap-2">
                <span class="w-10 shrink-0 text-secondaryLight">{{ suffix ? 'JSON' : 'HTML' }}</span>
                <code class="min-w-0 select-all break-all text-secondaryDark">{{ addressBase + slug + suffix }}</code>
              </div>
            </div>
            <p v-if="previous && slugChanged && validAddress" class="text-xs text-amber-600">
              保存后旧链接将失效，请同步更新已分享的链接和订阅地址。
            </p>
          </section>
          <section v-if="!previous || previous.options" class="space-y-2">
            <h3 class="font-medium">分享与通知</h3>
            <PublicationOptions ref="options" :initial="previous?.options" />
          </section>
          <p v-if="!scope.folders.length" class="text-secondaryLight">
            {{ t("workbench.no_collections") }}
          </p>
          <div v-else class="space-y-2">
            <p class="text-xs text-secondaryLight">{{ t("workbench_publications.follow_folders") }}</p>
            <PublicationScope
              :model-value="selected"
              :catalog="scope"
              @update:model-value="selected = $event"
            />
          </div>
          <PublicationVariables
            v-model="environmentID"
            :variables="variables"
            :overrides="overrides"
            :loading="loadingVariables"
            :failed="variablesFailed"
            @override="changeOverride"
            @retry="retry++"
          />
          <p class="text-xs text-secondary">{{ t("draft.notice") }}</p>
        </fieldset>
        <p v-if="saveError" role="alert" class="text-red-500">
          {{ saveError }}
        </p>
      </form>
    </template>
    <template #footer>
      <HoppButtonSecondary
        :label="t('action.cancel')"
        :disabled="saving"
        @click="close"
      />
      <HoppButtonPrimary
        type="submit"
        form="documentation-publication-form"
        :label="t(publication ? 'action.save' : 'documentation.publish.button')"
        :disabled="saving || !canSave"
        :loading="saving"
      />
    </template>
  </HoppSmartModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue"
import {
  publicationRequests,
  resolveSelection,
  publicationSlug,
  type PublicationDetails,
  type PublicationFolder,
  type PublicationVariable,
  type PublicationOptions as Options,
} from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import { platform } from "~/platform"
import PublicationOptions from "./PublicationOptions.vue"
import PublicationVariables from "./PublicationVariables.vue"
import PublicationScope from "./PublicationScope.vue"

const props = defineProps<{
  scope: PublicationFolder
  publication?: PublicationDetails
}>()
const emit = defineEmits<{
  close: []
  saved: [PublicationDetails]
  optionsSaved: [Options]
}>()
const t = useI18n()
const previous = props.publication
const options = ref<InstanceType<typeof PublicationOptions>>()
const requests = publicationRequests(props.scope)
const title = ref(previous?.title ?? "")
const webPublication = !import.meta.env.VITE_WORKBENCH_NATIVE && !platform.localDesktop
const initialSlug = webPublication ? previous?.url.split("/view/").pop()?.split("/")[0] ?? "" : ""
const slug = ref(initialSlug)
const slugChanged = computed(() => slug.value !== initialSlug)
const validAddress = computed(() =>
  !webPublication || (!previous && !slug.value) || publicationSlug.safeParse(slug.value).success
)
const addressBase = ref(previous?.url.slice(0, previous.url.lastIndexOf("/") + 1) ?? "/view/")
// 使用站点配置预览外部发布地址。获取失败时仅显示相对路径，不猜测外部域名。
if (webPublication && !previous) {
  void workbenchMcpAPI<{ siteURL: string }>("site-settings")
    .then(({siteURL}) => { addressBase.value = siteURL.replace(/\/+$/, "") + "/view/" })
    .catch(() => {})
}
const publishedIDs = new Set(resolveSelection(
  props.scope.folders,
  previous?.requests.map(({ id }) => id) ?? [],
  { folderIDs: previous?.followFolderIDs ?? [], requestIDs: [] }
).selectedRequestIDs)
const initialSelection = new Set(
  requests.filter(({ id }) => publishedIDs.has(id)).map(({ id }) => id)
)
const selected = shallowRef(initialSelection)
const environmentID = ref(previous?.environmentID ?? null)
const variables = shallowRef<PublicationVariable[]>([])
const original = new Map((previous?.variableSettings ?? []).map(({ key, value }) => [key, value]))
const overrides = ref(new Map(original))
const retry = ref(0)
const loadingVariables = ref(false)
const variablesFailed = ref(false)
function changeOverride(key: string, value: string) {
  if (value) overrides.value.set(key, value)
  else overrides.value.delete(key)
}

// 快速勾选目录时合并读取。切换环境或关闭弹窗后，迟到的旧结果不能覆盖当前变量列表。
watch([selected, environmentID, retry], ([ids, environment], _, onCleanup) => {
  variables.value = []
  variablesFailed.value = false
  loadingVariables.value = !!ids.size
  if (!ids.size) return
  const controller = new AbortController()
  const timer = setTimeout(async () => {
    try {
      const rows = await workbenchMcpAPI<PublicationVariable[]>(
        "publications/variables", { requestIDs: [...ids], environmentID: environment }, controller.signal
      )
      if (!controller.signal.aborted) variables.value = rows
    } catch {
      if (!controller.signal.aborted) variablesFailed.value = true
    } finally {
      if (!controller.signal.aborted) loadingVariables.value = false
    }
  }, 180)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
}, { immediate: true })

const saving = ref(false)
const saveError = ref("")
const samePublication = computed(
  () =>
    environmentID.value === (previous?.environmentID ?? null) &&
    overrides.value.size === original.size &&
    [...overrides.value].every(([key, value]) => original.get(key) === value) &&
    title.value.trim() === previous?.title &&
    selected.value.size === initialSelection.size &&
    [...selected.value].every((id) => initialSelection.has(id))
)
const canSave = computed(
  () =>
    !loadingVariables.value && !variablesFailed.value &&
    validAddress.value &&
    !!title.value.trim() &&
    (selected.value.size > 0 || (!!previous?.options && samePublication.value))
)
const input = computed(() => ({
  title: title.value.trim(),
  requestIDs: [...selected.value],
  environmentID: environmentID.value,
  variableSettings: variables.value.flatMap(({ key }) => {
    const value = overrides.value.get(key)
    return value ? [{ key, value }] : []
  }),
}))
let disposed = false

function close() {
  if (!saving.value) emit("close")
}

onBeforeUnmount(() => {
  disposed = true
})

async function save() {
  if (saving.value || !canSave.value) return
  saving.value = true
  saveError.value = ""
  try {
    const path = props.publication
      ? `publications/${encodeURIComponent(props.publication.id)}`
      : "publications"
    const settings = await options.value?.readChanges()
    if (previous?.options && samePublication.value && slugChanged.value) {
      const next = settings ?? previous.options
      const result = await workbenchMcpAPI<{ url: string }>(path + "/options", {
        ...next, slug: slug.value,
      })
      if (!disposed) emit("saved", { ...previous, url: result.url, options: next })
      return
    }
    if (samePublication.value && settings) {
      await workbenchMcpAPI(`${path}/options`, settings)
      if (!disposed) emit("optionsSaved", settings)
      return
    }
    if (!selected.value.size) {
      if (!disposed) emit("close")
      return
    }
    const saved = await workbenchMcpAPI<PublicationDetails>(path, {
      ...(settings ? { options: settings } : {}),
      ...input.value,
      ...(slugChanged.value ? { slug: slug.value } : {}),
    })
    if (!disposed) emit("saved", saved)
  } catch (cause) {
    if (!disposed)
      saveError.value =
        cause instanceof Error
          ? cause.message
          : t("documentation.publish.publish_error")
  } finally {
    saving.value = false
  }
}
</script>
