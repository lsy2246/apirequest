<template>
  <WorkbenchPage>
    <div class="min-w-0">
      <header class="workbench-page-header">
        <div>
          <h1 class="text-xl font-semibold text-secondaryDark">
            {{ t("workbench_mcp.title") }}
          </h1>
          <p class="mt-2 text-secondaryLight">
            {{ t("workbench_mcp.description") }}
          </p>
        </div>
      </header>
      <nav
        class="mb-3 flex flex-wrap gap-1 border-b border-divider"
        :aria-label="t('workbench_mcp.title')"
      >
        <button
          v-for="tab in views"
          :key="tab.id"
          type="button"
          :aria-pressed="view === tab.id"
          class="flex items-center gap-2 border-b-2 px-3 py-2 font-medium"
          :class="
            view === tab.id
              ? 'border-accent text-secondaryDark'
              : 'border-transparent text-secondaryLight hover:text-secondaryDark'
          "
          @pointerenter="prepareView(tab.id)"
          @focus="prepareView(tab.id)"
          @click="view = tab.id"
        >
          {{ t(tab.label) }}
          <span
            v-if="tab.id === 'pending' && pendingCount"
            class="rounded bg-primary px-2 py-0.5 text-tiny text-accent"
          >
            {{ pendingCount }}
          </span>
        </button>
      </nav>
      <div
        v-if="error"
        role="alert"
        class="mb-4 rounded border border-red-300 p-3 text-red-500"
      >
        {{ error }}
        <HoppButtonSecondary
          v-if="!loaded"
          :label="t('action.retry')"
          outline
          @click="refreshState"
        />
      </div>
      <section
        v-if="view === 'connect'"
        class="mb-4 rounded-lg border border-divider bg-primary px-4 py-3"
      >
        <div class="flex flex-wrap items-center gap-x-5 gap-y-2" :aria-busy="!loaded">
          <span class="mr-auto flex items-center gap-2 text-secondaryLight">
            <span
              class="h-2 w-2 rounded-full"
              :class="loaded && enabled ? 'bg-green-500' : 'bg-dividerDark'"
              aria-hidden="true"
            />
            {{
              loading
                ? t("state.loading")
                : !loaded
                  ? t("workbench.load_failed")
                  : t(
                      enabled
                        ? "workbench_mcp.enabled"
                        : "workbench_mcp.disabled"
                    )
            }}
          </span>
          <WorkbenchToggle
            v-if="loaded"
            :on="approvalRequired"
            :disabled="busy || !loaded"
            @change="
              approvalRequired
                ? (confirmDirect = true)
                : setApprovalPolicy(true)
            "
          >
            {{ t("workbench_mcp.require_approval") }}
          </WorkbenchToggle>
        </div>
        <p v-if="loaded && !approvalRequired" class="mt-2 text-tiny text-secondaryLight">
          {{ t("workbench_mcp.direct_notice") }}
        </p>
        <div class="mt-3 border-t border-dividerLight pt-3">
          <div class="flex items-center justify-between gap-3">
            <h2 class="font-medium text-secondaryDark">{{ t("workbench_mcp.tokens") }}</h2>
            <HoppButtonPrimary
              :label="t('workbench_mcp.new_token')"
              :disabled="busy || !loaded"
              @click="openTokenForm"
            />
          </div>
          <p v-if="loaded && !tokens.length" class="mt-3 text-secondaryLight">
            {{ t("workbench_mcp.no_tokens") }}
          </p>
          <ul v-else-if="tokens.length" class="mt-2 divide-y divide-dividerLight">
            <li
              v-for="{ token, groups, summary } in tokenRows"
              :key="token.id"
              class="flex items-start justify-between gap-3 py-3"
            >
              <div class="min-w-0 flex-1">
                <h3 class="break-words font-medium text-secondaryDark">{{ token.name }}</h3>
                <p v-if="token.permissions.length === 1" class="mt-1 text-tiny text-secondaryLight">
                  {{ resourceLabel(token.permissions[0].resource) }} ·
                  {{ accessLabel(token.permissions[0].access) }}
                </p>
                <details v-else-if="groups.length" class="group mt-1">
                  <summary class="inline-flex cursor-pointer list-none items-center gap-1.5 rounded text-tiny text-secondaryLight hover:text-secondaryDark [&::-webkit-details-marker]:hidden">
                    <IconChevronRight aria-hidden="true" class="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90" />
                    {{ summary }}
                  </summary>
                  <dl class="mt-3 space-y-2 rounded border border-dividerLight px-3 py-2 text-tiny">
                    <div v-for="group in groups" :key="group.access" class="space-y-1">
                      <dt class="font-medium text-secondaryDark">{{ accessLabel(group.access) }}</dt>
                      <dd>
                        <ul class="flex flex-wrap gap-x-3 gap-y-1 text-secondaryLight">
                          <li v-for="grant in group.grants" :key="grant.resource">
                            {{ resourceLabel(grant.resource) }}
                          </li>
                        </ul>
                      </dd>
                    </div>
                  </dl>
                </details>
              </div>
              <div class="flex shrink-0 flex-wrap justify-end gap-2">
                <HoppButtonSecondary
                  v-if="token.copyable"
                  :label="t('workbench_mcp.copy_json')"
                  :disabled="busy || copyingTokens.has(token.id)"
                  outline
                  @click="copyToken(token)"
                />
                <HoppButtonSecondary
                  :label="t('action.delete')"
                  :disabled="busy"
                  outline
                  @click="tokenToDelete = token"
                />
              </div>
            </li>
          </ul>
        </div>
      </section>
      <section
        v-if="view === 'pending' || view === 'changes'"
        class="rounded-lg border border-divider bg-primary"
      >
        <div
          class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
        >
          <h2 class="flex items-center gap-2 font-semibold text-secondaryDark">
            {{
              t(
                view === "pending"
                  ? "workbench_mcp.pending_tab"
                  : "workbench_mcp.changes_tab"
              )
            }}
          </h2>
          <HoppButtonPrimary
            v-if="
              view === 'pending' && (visibleProposals.length || batchProgress)
            "
            :label="
              batchProgress
                ? t('workbench_mcp.approving_batch', batchProgress)
                : t(
                    pendingCount > visibleProposals.length || nextCursor
                      ? 'workbench_mcp.approve_loaded'
                      : 'workbench_mcp.approve_all',
                    { count: visibleProposals.length }
                  )
            "
            :disabled="busy || listLoading || !!listError"
            :loading="!!batchProgress"
            @click="approveAll"
          />
        </div>
        <p
          v-if="view === 'pending' && batchResult"
          role="status"
          class="px-4 pb-3 text-tiny text-secondary"
        >
          {{ t("workbench_mcp.batch_result", batchResult) }}
        </p>
        <WorkbenchState
          v-if="!currentList.loaded && !listError"
          kind="loading"
          :title="t('state.loading')"
        />
        <WorkbenchState
          v-else-if="listError && !currentList.loaded"
          kind="error"
          :title="t('workbench.load_failed')"
          :description="t('workbench.load_failed_description')"
          :detail="listError"
        >
          <HoppButtonSecondary
            :label="t('action.retry')"
            outline
            @click="refreshList()"
          />
        </WorkbenchState>
        <p v-if="listError && currentList.loaded" role="alert" class="px-4 pb-3 text-red-500">
          {{ t("workbench.refresh_failed") }} · {{ listError }}
        </p>
        <WorkbenchState
          v-if="currentList.loaded && !visibleProposals.length"
          :title="
            t(
              view === 'pending'
                ? 'workbench_mcp.no_pending'
                : 'workbench_mcp.no_changes'
            )
          "
        />
        <div
          v-else-if="currentList.loaded"
          ref="proposalListElement"
          tabindex="0"
          :aria-label="t('workbench_mcp.proposals')"
          class="max-h-[min(55vh,32rem)] divide-y divide-divider overflow-y-auto overscroll-contain border-t border-divider"
        >
          <details
            v-for="proposal in visibleProposals"
            :key="proposal.id"
            name="workbench-proposal"
            class="group"
            @toggle="togglePreview(proposal.id, $event)"
          >
            <summary
              class="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-primaryLight"
            >
              <IconChevronRight
                aria-hidden="true"
                class="h-4 w-4 shrink-0 text-secondaryLight transition group-open:rotate-90"
              />
              <div class="min-w-0 flex-1">
                <h3 class="font-medium text-secondaryDark">
                  {{
                    t(`workbench_mcp.operations.${proposal.change.operation}`)
                  }}
                  ·
                  {{ t(`workbench_mcp.entities.${proposal.change.entity}`) }}
                </h3>
                <p class="truncate text-tiny text-secondaryLight">
                  {{ proposal.change.reason }}
                </p>
                <p v-if="proposal.tokenName" class="truncate text-tiny text-secondaryLight">
                  {{ t("workbench_mcp.token_source", { name: proposal.tokenName }) }}
                </p>
              </div>
              <span
                class="shrink-0 rounded bg-primaryLight px-2 py-1 text-tiny"
                :class="operationStatusClass(proposal.status)"
              >
                {{ t(`workbench_mcp.statuses.${proposal.status}`) }}
              </span>
              <span
                v-if="proposal.automatic"
                class="shrink-0 text-tiny text-secondaryLight"
              >
                {{ t("workbench_mcp.automatic") }}
              </span>
            </summary>
            <div
              v-if="openProposalID === proposal.id"
              class="border-t border-dividerLight px-4 py-3"
            >
              <WorkbenchState
                v-if="detailError"
                kind="error"
                :title="t('workbench.load_failed')"
                :detail="detailError"
              >
                <HoppButtonSecondary
                  :label="t('action.retry')"
                  outline
                  @click="loadDetail(proposal.id)"
                />
              </WorkbenchState>
              <WorkbenchState
                v-else-if="!proposalDetail"
                kind="loading"
                :title="t('state.loading')"
              />
              <template v-else>
                <p class="whitespace-pre-wrap break-words">
                  {{ proposalDetail.change.reason }}
                </p>
                <p class="mt-1 break-all text-tiny text-secondaryLight">
                  {{ proposal.id }}
                </p>
                <p
                  v-if="
                    proposal.change.entity === 'documentation' &&
                    proposal.change.operation !== 'delete'
                  "
                  class="mt-3 text-amber-600"
                >
                  {{ t("workbench_mcp.publish_notice") }}
                </p>
                <p
                  v-if="proposal.change.operation === 'delete'"
                  class="mt-3 text-red-500"
                >
                  {{ t("workbench_mcp.delete_notice") }}
                </p>
                <p
                  v-if="proposalDetail.changedFields?.length"
                  class="mt-3 break-all text-tiny text-secondaryLight"
                >
                  {{ t("workbench_mcp.changed_fields") }} ·
                  {{ proposalDetail.changedFields.join(", ") }}
                </p>
                <div class="mt-3 grid gap-3 lg:grid-cols-2">
                  <div class="min-w-0">
                    <h4 class="mb-2 text-secondaryLight">
                      {{ t("workbench_mcp.before") }}
                    </h4>
                    <pre
                      class="max-h-48 overflow-auto rounded bg-primaryLight p-3 text-tiny"
                      >{{
                        JSON.stringify(proposalDetail.before, null, 2)
                      }}</pre>
                  </div>
                  <div class="min-w-0">
                    <h4 class="mb-2 text-secondaryLight">
                      {{ t("workbench_mcp.after") }}
                    </h4>
                    <pre
                      class="max-h-48 overflow-auto rounded bg-primaryLight p-3 text-tiny"
                      >{{ JSON.stringify(proposalDetail.after, null, 2) }}</pre>
                  </div>
                </div>
                <p v-if="proposalDetail.error" class="mt-3 text-red-500">
                  {{ proposalDetail.error }}
                </p>
                <div
                  v-if="proposalDetail.status === 'pending'"
                  class="mt-3 flex flex-wrap gap-2"
                >
                  <HoppButtonPrimary
                    :label="t('workbench_mcp.approve')"
                    :disabled="busy"
                    @click="decide(proposal.id, true)"
                  />
                  <HoppButtonSecondary
                    :label="t('workbench_mcp.reject')"
                    :disabled="busy"
                    outline
                    @click="decide(proposal.id, false)"
                  />
                </div>
              </template>
            </div>
          </details>
        </div>
        <div
          v-if="view === 'pending' && nextCursor && !listError"
          class="border-t border-divider px-4 py-2"
        >
          <HoppButtonSecondary
            :label="t('workbench_mcp.load_more')"
            :loading="listLoading"
            :disabled="busy || listLoading"
            @click="refreshList(true)"
          />
        </div>
        <div
          v-if="view === 'changes' && currentList.loaded"
          class="flex items-center justify-end gap-3 border-t border-divider px-4 py-2"
          data-testid="changes-pagination"
        >
          <HoppButtonSecondary
            :label="t('workbench.previous_page')"
            :disabled="busy || listLoading || changesPage === 0"
            outline
            @click="refreshList(false, 'changes', changesPage - 1)"
          />
          <span aria-live="polite">{{ t("workbench_mcp.page_number", { page: changesPage + 1 }) }}</span>
          <HoppButtonSecondary
            :label="t('workbench.next_page')"
            :disabled="busy || listLoading || !nextCursor"
            outline
            @click="refreshList(false, 'changes', changesPage + 1)"
          />
        </div>
      </section>
      <div v-show="view === 'configs'">
        <WorkbenchSelect
          v-model="planKind"
          :label="t('workbench_mcp.saved_plans')"
          :options="
            planKinds.map((value) => ({
              value,
              label: t(`workbench_mcp.entities.${value}`),
            }))
          "
          class="mb-3 w-56 max-w-full"
        />
        <!-- Prepare the list behind the tab and retain its live subscription. -->
        <KeepAlive>
          <WorkbenchSavedPlans
            :key="planKind"
            :kind="planKind"
            :initial-data="planKind === 'automation' ? initialState?.plans : undefined"
            :load-initial-data="loadInitialPlans.bind(null, planKind)"
            class="max-h-[min(55vh,32rem)] overflow-y-auto overscroll-contain"
            hide-heading
          />
        </KeepAlive>
      </div>
      <HoppSmartConfirmModal
        :show="confirmDirect"
        :title="t('workbench_mcp.direct_notice')"
        @hide-modal="confirmDirect = false"
        @resolve="setApprovalPolicy(false)"
      />
      <HoppSmartModal
        v-if="showTokenForm"
        dialog
        :title="t('workbench_mcp.new_token')"
        @close="closeTokenForm"
      >
        <template #body>
          <form id="mcp-token-form" class="space-y-4" @submit.prevent="createToken">
            <label class="block space-y-1">
              <span>{{ t("workbench_mcp.token_name") }}</span>
              <input
                v-model.trim="tokenName"
                required
                maxlength="100"
                class="w-full rounded border border-divider bg-primary px-3 py-2 text-secondaryDark"
              />
            </label>
            <fieldset :disabled="busy" class="space-y-2">
              <legend class="mb-2 font-medium">{{ t("workbench_mcp.token_permissions") }}</legend>
              <div class="flex flex-wrap items-center gap-2">
                <input
                  v-model="resourceSearch"
                  type="search"
                  :aria-label="t('workbench_mcp.search_resources')"
                  :placeholder="t('workbench_mcp.search_resources')"
                  class="w-full min-w-0 flex-1 rounded border border-divider bg-primary px-3 py-2 text-secondaryDark"
                />
                <HoppButtonSecondary
                  :label="t('workbench_mcp.all_read')"
                  :disabled="!availableResources.length"
                  outline
                  @click="selectAll('read')"
                />
                <HoppButtonSecondary
                  :label="t('workbench_mcp.all_write')"
                  :disabled="!availableResources.length"
                  outline
                  @click="selectAll('write')"
                />
                <HoppButtonSecondary
                  :label="t('workbench_mcp.clear_permissions')"
                  :disabled="!tokenPermissions.length"
                  outline
                  @click="grants = {}"
                />
              </div>
              <ul class="max-h-[min(42vh,22rem)] divide-y divide-dividerLight overflow-y-auto rounded border border-dividerLight">
                <li v-for="resource in matchingResources" :key="resource" class="flex min-h-10 flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                  <label class="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      :checked="!!grants[resource]"
                      class="h-4 w-4 shrink-0 accent-[var(--accent-color)]"
                      @change="toggleGrant(resource)"
                    />
                    <span>{{ resourceLabel(resource) }}</span>
                  </label>
                  <div v-if="grants[resource]" class="flex shrink-0 items-center gap-1">
                    <template v-if="canGrantWrite(resource)">
                      <button
                        v-for="access in permissionOptions"
                        :key="access"
                        type="button"
                        :aria-label="`${resourceLabel(resource)} · ${accessLabel(access)}`"
                        :aria-pressed="grants[resource] === access"
                        class="rounded px-2 py-1 text-tiny hover:bg-primaryLight"
                        :class="grants[resource] === access ? 'bg-primaryLight font-medium text-accent' : 'text-secondaryLight'"
                        @click="grants[resource] = access"
                      >
                        {{ accessLabel(access) }}
                      </button>
                    </template>
                    <span v-else class="px-2 text-tiny text-secondaryLight">{{ accessLabel("read") }}</span>
                  </div>
                </li>
                <li v-if="!matchingResources.length" class="px-3 py-2 text-secondaryLight">
                  {{ t("error.no_results_found") }}
                </li>
              </ul>
            </fieldset>
            <p v-if="tokenError" role="alert" class="text-red-500">{{ tokenError }}</p>
          </form>
        </template>
        <template #footer>
          <HoppButtonSecondary :label="t('action.cancel')" :disabled="busy" @click="closeTokenForm" />
          <HoppButtonPrimary
            type="submit"
            form="mcp-token-form"
            :label="t('workbench_mcp.create_token')"
            :disabled="busy || !tokenName || !tokenPermissions.length"
            :loading="busy"
          />
        </template>
      </HoppSmartModal>
      <HoppSmartConfirmModal
        :show="!!tokenToDelete"
        :title="t('workbench_mcp.delete_token_confirm', { name: tokenToDelete?.name })"
        @hide-modal="tokenToDelete = undefined"
        @resolve="deleteToken"
      />
    </div>
  </WorkbenchPage>
</template>
<script setup lang="ts">
import {
  isMcpResource,
  mcpResourceOperations,
  type McpPermission,
  type McpTokenSummary,
} from "@apirequest/data"
import { operationStatusClass } from "~/helpers/ui-states"
import WorkbenchToggle from "~/components/workbench/Toggle.vue"
import {
  provideWorkbenchLive,
  useWorkbenchLiveQuery,
} from "~/composables/workbenchLive"
import WorkbenchPage from "~/components/workbench/Page.vue"
import WorkbenchState from "~/components/workbench/State.vue"
import WorkbenchSelect from "~/components/workbench/Select.vue"
import WorkbenchLoadingRows from "~/components/workbench/LoadingRows.vue"
import { computed, defineAsyncComponent, onBeforeUnmount, reactive, ref, watch } from "vue"
import { useRoute } from "vue-router"
import { useI18n } from "~/composables/i18n"
import { platform } from "~/platform"
import { useClipboard } from "~/composables/clipboard"
import { loadAIAccessPageData, takeWorkbenchPageData, type AIAccessState } from "~/helpers/workbench-page-data"
import {
  workbenchMcpAPI,
  type McpProposal,
  type McpProposalPage,
  type McpProposalSummary,
} from "~/helpers/workbench-mcp"
import IconChevronRight from "~icons/lucide/chevron-right"
const WorkbenchSavedPlans = defineAsyncComponent({
  loader: () => import("~/components/workbench/SavedPlans.vue")
    .then(({ default: component }) => component),
  loadingComponent: WorkbenchLoadingRows,
  delay: 0,
})
const { copy: copyToClipboard } = useClipboard()
const live = provideWorkbenchLive()
const t = useI18n()
const views = [
  { id: "connect", label: "workbench_mcp.connection" },
  { id: "pending", label: "workbench_mcp.pending_tab" },
  { id: "changes", label: "workbench_mcp.changes_tab" },
  { id: "configs", label: "workbench_mcp.saved_plans" },
] as const
const planKinds = ["automation", "load_test", "websocket"] as const
const planKind = ref<(typeof planKinds)[number]>("automation")
const route = useRoute()
const initialState = takeWorkbenchPageData("/ai-access")
const initialRequest = initialState || platform.localDesktop ? undefined : loadAIAccessPageData(route.query)
// Each panel reports preparation failures through its existing retry UI.
void initialRequest?.catch(() => {})
let preparedState = initialRequest
type PlanKind = (typeof planKinds)[number]
let initialPlansRequest = route.query.tab === "configs"
  ? initialRequest?.then((data) => data?.plans)
  : undefined
void initialPlansRequest?.catch(() => {})

function loadInitialPlans(kind: PlanKind) {
  if (kind !== "automation") return Promise.resolve(undefined)
  const request = initialPlansRequest
  initialPlansRequest = undefined
  return request ?? Promise.resolve(undefined)
}
const view = ref(views.find(({ id }) => id === route.query.tab)?.id ?? "connect")
watch(() => route.query.tab, (tab) => {
  if (route.path !== "/ai-access") return
  view.value = views.find(({ id }) => id === tab)?.id ?? "connect"
})
const approvalRequired = ref(initialState?.approvalRequired !== false)
const confirmDirect = ref(false)
const enabled = ref(initialState?.enabled ?? false),
  busy = ref(false),
  loading = ref(!initialState),
  loaded = ref(!!initialState),
  error = ref("")
const guide = ref(initialState?.guide)
const tokens = ref<McpTokenSummary[]>(initialState?.tokens ?? [])
const availableResources = computed(() => guide.value?.entities ?? [])
const resourceLabel = (resource: string) => t(`workbench_mcp.entities.${resource}`)
const accessLabel = (access: McpPermission["access"]) => t(`workbench_mcp.permission_${access}`)
const canGrantWrite = (resource: string) =>
  !isMcpResource(resource) || mcpResourceOperations[resource].length > 0
const showTokenForm = ref(false)
const tokenName = ref("")
const grants = ref<Partial<Record<string, McpPermission["access"]>>>({})
const resourceSearch = ref("")
const permissionOptions = ["read", "write"] as const
const tokenRows = computed(() => tokens.value.map((token) => {
  const groups = permissionOptions.map((access) => ({
    access,
    grants: token.permissions.filter((grant) => grant.access === access),
  })).filter(({ grants }) => grants.length)
  const summary = groups.map(({ access, grants }) =>
    t(`workbench_mcp.permission_${access}_count`, { count: grants.length })
  ).join(" · ")
  return { token, groups, summary }
}))
const matchingResources = computed(() => {
  const query = resourceSearch.value.trim().toLocaleLowerCase()
  return availableResources.value.filter((resource) =>
    resourceLabel(resource).toLocaleLowerCase().includes(query)
  )
})
const tokenPermissions = computed(() => availableResources.value.flatMap((resource) => {
  const access = grants.value[resource]
  return access ? [{ resource, access }] : []
}))
const tokenError = ref("")
const tokenToDelete = ref<McpTokenSummary>()
const copyingTokens = reactive(new Set<string>())
let copyQueue = Promise.resolve()
function toggleGrant(resource: string) {
  if (grants.value[resource]) delete grants.value[resource]
  else grants.value[resource] = "read"
}
function selectAll(access: McpPermission["access"]) {
  grants.value = Object.fromEntries(
    availableResources.value.map((resource) => [
      resource,
      access === "write" && canGrantWrite(resource) ? "write" : "read",
    ])
  )
}
function openTokenForm() {
  tokenName.value = ""
  grants.value = {}
  resourceSearch.value = ""
  tokenError.value = ""
  showTokenForm.value = true
}
function closeTokenForm() {
  if (!busy.value) showTokenForm.value = false
}
const pendingCount = ref(initialState?.pendingCount ?? 0)
const initialProposals = initialState?.proposals?.view === view.value ? initialState.proposals.page : undefined
type ProposalView = "pending" | "changes"
const proposalLists = reactive({
  pending: {
    items: [] as McpProposalSummary[],
    nextCursor: null as string | null,
    loaded: false,
    loading: false,
    error: "",
  },
  changes: {
    items: [] as McpProposalSummary[],
    nextCursor: null as string | null,
    loaded: false,
    loading: false,
    error: "",
  },
})
if (initialState?.proposals) {
  const { view, page } = initialState.proposals
  Object.assign(proposalLists[view], page, { loaded: true })
}
const currentList = computed(() => proposalLists[view.value === "changes" ? "changes" : "pending"])
const visibleProposals = computed(() => currentList.value.items)
const nextCursor = computed(() => currentList.value.nextCursor)
const listLoading = computed(() => currentList.value.loading)
const listError = computed(() => currentList.value.error)
const listRequests = new Map<ProposalView, Promise<void>>()
const listSequences = { pending: 0, changes: 0 }
const changesPage = ref(0)
const changesCursors: (string | undefined)[] = [undefined]
const proposalListElement = ref<HTMLElement>()
const preparedLists = new Map<ProposalView, Promise<McpProposalPage | undefined>>()
if (initialRequest && (view.value === "pending" || view.value === "changes")) {
  const tab = view.value
  const request = initialRequest.then((data) => data?.proposals?.view === tab ? data.proposals.page : undefined)
  void request.catch(() => {})
  preparedLists.set(tab, request)
}
const openProposalID = ref<string>()
const proposalDetail = ref<McpProposal>()
const detailError = ref("")
const batchProgress = ref<{ done: number; total: number }>()
const batchResult = ref<{ applied: number; unconfirmed: number }>()
const controller = new AbortController()
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let alive = true
let stateRequest: Promise<void> | undefined
let refreshSequence = 0
let detailSequence = 0

function closeDetail() {
  detailSequence++
  openProposalID.value = undefined
  proposalDetail.value = undefined
  detailError.value = ""
}

async function loadDetail(id: string) {
  const sequence = ++detailSequence
  openProposalID.value = id
  proposalDetail.value = undefined
  detailError.value = ""
  try {
    const result = await workbenchMcpAPI<McpProposal>(
      `proposals/${encodeURIComponent(id)}`,
      undefined,
      controller.signal
    )
    if (alive && sequence === detailSequence) proposalDetail.value = result
  } catch (e) {
    if (alive && sequence === detailSequence)
      detailError.value = (e as Error).message
  }
}

function togglePreview(id: string, event: Event) {
  const details = event.currentTarget as HTMLDetailsElement
  if (details.open && visibleProposals.value.some((entry) => entry.id === id))
    void loadDetail(id)
  else if (openProposalID.value === id) closeDetail()
}

function refreshList(append = false, selectedView = view.value, pageIndex = changesPage.value): Promise<void> {
  if (selectedView !== "pending" && selectedView !== "changes") return Promise.resolve()
  const list = proposalLists[selectedView]
  const existing = listRequests.get(selectedView)
  if (existing) return existing
  if (append && !list.nextCursor) return Promise.resolve()
  if (selectedView === "changes" && (pageIndex < 0 || pageIndex > changesPage.value + 1)) return Promise.resolve()
  let cursor: string | null | undefined
  if (selectedView === "changes")
    cursor = pageIndex > changesPage.value ? list.nextCursor : changesCursors[pageIndex]
  else if (append) cursor = list.nextCursor
  if (selectedView === "changes" && pageIndex > 0 && !cursor) return Promise.resolve()
  const sequence = ++listSequences[selectedView]
  const query = new URLSearchParams({ view: selectedView })
  if (cursor) query.set("cursor", cursor)
  const prepared = preparedLists.get(selectedView)
  preparedLists.delete(selectedView)
  list.loading = true
  list.error = ""
  const request = (async () => {
    try {
      const page = (await prepared) ?? await workbenchMcpAPI<McpProposalPage>(
        `proposals?${query}`,
        undefined,
        controller.signal
      )
      if (!alive || sequence !== listSequences[selectedView]) return
      if (selectedView === "changes") {
        if (changesPage.value !== pageIndex && view.value === "changes") {
          closeDetail()
          if (proposalListElement.value) proposalListElement.value.scrollTop = 0
        }
        changesPage.value = pageIndex
        changesCursors[pageIndex] = cursor ?? undefined
        changesCursors.splice(pageIndex + 1)
      }
      if (append) {
        const loadedIDs = new Set(list.items.map((entry) => entry.id))
        list.items.push(...page.items.filter((entry) => !loadedIDs.has(entry.id)))
      } else {
        list.items = page.items
        if (view.value === selectedView && openProposalID.value) {
          const entry = page.items.find((item) => item.id === openProposalID.value)
          if (!entry) closeDetail()
          else if (proposalDetail.value && proposalDetail.value.status !== entry.status)
            void loadDetail(entry.id)
        }
      }
      list.nextCursor = page.nextCursor
      list.loaded = true
    } catch (e) {
      if (alive && sequence === listSequences[selectedView]) list.error = (e as Error).message
    } finally {
      if (sequence === listSequences[selectedView]) {
        list.loading = false
        listRequests.delete(selectedView)
      }
    }
  })()
  listRequests.set(selectedView, request)
  return request
}

function prepareView(tab: typeof view.value) {
  if ((tab === "pending" || tab === "changes") && !proposalLists[tab].loaded)
    void refreshList(false, tab)
}

watch(view, () => {
  closeDetail()
  void refreshVisibleView()
})

function scheduleExpiry(state: AIAccessState) {
  clearTimeout(expiryTimer)
  const deadline = state.nextPendingExpiry
  if (typeof deadline === "number")
    expiryTimer = setTimeout(
      () => void refresh(),
      Math.min(
        2147483647,
        Math.max(0, deadline - Date.now()) + 100
      )
    )
}

const refreshState = (): Promise<void> => {
  if (stateRequest) return stateRequest
  stateRequest = readState().finally(() => { stateRequest = undefined })
  return stateRequest
}
const readState = async () => {
  const sequence = ++refreshSequence
  if (!loaded.value) loading.value = true
  try {
    const prepared = preparedState
    preparedState = undefined
    const state = (await prepared) ?? await workbenchMcpAPI<AIAccessState>("state", undefined, controller.signal)
    if (!alive || sequence !== refreshSequence) return
    enabled.value = state.enabled
    tokens.value = state.tokens ?? []
    approvalRequired.value = state.approvalRequired !== false
    pendingCount.value = state.pendingCount
    guide.value = state.guide
    loaded.value = true
    error.value = ""
    scheduleExpiry(state)
  } catch (e) {
    if (alive && sequence === refreshSequence)
      error.value = (e as Error).message
  } finally {
    if (sequence === refreshSequence) {
      loading.value = false
    }
  }
}
const refresh = () => Promise.all([refreshState(), refreshList()])
const refreshVisibleView = () => {
  if (!loaded.value) return refresh()
  return view.value === "connect" ? refreshState() : refreshList()
}
const setApprovalPolicy = async (required: boolean) => {
  if (busy.value) return
  confirmDirect.value = false
  busy.value = true
  error.value = ""
  // 忽略可能在保存期间返回的旧状态轮询。
  refreshSequence++
  try {
    const state = await workbenchMcpAPI<{ approvalRequired: boolean }>(
      "approval-policy",
      { required },
      controller.signal
    )
    if (alive) approvalRequired.value = state.approvalRequired
  } catch (e) {
    if (alive) error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
const createToken = async () => {
  if (busy.value || !tokenName.value || !tokenPermissions.value.length) return
  busy.value = true
  tokenError.value = ""
  refreshSequence++
  try {
    const result = await workbenchMcpAPI<{ token: McpTokenSummary }>(
      "tokens", { name: tokenName.value, permissions: tokenPermissions.value }, controller.signal
    )
    if (!alive) return
    tokens.value = [...tokens.value, result.token]
    enabled.value = true
    showTokenForm.value = false
    await stateRequest
    await refreshState()
  } catch (e) {
    if (alive) tokenError.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

const copyToken = (token: McpTokenSummary) => {
  if (busy.value || copyingTokens.has(token.id)) return
  copyingTokens.add(token.id)
  error.value = ""
  copyQueue = copyQueue.then(async () => {
    try {
      if (!alive) return
      const config = await workbenchMcpAPI<{ mcpServers: unknown }>(
        `tokens/${encodeURIComponent(token.id)}/copy`, {}, controller.signal
      )
      if (alive) await copyToClipboard(JSON.stringify(config, null, 2))
    } catch (e) {
      if (alive) error.value = (e as Error).message
    } finally {
      copyingTokens.delete(token.id)
    }
  })
}

const deleteToken = async () => {
  const token = tokenToDelete.value
  if (busy.value || !token) return
  tokenToDelete.value = undefined
  busy.value = true
  error.value = ""
  refreshSequence++
  try {
    await workbenchMcpAPI(`tokens/${encodeURIComponent(token.id)}/delete`, {}, controller.signal)
    if (!alive) return
    tokens.value = tokens.value.filter(({ id }) => id !== token.id)
    enabled.value = tokens.value.length > 0
    await stateRequest
    await refreshState()
  } catch (e) {
    if (alive) error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

const submitDecision = async (id: string, approve: boolean) => {
  const result = await workbenchMcpAPI<McpProposal>(
    `proposals/${encodeURIComponent(id)}/decision`,
    { approve },
    controller.signal
  )
  if (!alive) return result
  for (const tab of ["pending", "changes"] as const) {
    listSequences[tab]++
    listRequests.delete(tab)
    preparedLists.delete(tab)
    proposalLists[tab].loading = false
  }
  if (result.status !== "pending") {
    proposalLists.pending.items = proposalLists.pending.items.filter(
      (proposal) => proposal.id !== id
    )
    if (openProposalID.value === id) closeDetail()
  }
  return result
}

const decide = async (id: string, approve: boolean) => {
  if (busy.value) return
  busy.value = true
  batchResult.value = undefined
  error.value = ""
  try {
    await submitDecision(id, approve)
    await refresh()
  } catch (e) {
    await refresh()
    if (alive) error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

const approveAll = async () => {
  if (busy.value || view.value !== "pending" || !visibleProposals.value.length)
    return
  // 只批准点击时可见的待审项。按提交顺序复用单条审批，逐项校验版本。
  const queue = [...visibleProposals.value].sort(
    (a, b) => a.createdAt - b.createdAt
  )
  busy.value = true
  error.value = ""
  batchResult.value = undefined
  batchProgress.value = { done: 0, total: queue.length }
  let applied = 0

  try {
    for (const proposal of queue) {
      if (!alive) return
      try {
        const result = await submitDecision(proposal.id, true)
        if (result.status === "applied") applied++
      } catch {
        // 继续处理后面的提案。状态刷新后仍可逐条查看失败原因。
      }
      batchProgress.value.done++
    }
    if (!alive) return
    await refresh()
    if (alive)
      batchResult.value = { applied, unconfirmed: queue.length - applied }
  } finally {
    batchProgress.value = undefined
    busy.value = false
  }
}
if (initialState) scheduleExpiry(initialState)
useWorkbenchLiveQuery(["ai"], async () => {
  const selectedView = view.value
  const inFlight = selectedView === "pending" || selectedView === "changes"
    ? listRequests.get(selectedView)
    : stateRequest
  // A server invalidation needs a new read after any tab-triggered request.
  if (inFlight) await inFlight
  if (alive && view.value === selectedView) await refreshVisibleView()
}, {
  context: live,
  blocked: busy,
  immediate: true,
  skipInitial: !!initialState && (view.value === "connect" || !!initialProposals),
})
onBeforeUnmount(() => {
  alive = false
  clearTimeout(expiryTimer)
  controller.abort()
})
</script>
