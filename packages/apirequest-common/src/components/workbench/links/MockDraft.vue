<template>
  <FormFrame
    wide
    :title="t('links.createMock')"
    @close="!busy && emit('close')"
  >
    <template #body>
      <p v-if="error" role="alert" class="mb-3 text-red-500">{{ error }}</p>
      <p v-if="loading">{{ t("state.loading") }}</p>
      <form
        v-else
        id="append-mock-rules"
        class="space-y-3"
        @submit.prevent="save"
      >
        <label class="block"
          >{{ t("links.server") }}
          <select v-model="server" class="block w-full" required>
            <option value="" disabled>{{ t("links.server") }}</option>
            <option v-for="s in servers" :key="s.id" :value="s.id">
              {{ s.name }} · {{ s.rules.length }}
            </option>
          </select>
        </label>
        <p class="text-xs text-secondary">{{ t("links.mockHint") }}</p>
        <div class="flex flex-wrap gap-4">
          <label v-for="row in rows" :key="row.rule.id">
            <input v-model="row.checked" type="checkbox" /> {{ row.rule.name }}
          </label>
        </div>
      </form>
    </template>
    <template #footer>
      <HoppButtonPrimary
        type="submit"
        form="append-mock-rules"
        :label="t('links.append') + ' · ' + chosen.length"
        :loading="busy"
        :disabled="busy || !chosen.length || !server"
      />
    </template>
  </FormFrame>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from "vue"
import { namedExamples } from "@apirequest/data"
import { useI18n } from "~/composables/i18n"
import { useRouter } from "vue-router"
import { queueRules, takeRules } from "~/helpers/mockServer/pending-rules"
import { mockRuleAPI, type RuleServer } from "~/helpers/mockServer/rules"
import {
  mockFromSample,
  sampleSource,
  type Sample,
} from "~/helpers/request-cases/conversions"
import FormFrame from "../FormFrame.vue"

const props = defineProps<{
  requestID: string
  sample: Sample
  example?: string
  responses: Record<string, Sample>
}>()
const emit = defineEmits<{ close: [] }>()
const t = useI18n(),
  router = useRouter()
const server = ref("")
const servers = ref<RuleServer[]>([])
const loading = ref(true),
  busy = ref(false),
  error = ref("")
async function prepare(sample: Sample, key?: string) {
  const rule = mockFromSample(
    sample,
    await sampleSource(props.requestID, sample, key)
  )
  return { checked: key === props.example, rule }
}
const rows = ref<Awaited<ReturnType<typeof prepare>>[]>([])
const chosen = computed(() => rows.value.filter((row) => row.checked))
onMounted(async () => {
  try {
    servers.value = (await mockRuleAPI<RuleServer[]>()).filter(
      (s) => s.kind === "collection"
    )
    if (!servers.value.length) throw new Error(t("links.noServer"))
    if (servers.value.length === 1) server.value = servers.value[0].id
    // 从调试响应创建时，也允许勾选同接口的已保存示例，沿用唯一的规则编辑器。
    const samples = await Promise.all(
      namedExamples(props.responses).map(([key, sample]) =>
        prepare(sample, key)
      )
    )
    rows.value =
      props.example === undefined
        ? [await prepare(props.sample), ...samples]
        : samples
  } catch (e) {
    error.value = String(e)
  } finally {
    loading.value = false
  }
})
async function save() {
  if (busy.value || !chosen.value.length || !server.value) return
  busy.value = true
  const id = server.value
  const token = queueRules(
    id,
    chosen.value.map((row) => row.rule)
  )
  try {
    const failure = await router.push({
      path: "/mock",
      query: { server: id, panel: "draft", token },
    })
    if (failure) takeRules(id, token)
    else emit("close")
  } catch (e) {
    takeRules(id, token)
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
</script>
