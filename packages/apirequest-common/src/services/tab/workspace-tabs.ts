import { getDefaultGQLRequest } from "@apirequest/data"
import { type HoppWSRequest } from "~/helpers/types/websocket"
import { Container } from "dioc"
import { computed, ref, readonly, reactive, watch, type Ref } from "vue"
import { cloneDeep, isEqual } from "lodash-es"
import type { HoppGQLRequest, HoppRESTRequest } from "@apirequest/data"
import { getDefaultRESTRequest } from "~/helpers/rest/default"
import { HoppTabSaveContext, HoppTabDocument } from "~/helpers/tab/document"
import { getService } from "~/modules/dioc"
import { PersistenceService, STORE_KEYS } from "../persistence"
import type { Workspace } from "../workspace.service"
import { TabService } from "./tab"
import { HoppTab, PersistableTabState, ProtocolDrafts } from "."
import { assertCollectionRequestLoaded } from "~/helpers/collection-summary"
import { prepareRequestOption } from "~/helpers/request-option-components"
export type { ProtocolDrafts }
/**
 * Tab service for the unified workspace tab system.
 *
 * Hosts both REST request tabs (`type: "request"`) and GraphQL request tabs
 * (`type: "gql-request"`) alongside other unified document types
 * (`example-response`, `test-runner`, ...). The standalone `/graphql` page
 * keeps its own `GQLTabService`; do not route unified flows through that.
 *
 * `attachedWorkspace` records the workspace these tabs belong to so future
 * features can scope/filter tabs per workspace. Today it is purely
 * informational — kept in sync with `WorkspaceService.currentWorkspace`.
 */
export class WorkspaceTabsService extends TabService<HoppTabDocument, true> {
  public static readonly ID = "WORKSPACE_TABS_SERVICE"
  protected override readonly allowEmptyTabs = true
  // Workspace this tab service is attached to. Mirrors `WorkspaceService.currentWorkspace`.
  // Forward-looking: future tab features may scope tabs by workspace.
  private readonly _attachedWorkspace: Ref<Workspace> = ref<Workspace>({
    type: "personal",
  })
  public readonly attachedWorkspace = readonly(this._attachedWorkspace)
  private readonly initialDocument: HoppTabDocument
  public readonly tabLoadErrors = reactive(new Map<string, string>())
  private loadStoredTab?: (tabID: string) => Promise<PersistableTabState<HoppTabDocument>["orderedDocs"][number]>
  private readonly loadingTabs = new Map<string, Promise<void>>()
  private tabSelection = 0
  // TODO: Moving this to `onServiceInit` breaks `persistableTabState`
  // Figure out how to fix this
  constructor(c: Container) {
    super(c)
    this.tabMap.set("test", {
      id: "test",
      document: {
        type: "request",
        request: getDefaultRESTRequest(),
        isDirty: false,
        optionTabPreference: "params",
      },
    })
    this.initialDocument = cloneDeep(this.tabMap.get("test")!.document)
    this.watchCurrentTabID()
    watch(this.currentTabID, (id) => { void this.ensureTabLoaded(id) })
  }
  public setTabLoader(load: NonNullable<WorkspaceTabsService["loadStoredTab"]>) {
    this.loadStoredTab = load
  }
  // 重选当前接口不会触发活动标签变化，交给工作区的同步监听重新核对。
  public refreshSavedRequest?: () => void
  public override setActiveTab(tabID: string) {
    this.tabSelection++
    super.setActiveTab(tabID)
  }
  public override selectTabForNavigation(tabID: string, updateMRU = true) {
    const selection = ++this.tabSelection
    const current = this.getActiveTab()
    if (
      !this.loadStoredTab ||
      this.tabMap.get(tabID)?.document.type !== "deferred" ||
      !current || current.document.type === "deferred" ||
      !this.tabOrdering.value.includes(current.id)
    ) {
      super.selectTabForNavigation(tabID, updateMRU)
      return
    }

    void this.ensureTabLoaded(tabID).then(async () => {
      const target = this.tabMap.get(tabID)?.document
      if (target?.type === "request" && (!target.requestModePreference || target.requestModePreference === "debug")) {
        await prepareRequestOption(target.optionTabPreference).catch(() => {})
      }
      if (this.tabSelection === selection && this.currentTabID.value === current.id &&
          this.tabOrdering.value.includes(tabID)) {
        super.selectTabForNavigation(tabID, updateMRU)
      }
    })
  }
  public ensureTabLoaded(tabID: string): Promise<void> {
    const tab = this.tabMap.get(tabID)
    if (tab?.document.type !== "deferred" || !this.loadStoredTab) return Promise.resolve()
    const pending = this.loadingTabs.get(tabID)
    if (pending) return pending
    this.tabLoadErrors.delete(tabID)
    const loading = this.loadStoredTab(tabID).then((entry) => {
      // A user may close or replace the tab while its contents are being read.
      // The recently closed object is hydrated too, so reopening preserves it.
      if (tab.document.type !== "deferred") return
      if (entry.doc.type !== "test-runner" && entry.doc.type !== "websocket") {
        entry.doc.saveContext = tab.document.saveContext
        entry.doc.isDirty = tab.document.isDirty
        if (Object.hasOwn(tab.document, "inheritedProperties"))
          entry.doc.inheritedProperties = tab.document.inheritedProperties
      }
      tab.document = entry.doc
      tab.protocolDrafts = entry.protocolDrafts
    }).catch((error) => {
      this.tabLoadErrors.set(tabID, String(error))
    }).finally(() => this.loadingTabs.delete(tabID))
    this.loadingTabs.set(tabID, loading)
    return loading
  }
  public getRetainedTabs() {
    return this.recentlyClosedTabs.map(({ tab }) => tab)
  }

  public override closeTab(tabID: string): boolean {
    const document = this.tabMap.get(tabID)?.document
    const closed = super.closeTab(tabID)
    if (closed && document?.type === "request") document.cancelFunction?.()
    return closed
  }

  /**
   * Attach the given workspace to this tab service. Called by the workspace
   * switcher whenever the current workspace changes.
   *
   * Semantics — IMPORTANT, fidelity is best-effort by design:
   * - **New tabs** created after this call are tagged with `workspace`.
   * - **Existing tabs WITH** an explicit `workspaceHandle` keep it (a tab
   *   created in workspace A doesn't silently rebrand when switching to B).
   * - **Existing tabs WITHOUT** a `workspaceHandle` (e.g. restored from
   *   persistence before any workspace was attached) get back-filled with
   *   `workspace`.
   *
   * `workspaceHandle` is intentionally NOT persisted: if the user reloads
   * with team-A tabs persisted, those tabs come back tagged with whatever
   * workspace is active at restore time — typically `personal` since
   * `WorkspaceService` doesn't currently persist `_currentWorkspace`.
   * Cross-workspace tab fidelity across cold boots is therefore
   * approximate. If full fidelity becomes a requirement, persist
   * `workspaceHandle` alongside the tab document and migrate the schema.
   */
  public attachToWorkspace(workspace: Workspace) {
    this._attachedWorkspace.value = workspace
    for (const id of this.tabMap.keys()) {
      const stored = this.tabMap.get(id)
      if (stored && !stored.workspaceHandle) {
        stored.workspaceHandle = workspace
      }
    }
  }
  /**
   * Override to tag newly-created tabs with the currently attached workspace.
   *
   * The assignment must go through the reactive proxy in `tabMap` (not the raw
   * `tab` reference returned by `super.createNewTab`) so Vue consumers reading
   * via `tabMap.get(id).workspaceHandle` actually see the change.
   */
  public override createNewTab(
    document: HoppTabDocument,
    switchToIt = true
  ): HoppTab<HoppTabDocument> {
    if (document.type === "request" || document.type === "gql-request")
      assertCollectionRequestLoaded(document.request)
    const tab = super.createNewTab(document, switchToIt)
    const stored = this.tabMap.get(tab.id)
    if (stored) stored.workspaceHandle = this._attachedWorkspace.value
    return tab
  }
  public focusRequestProtocol(protocol: "rest" | "graphql") {
    const type = protocol === "rest" ? "request" : "gql-request"
    const existing = this.getTabs().findLast(
      ({ document }) => document.type === type ||
        (document.type === "deferred" && document.originalType === type)
    )
    if (existing) this.setActiveTab(existing.id)
    else if (type === "request") {
      this.createNewTab({
        type,
        request: getDefaultRESTRequest(),
        isDirty: false,
      })
    } else {
      this.createNewTab({
        type,
        request: getDefaultGQLRequest(),
        isDirty: false,
      })
    }
  }
  public async openWebSocketTab(request?: HoppWSRequest, name = "WebSocket") {
    const draft = request ?? { endpoint: "", protocols: [] }
    if (!request) {
      const existing = this.getTabs().find(
        ({ document }) => document.type === "websocket" ||
          (document.type === "deferred" && document.originalType === "websocket")
      )
      if (existing) {
        this.setActiveTab(existing.id)
        return
      }
    }
    this.createNewTab({
      type: "websocket",
      name,
      request: cloneDeep(draft),
      isDirty: false,
    })
  }
  /**
   * Override to tag restored tabs with the currently attached workspace.
   * `workspaceHandle` is intentionally not persisted — fidelity across boots
   * is best-effort and tabs adopt whatever workspace is active at restore time.
   *
   * Iterates via `tabMap` so writes go through the reactive proxy.
   */
  public override loadTabsFromPersistedState(
    data: PersistableTabState<HoppTabDocument>,
    preserveOpenTabs = false
  ): boolean {
    const currentTabID = this.currentTabID.value
    const opened = preserveOpenTabs
      ? this.getActiveTabs().value.filter((tab) =>
          tab.id !== "test" || tab.protocolDrafts || !isEqual(tab.document, this.initialDocument)
        )
      : []
    super.loadTabsFromPersistedState(data)
    const workspace = this._attachedWorkspace.value
    for (const id of this.tabMap.keys()) {
      const stored = this.tabMap.get(id)
      if (stored) stored.workspaceHandle = workspace
    }
    // Rehydrate opposite-protocol shadow drafts (the base loader only
    // restores {tabID, doc})
    for (const entry of data?.orderedDocs ?? []) {
      if (entry.protocolDrafts) {
        const stored = this.tabMap.get(entry.tabID)
        if (stored) stored.protocolDrafts = entry.protocolDrafts
      }
    }
    if (!opened.length) return false

    // Actions on a page without an editor can create a tab before the first
    // navigation to the editor. Preserve those tabs and their live documents.
    for (const tab of opened) {
      this.tabMap.set(tab.id, tab)
      if (!this.tabOrdering.value.includes(tab.id)) this.tabOrdering.value.push(tab.id)
    }
    if (opened.some((tab) => tab.id === currentTabID)) this.setActiveTab(currentTabID)
    return true
  }
  /**
   * Read the protocol drafts for a given tab. Returns `undefined` if no drafts
   * have been stored for the tab yet. Drafts live on the tab object, so they
   * automatically survive `closeTab` → `reopenClosedTab` and are garbage-
   * collected when the tab is permanently destroyed.
   */
  public getProtocolDraft(tabID: string): ProtocolDrafts | undefined {
    return this.tabMap.get(tabID)?.protocolDrafts
  }
  /**
   * Snapshot a request, plus the tab's dirty flag, as the draft for one
   * protocol. Stored as a deep clone so subsequent mutations to the original
   * request don't leak into the draft.
   */
  public setProtocolDraft(
    tabID: string,
    kind: "rest",
    request: HoppRESTRequest,
    isDirty: boolean
  ): void
  public setProtocolDraft(
    tabID: string,
    kind: "gql",
    request: HoppGQLRequest,
    isDirty: boolean
  ): void
  public setProtocolDraft(
    tabID: string,
    kind: "rest" | "gql",
    request: HoppRESTRequest | HoppGQLRequest,
    isDirty: boolean
  ): void {
    const tab = this.tabMap.get(tabID)
    if (!tab) return
    const drafts = tab.protocolDrafts ?? {}
    if (kind === "rest") {
      drafts.rest = { request: cloneDeep(request as HoppRESTRequest), isDirty }
    } else {
      drafts.gql = { request: cloneDeep(request as HoppGQLRequest), isDirty }
    }
    // 切换协议时保留用户尚未同步到接口定义的调试输入。
    if (tab.document.type === "request" && kind === "rest" && drafts.rest && tab.document.debugRequest)
      drafts.rest.debugRequest = cloneDeep(tab.document.debugRequest)
    if (tab.document.type === "gql-request" && kind === "gql" && drafts.gql && tab.document.debugRequest)
      drafts.gql.debugRequest = cloneDeep(tab.document.debugRequest)
    tab.protocolDrafts = drafts
  }
  /**
   * Drop both protocol drafts for a tab. NOT called automatically on save —
   * round-trip preservation is the point of drafts, so successful saves leave
   * the opposite-protocol draft intact. Intended for an explicit user action
   * (e.g. a future "reset to defaults" affordance) or programmatic cleanup.
   */
  public clearProtocolDrafts(tabID: string): void {
    const tab = this.tabMap.get(tabID)
    if (tab) tab.protocolDrafts = undefined
  }
  // override persistableTabState to remove response from the document
  public override persistableTabState = computed(() => ({
    lastActiveTabID: this.currentTabID.value,
    orderedDocs: this.tabOrdering.value.map((tabID) => this.persistableTab(this.tabMap.get(tabID)!)),
  }))
  public persistableTab(tab: HoppTab<HoppTabDocument>) {
      // Persist the opposite-protocol shadow draft (if any) so the unsaved
      // pre-switch request survives a page refresh like the document does
      const protocolDrafts = tab.protocolDrafts
      if (
        tab.document.type === "deferred" ||
        tab.document.type === "example-response" ||
        tab.document.type === "gql-example-response" ||
        tab.document.type === "websocket"
      ) {
        return {
          tabID: tab.id,
          doc: tab.document,
          protocolDrafts,
        }
      }
      if (tab.document.type === "test-runner") {
        // Browser storage saves runner contents independently. Retain completed
        // results when editing or switching tabs after a restored run.
        return {
          tabID: tab.id,
          doc: {
            ...tab.document,
            // Recovery snapshots live in the report store, outside localStorage's tab quota.
            recovery: undefined,
            runError: undefined,
            // The debounced persist fires during a run, so a tab killed
            // mid-run would restore as "running". Normalize to "stopped",
            // never "idle" — an idle runner tab auto-runs on mount.
            status: ["running", "pausing", "paused"].includes(
              tab.document.status
            )
              ? ("stopped" as const)
              : tab.document.status,
            request: null,
            response: null,
          },
          protocolDrafts,
        }
      }
      if (tab.document.type === "gql-request") {
        return {
          tabID: tab.id,
          doc: {
            ...tab.document,
            response: null,
            // see the sentinel note on the request-doc branch below
            testResults:
              tab.document.testResults === null
                ? undefined
                : tab.document.testResults,
          },
          protocolDrafts,
        }
      }
      // REST request docs
      return {
        tabID: tab.id,
        doc: {
          ...tab.document,
          response: null,
          // 页面跳转只消费一次，刷新时保留调试草稿。
          caseIntent: undefined,
          exampleIntent: undefined,
          replayNotice: undefined,
          requestStartedAt: undefined,
          cancelFunction: undefined,
          // `null` is the run-in-flight sentinel — persisting it verbatim
          // would restore into a permanent loading state with no run to
          // ever clear it
          testResults:
            tab.document.testResults === null
              ? undefined
              : tab.document.testResults,
        },
        protocolDrafts,
      }
  }
  protected async loadPersistedState(): Promise<PersistableTabState<HoppTabDocument> | null> {
    const persistenceService = getService(PersistenceService)
    const savedState = await persistenceService.getNullable<
      PersistableTabState<HoppTabDocument>
    >(STORE_KEYS.REST_TABS)
    return savedState
  }
  private matchesSaveContext(
    tab: HoppTab<HoppTabDocument>,
    ctx: HoppTabSaveContext
  ) {
    if (tab.document.type === "test-runner") return false
    const tabCtx = tab.document.saveContext
    if (
      !tabCtx ||
      tabCtx.originLocation !== "user-collection" ||
      ctx?.originLocation !== "user-collection"
    )
      return false
    if (tabCtx.exampleID !== ctx?.exampleID) return false
    // A tab whose context predates ref ids is still identified by the request
    // it holds. Truthiness, not a null check: some creation paths store `""`,
    // which is not an identity.
    const tabRefID =
      tabCtx.requestRefID ||
      (tab.document.type === "request"
        ? tab.document.request._ref_id || tab.document.request.id
        : tab.document.type === "deferred" ? tab.document.requestRefID : undefined)
    // A lookup that names its request is authoritative — a tab with a
    // different or missing identity is not that request, even at matching
    // coordinates, which may have been reused since the tab was bound.
    if (ctx?.requestRefID) {
      return tabRefID === ctx.requestRefID
    }
    // Position is all that's left when the lookup carries no identity
    return (
      tabCtx.folderPath === ctx?.folderPath &&
      tabCtx.requestIndex === ctx?.requestIndex
    )
  }
  /**
   * Returns every tab matching the save context — a request can be open in
   * more than one tab, and a write-back that skips one leaves it holding
   * stale content that its next save persists.
   */
  public getTabsRefWithSaveContext(ctx: HoppTabSaveContext) {
    return Array.from(this.tabMap.values())
      .filter((tab) => this.matchesSaveContext(tab, ctx))
      .map((tab) => this.getTabRef(tab.id))
  }
  public getTabRefWithSaveContext(ctx: HoppTabSaveContext) {
    for (const tab of this.tabMap.values()) {
      if (this.matchesSaveContext(tab, ctx)) return this.getTabRef(tab.id)
    }
    return null
  }
  public async getLoadedTabRefWithSaveContext(ctx: HoppTabSaveContext) {
    const tab = this.getTabRefWithSaveContext(ctx)
    if (!tab) return null
    const id = tab.value.id
    await this.ensureTabLoaded(id)
    if (!this.tabMap.has(id)) return null
    if (tab.value.document.type === "deferred") throw new Error("标签内容读取失败，请重试")
    return tab
  }
  public getDirtyTabsCount() {
    let count = 0
    for (const tab of this.tabMap.values()) {
      if (tab.document.isDirty) count++
    }
    return count
  }
}
