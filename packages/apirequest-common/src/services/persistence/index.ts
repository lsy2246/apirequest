/* eslint-disable no-restricted-globals, no-restricted-syntax */

import * as E from "fp-ts/Either"
import { z } from "zod"
import type { HoppCollection } from "@apirequest/data"
import { markRaw, toRaw } from "vue"

import { Service } from "dioc"
import {
  debounceFilter,
  StorageLike,
  useEventListener,
  watchDebounced,
  watchWithFilter,
} from "@vueuse/core"
import { StoreError } from "@apirequest/kernel"

import { openBrowserTabStore } from "./browser-tab-store"
import { setupSplitWorkspaceTabs } from "./split-workspace-tabs"
import { Store } from "~/kernel/store"
import { platform } from "~/platform"
import { diag } from "~/kernel/log"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import {
  SecretEnvironmentService,
  SecretVariable,
} from "../secret-environment.service"

import { useToast } from "~/composables/toast"
import {
  restCollectionStore,
  setRESTCollections,
} from "../../newstore/collections"

import {
  environments$,
  globalEnv$,
  replaceEnvironments,
  selectedEnvironmentIndex$,
  setGlobalEnvVariables,
  setSelectedEnvironmentIndex,
} from "../../newstore/environments"

import {
  graphqlHistoryStore,
  restHistoryStore,
  setGraphqlHistoryEntries,
  setRESTHistoryEntries,
} from "../../newstore/history"

import { bulkApplyLocalState, localStateStore } from "../../newstore/localstate"
import {
  bulkApplySettings,
  settingsStore,
} from "../../newstore/settings"
import {
  CURRENT_ENVIRONMENT_VALUE_SCHEMA,
  CURRENT_SORT_VALUES_SCHEMA,
  ENVIRONMENTS_SCHEMA,
  GLOBAL_ENVIRONMENT_SCHEMA,
  GQL_HISTORY_ENTRY_SCHEMA,
  LOCAL_STATE_SCHEMA,
  REST_COLLECTION_SCHEMA,
  REST_HISTORY_ENTRY_SCHEMA,
  WORKSPACE_TABS_STATE_SCHEMA,
  SECRET_ENVIRONMENT_VARIABLE_SCHEMA,
  SELECTED_ENV_INDEX_SCHEMA,
  SETTINGS_SCHEMA,
} from "./validation-schemas"
import { PersistableTabState } from "../tab"
import { HoppTabDocument } from "~/helpers/tab/document"
import {
  CurrentValueService,
  Variable,
} from "../current-environment-value.service"
import {
  CurrentSortOption,
  CurrentSortValuesService,
} from "../current-sort.service"

export const STORE_NAMESPACE = "persistence.v1"

export const STORE_KEYS = {
  SETTINGS: "settings",
  LOCAL_STATE: "localState",
  REST_HISTORY: "restHistory",
  GQL_HISTORY: "gqlHistory",
  REST_COLLECTIONS: "restCollections",
  ENVIRONMENTS: "environments",
  SELECTED_ENV: "selectedEnv",
  GLOBAL_ENV: "globalEnv",
  REST_TABS: "restTabs",
  SECRET_ENVIRONMENTS: "secretEnvironments",
  CURRENT_ENVIRONMENT_VALUE: "currentEnvironmentValue",
  CURRENT_SORT_VALUES: "currentSortValues",
} as const

export class PersistenceService extends Service {
  private saveWorkspaceTabsForUpdate?: () => Promise<boolean>

  public async saveBeforeWorkbenchUpdate() {
    return (await this.saveWorkspaceTabsForUpdate?.()) ?? true
  }
  public static readonly ID = "PERSISTENCE_SERVICE"

  // TODO: Consider swapping this with platform dependent `StoreLike` impl
  public hoppLocalConfigStorage: StorageLike = localStorage

  private readonly workspaceTabsService = this.bind(WorkspaceTabsService)
  private readonly secretEnvironmentService = this.bind(
    SecretEnvironmentService
  )
  private readonly currentEnvironmentValueService =
    this.bind(CurrentValueService)

  private readonly currentSortValuesService = this.bind(
    CurrentSortValuesService
  )

  private showErrorToast(key: string) {
    const toast = useToast()
    toast.error(`Unable to read saved data: ${key}`)
  }

  async init(): Promise<E.Either<StoreError, void>> {
    diag(
      "persistence",
      "PersistenceService.init() called, about to Store.init()"
    )
    const initResult = await Store.init()
    if (E.isLeft(initResult)) {
      diag(
        "persistence",
        "PersistenceService Store.init() FAILED:",
        initResult.left
      )
      console.error(
        "[PersistenceService] Failed to initialize store:",
        initResult.left
      )
      return initResult
    }
    diag("persistence", "PersistenceService Store.init() succeeded")
    return initResult
  }

  private async restoreStored<T>(
    key: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    apply: (value: T) => void,
    initial?: T
  ) {
    const stored = await Store.get<unknown>(STORE_NAMESPACE, key)
    if (E.isLeft(stored)) {
      this.showErrorToast(key)
      return false
    }
    if (stored.right == null) {
      if (initial !== undefined) apply(initial)
      return true
    }

    const parsed = schema.safeParse(stored.right)
    if (!parsed.success) {
      this.showErrorToast(key)
      return false
    }
    apply(parsed.data)
    return true
  }

  private async setupLocalStatePersistence() {
    const key = STORE_KEYS.LOCAL_STATE
    if (!(await this.restoreStored(key, LOCAL_STATE_SCHEMA, bulkApplyLocalState))) return

    localStateStore.subject$.subscribe(async (state) => {
      await Store.set(STORE_NAMESPACE, key, state)
    })
  }

  private async setupSettingsPersistence() {
    const key = STORE_KEYS.SETTINGS
    if (!(await this.restoreStored(key, SETTINGS_SCHEMA, bulkApplySettings))) return

    settingsStore.subject$.subscribe(async (settings) => {
      await Store.set(STORE_NAMESPACE, key, settings)
    })
  }

  private async setupRESTHistoryPersistence() {
    if (window.__APIREQUEST_NATIVE__) return
    const key = STORE_KEYS.REST_HISTORY
    if (!(await this.restoreStored(key, z.array(REST_HISTORY_ENTRY_SCHEMA), setRESTHistoryEntries))) return

    restHistoryStore.subject$.subscribe(async ({ state }) => {
      await Store.set(STORE_NAMESPACE, key, state)
    })
  }

  private async setupGQLHistoryPersistence() {
    if (window.__APIREQUEST_NATIVE__) return
    const key = STORE_KEYS.GQL_HISTORY
    if (!(await this.restoreStored(key, z.array(GQL_HISTORY_ENTRY_SCHEMA), setGraphqlHistoryEntries))) return

    graphqlHistoryStore.subject$.subscribe(async ({ state }) => {
      await Store.set(STORE_NAMESPACE, key, state)
    })
  }

  private async setupRESTCollectionsPersistence() {
    // The self-hosted workspace loads its collections from the server.
    if (!window.__APIREQUEST_NATIVE__ && platform.auth.localSessionState) return
    const key = STORE_KEYS.REST_COLLECTIONS
    if (!(await this.restoreStored(key, z.array(REST_COLLECTION_SCHEMA), setRESTCollections))) return

    restCollectionStore.subject$.subscribe(async ({ state }) => {
      await Store.set(STORE_NAMESPACE, key, state)
    })
  }

  private async setupEnvironmentsPersistence() {
    const key = STORE_KEYS.ENVIRONMENTS
    if (!(await this.restoreStored(key, ENVIRONMENTS_SCHEMA, replaceEnvironments, []))) return

    environments$.subscribe(async (envs) => {
      await Store.set(STORE_NAMESPACE, key, envs)
    })
  }

  private async setupSecretEnvironmentsPersistence() {
    const key = STORE_KEYS.SECRET_ENVIRONMENTS
    const loaded = await this.restoreStored(key, SECRET_ENVIRONMENT_VARIABLE_SCHEMA, (values) =>
      this.secretEnvironmentService.loadSecretEnvironmentsFromPersistedState(values)
    )
    if (!loaded) return

    watchDebounced(
      this.secretEnvironmentService.persistableSecretEnvironments,
      async (values: Record<string, SecretVariable[]>) => {
        await Store.set(STORE_NAMESPACE, key, values)
      },
      { debounce: 500 }
    )
  }

  private async setupCurrentEnvironmentValuePersistence() {
    const key = STORE_KEYS.CURRENT_ENVIRONMENT_VALUE
    const loaded = await this.restoreStored(key, CURRENT_ENVIRONMENT_VALUE_SCHEMA, (values) =>
      this.currentEnvironmentValueService.loadEnvironmentsFromPersistedState(values)
    )
    if (!loaded) return

    watchDebounced(
      this.currentEnvironmentValueService.persistableEnvironments,
      async (values: Record<string, Variable[]>) => {
        await Store.set(STORE_NAMESPACE, key, values)
      },
      { debounce: 500 }
    )
  }

  private async setupSelectedEnvPersistence() {
    const key = STORE_KEYS.SELECTED_ENV
    if (!(await this.restoreStored(key, SELECTED_ENV_INDEX_SCHEMA, setSelectedEnvironmentIndex))) return

    selectedEnvironmentIndex$.subscribe(async (index) => {
      await Store.set(STORE_NAMESPACE, key, index)
    })
  }

  private async setupCurrentSortValuesPersistence() {
    const key = STORE_KEYS.CURRENT_SORT_VALUES
    const loaded = await this.restoreStored(key, CURRENT_SORT_VALUES_SCHEMA, (values) =>
      this.currentSortValuesService.loadCurrentSortValuesFromPersistedState(values)
    )
    if (!loaded) return

    watchDebounced(
      this.currentSortValuesService.persistableCurrentSortValues,
      async (values: Record<string, CurrentSortOption>) => {
        await Store.set(STORE_NAMESPACE, key, values)
      },
      { debounce: 500 }
    )
  }

  private async setupGlobalEnvsPersistence() {
    const key = STORE_KEYS.GLOBAL_ENV
    if (!(await this.restoreStored(key, GLOBAL_ENVIRONMENT_SCHEMA, setGlobalEnvVariables))) return

    globalEnv$.subscribe(async (vars) => {
      await Store.set(STORE_NAMESPACE, key, vars)
    })
  }

  public async setupWorkspaceTabsPersistence() {
    const key = STORE_KEYS.REST_TABS
    const native = !!window.__APIREQUEST_NATIVE__
    const restoredRunnerCollections = new WeakSet<HoppCollection>()
    let mergedOpenTabs = false
    const browserStore = !native && typeof indexedDB !== "undefined"
      ? await openBrowserTabStore()
      : undefined
    if (browserStore) {
      try {
        await setupSplitWorkspaceTabs(this.workspaceTabsService, browserStore, () =>
          useToast().error("接口标签保存失败，请保留当前页面并检查浏览器存储。")
        )
      } catch (error) {
        console.error("Unable to restore workspace tabs", error)
        useToast().error("读取接口标签失败，请刷新页面重试。")
        throw error
      }
      return
    }
    const write = async (value: unknown) => {
      const result = await Store.set(STORE_NAMESPACE, key, value)
      if (E.isLeft(result)) throw new Error(result.left.message)
    }

    try {
      const saved = await Store.get<unknown>(STORE_NAMESPACE, key)
      if (E.isLeft(saved)) throw new Error(saved.left.message)
      const state = saved.right == null ? undefined : WORKSPACE_TABS_STATE_SCHEMA.parse(saved.right)
      performance.mark("workbench-tabs-data-ready")
      if (state) {
        if (!native) {
          for (const { doc } of state.orderedDocs) {
            if (doc.type === "test-runner") restoredRunnerCollections.add(doc.collection)
          }
        }
        mergedOpenTabs = this.workspaceTabsService.loadTabsFromPersistedState(
          state as PersistableTabState<HoppTabDocument>,
          !native
        )
      }
      performance.mark("workbench-tabs-state-applied")
    } catch (error) {
      console.error("Unable to restore workspace tabs", error)
      useToast().error("读取接口标签失败，请检查浏览器存储后重试。")
      return
    }

    const debounceTabEdits = debounceFilter(500)
    let pendingEdits = false
    let saveErrorShown = false
    const persistTabs = async (newData: PersistableTabState<HoppTabDocument>) => {
      pendingEdits = false
      try {
        await write(newData)
        saveErrorShown = false
        return true
      } catch (error) {
        pendingEdits = true
        console.error("Unable to save workspace tabs", error)
        if (!saveErrorShown) useToast().error("接口标签保存失败，请保留当前页面并检查浏览器存储。")
        saveErrorShown = true
        return false
      }
    }
    this.saveWorkspaceTabsForUpdate = () => {
      debounceTabEdits.cancel()
      return persistTabs(this.workspaceTabsService.persistableTabState.value)
    }
    const flushTabs = () => {
      if (!pendingEdits) return
      debounceTabEdits.cancel()
      void persistTabs(this.workspaceTabsService.persistableTabState.value)
    }
    useEventListener(window, "pagehide", flushTabs)
    watchWithFilter(
      native
        ? this.workspaceTabsService.persistableTabState
        : () => {
            const { lastActiveTabID, orderedDocs } =
              this.workspaceTabsService.persistableTabState.value
            return {
              lastActiveTabID,
              orderedDocs: orderedDocs.map((entry) => {
                if (entry.doc.type !== "test-runner") return entry

                const { collection, ...document } = entry.doc
                const snapshot = toRaw(collection)
                if (entry.tabID === lastActiveTabID) restoredRunnerCollections.delete(snapshot)
                if (!restoredRunnerCollections.has(snapshot)) return entry

                // Track the collection reference until this restored tab is
                // opened. From that point, nested changes are tracked as usual.
                return {
                  ...entry,
                  doc: document,
                  collectionSnapshot: markRaw({ collection }),
                }
              }),
            }
          },
      () => persistTabs(this.workspaceTabsService.persistableTabState.value),
      {
        deep: true,
        eventFilter(invoke, options) {
          const [next, previous] = options?.args ?? []
          const sameOrder = next?.orderedDocs.length === previous?.orderedDocs.length &&
            next?.orderedDocs.every((entry: { tabID: string }, index: number) => entry.tabID === previous?.orderedDocs[index]?.tabID)
          if (next?.lastActiveTabID === previous?.lastActiveTabID && sameOrder) {
            pendingEdits = true
            return debounceTabEdits(invoke, options)
          }
          // Opening, closing, switching and reordering tabs must survive an
          // immediate refresh; only edits inside an existing tab are debounced.
          debounceTabEdits.cancel()
          return invoke()
        },
      }
    )
    if (mergedOpenTabs) void persistTabs(this.workspaceTabsService.persistableTabState.value)
  }

  public async setupFirst() {
    const initialized = await this.init()
    if (E.isLeft(initialized)) throw new Error(initialized.left.message)
  }

  public async setupLater() {
    diag("persistence", "setupLater() start - loading all persisted data")
    await Promise.all([
      this.setupLocalStatePersistence(),

      this.setupSettingsPersistence(),
      this.setupRESTHistoryPersistence(),
      this.setupGQLHistoryPersistence(),
      this.setupRESTCollectionsPersistence(),

      this.setupEnvironmentsPersistence(),
      this.setupGlobalEnvsPersistence(),
      this.setupSelectedEnvPersistence(),

      window.__APIREQUEST_NATIVE__ ? this.setupWorkspaceTabsPersistence() : undefined,

      this.setupSecretEnvironmentsPersistence(),
      this.setupCurrentEnvironmentValuePersistence(),

      this.setupCurrentSortValuesPersistence(),
    ])
  }

  /**
   * Gets a typed value from persistence, deserialization is automatic.
   * No need to use JSON.parse on the result, it's handled internally by the store.
   * @param key The key to retrieve
   * @returns Either containing the typed value or an error
   */
  public async get<T>(
    key: string
  ): Promise<E.Either<StoreError, T | undefined>> {
    return await Store.get<T>(STORE_NAMESPACE, key)
  }

  /**
   * Gets a value from persistence, discards error and returns null on failure.
   * No need to use JSON.parse on the result, it's handled internally by the store.
   * NOTE: Use this cautiously, try to always use `get`, handling error at call site is better
   * @param key The key to retrieve
   * @returns The typed value or null if not found or on error
   */
  public async getNullable<T>(key: string): Promise<T | null> {
    const r = await Store.get<T>(STORE_NAMESPACE, key)

    if (E.isLeft(r)) return null

    return r.right ?? null
  }

  /**
   * Sets a value in persistence with proper type safety and automatic serialization.
   * No need to use JSON.stringify on the value, it's handled internally by the store.
   * @param key The key to set
   * @param value The value to set (passed directly without manual serialization)
   * @returns Either containing void or an error
   */
  public async set<T>(
    key: string,
    value: T
  ): Promise<E.Either<StoreError, void>> {
    return await Store.set(STORE_NAMESPACE, key, value)
  }

  /**
   * Clear config value from persistence
   * @param key The key to remove
   * @returns Either containing boolean or an error
   */
  public async remove(key: string): Promise<E.Either<StoreError, boolean>> {
    return await Store.remove(STORE_NAMESPACE, key)
  }
}
