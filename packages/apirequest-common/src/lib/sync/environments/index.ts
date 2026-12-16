import * as E from "fp-ts/Either";

import { createEnvironment, deleteEnvironment, environmentsStore, getLocalIndexByEnvironmentID, replaceEnvironments, setGlobalEnvID, setGlobalEnvVariables, updateEnvironment } from "~/newstore/environments";

import { runGQLSubscription } from "~/helpers/backend/GQLClient";
import { settingsStore } from "~/newstore/settings";
import { EnvironmentsPlatformDef } from "~/platform/environments";

import { environnmentsSyncer } from "./sync";

import { Environment, GlobalEnvironment } from "@apirequest/data";
import { platform } from "~/platform";
import { getService } from "~/modules/dioc";
import { SecretEnvironmentService } from "~/services/secret-environment.service";
import { runDispatchWithOutSyncing } from "..";
import { createUserGlobalEnvironment, getGlobalEnvironments, getUserEnvironments, runUserEnvironmentCreatedSubscription, runUserEnvironmentDeletedSubscription, runUserEnvironmentUpdatedSubscription } from "./api";

function initEnvironmentsSync() {
  const authEvents$ = platform.auth.getAuthEventsStream()
  const currentUser$ = platform.auth.getCurrentUserStream()
  const isLocal = platform.auth.localSessionState?.value === "ready"
  if (isLocal) {
    // 预览、检查器及执行器共用当前工作台的变量，订阅刷新或切换环境后不沿用旧快照。
    getService(SecretEnvironmentService).bindWorkspaceVariables((id) => {
      const state = environmentsStore.value
      return id === "Global"
        ? state.globals.variables
        : state.environments.find((env) => env.id === id)?.variables
    })
  }
  let initialLoad: Promise<void> | undefined

  environnmentsSyncer.startStoreSync()
  environnmentsSyncer.setupSubscriptions(setupSubscriptions)

  currentUser$.subscribe((user) => {
    if (!user) return
    const load = loadAllEnvironments().catch((error) => {
      console.error("Failed to load workspace environments", error)
    })
    if (isLocal) initialLoad ??= load
  })

  authEvents$.subscribe((event) => {
    if (
      settingsStore.value.syncEnvironments &&
      (event.event === "login" || event.event === "token_refresh")
    ) {
      environnmentsSyncer.startListeningToSubscriptions()
    }

    if (event.event === "logout") {
      environnmentsSyncer.stopListeningToSubscriptions()
    }
  })

  // 单人会话先于同步初始化建立，加载完 PostgreSQL 中的环境后直接开启订阅。
  return initialLoad?.then(() => {
    if (settingsStore.value.syncEnvironments) {
      environnmentsSyncer.startListeningToSubscriptions()
    }
  })
}

export const def: EnvironmentsPlatformDef = {
  initEnvironmentsSync,
}

function setupSubscriptions() {
  let subs: ReturnType<typeof runGQLSubscription>[1][] = []

  const userEnvironmentCreatedSub = setupUserEnvironmentCreatedSubscription()
  const userEnvironmentUpdatedSub = setupUserEnvironmentUpdatedSubscription()
  const userEnvironmentDeletedSub = setupUserEnvironmentDeletedSubscription()

  subs = [
    userEnvironmentCreatedSub,
    userEnvironmentUpdatedSub,
    userEnvironmentDeletedSub,
  ]

  return () => {
    subs.forEach((sub) => sub.unsubscribe())
  }
}

async function loadUserEnvironments() {
  const res = await getUserEnvironments()

  if (E.isRight(res)) {
    const environments = res.right.me.environments

    if (environments.length > 0) {
      runDispatchWithOutSyncing(() => {
        const parsed = environments.map(({ id, name, variables }) =>
          Environment.parse({ id, name, variables: JSON.parse(variables) })
        )
        replaceEnvironments(parsed)
      })
    }
  }
}

async function loadGlobalEnvironments() {
  const res = await getGlobalEnvironments()

  if (E.isRight(res)) {
    const globalEnv = res.right.me.globalEnvironments

    if (globalEnv) {
      const parsed = JSON.parse(globalEnv.variables)

      const result = GlobalEnvironment.parse(parsed)

      runDispatchWithOutSyncing(() => {
        setGlobalEnvVariables(result)
        setGlobalEnvID(globalEnv.id)
      })
    }
  } else if (res.left.error == "user_environment/global_env_does_not_exist") {
    const res = await createUserGlobalEnvironment(
      JSON.stringify({ variables: [] })
    )

    if (E.isRight(res)) {
      const backendId = res.right.createUserGlobalEnvironment.id
      setGlobalEnvID(backendId)
    }
  }
}

async function loadAllEnvironments() {
  await Promise.all([loadUserEnvironments(), loadGlobalEnvironments()])
}

function setupUserEnvironmentCreatedSubscription() {
  const [userEnvironmentCreated$, userEnvironmentCreatedSub] =
    runUserEnvironmentCreatedSubscription()

  userEnvironmentCreated$.subscribe((res) => {
    if (E.isRight(res)) {
      const { name, variables, id } = res.right.userEnvironmentCreated

      const isAlreadyExisting = environmentsStore.value.environments.some(
        (env) => env.id == id
      )

      if (name && !isAlreadyExisting) {
        const environment = Environment.safeParse({ id, name, variables: JSON.parse(variables) })
        if (environment.success)
          runDispatchWithOutSyncing(() => createEnvironment(name, environment.data.variables, id))
      }
    }
  })

  return userEnvironmentCreatedSub
}

function setupUserEnvironmentUpdatedSubscription() {
  const [userEnvironmentUpdated$, userEnvironmentUpdatedSub] =
    runUserEnvironmentUpdatedSubscription()

  userEnvironmentUpdated$.subscribe((res) => {
    if (E.isRight(res)) {
      const { name, variables, id, isGlobal } = res.right.userEnvironmentUpdated

      // handle the case for global environments
      if (isGlobal) {
        runDispatchWithOutSyncing(() => {
          const parsed = JSON.parse(variables)

          setGlobalEnvVariables(
            GlobalEnvironment.parse(parsed)
          )
        })
      } else {
        // handle the case for normal environments

        const localIndex = environmentsStore.value.environments.findIndex(
          (env) => env.id == id
        )

        if (localIndex !== -1 && name) {
          const environment = {
            id,
            name,
            variables: JSON.parse(variables),
          }

          const parsedEnv = Environment.safeParse(environment)
          if (!parsedEnv.success) return

          runDispatchWithOutSyncing(() => {
            updateEnvironment(localIndex, parsedEnv.data)
          })
        }
      }
    }
  })

  return userEnvironmentUpdatedSub
}

function setupUserEnvironmentDeletedSubscription() {
  const [userEnvironmentDeleted$, userEnvironmentDeletedSub] =
    runUserEnvironmentDeletedSubscription()

  userEnvironmentDeleted$.subscribe((res) => {
    if (E.isRight(res)) {
      const { id } = res.right.userEnvironmentDeleted

      // TODO: move getLocalIndexByID to a getter in the environmentsStore
      const localIndex = getLocalIndexByEnvironmentID(id)

      if (localIndex !== null) {
        runDispatchWithOutSyncing(() => {
          deleteEnvironment(localIndex)
        })
      }
    }
  })

  return userEnvironmentDeletedSub
}
