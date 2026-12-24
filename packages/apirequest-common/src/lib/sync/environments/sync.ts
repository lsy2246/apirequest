import { environmentsStore, getGlobalVariableID, removeDuplicateEntry } from "~/newstore/environments";
import { getSettingSubject, settingsStore } from "~/newstore/settings";

import * as E from "fp-ts/Either";

import { Environment } from "@apirequest/data";
import { stripClientLocalValuesForWire } from "~/helpers/clientLocalVariables";
import { getService } from "~/modules/dioc";
import { CurrentValueService } from "~/services/current-environment-value.service";
import { getSyncInitFunction, StoreSyncDefinitionOf } from "..";

import { clearGlobalEnvironmentVariables, createUserEnvironment, deleteUserEnvironment, updateUserEnvironment } from "./api";

const currentEnvironmentValueService = getService(CurrentValueService)
const pendingCreates = new Map<string, Promise<string | undefined>>()

async function createRemoteEnvironment({ id: tempId, name, variables }: Environment) {
  const result = await createUserEnvironment(
    name,
    JSON.stringify(stripClientLocalValuesForWire(variables))
  )
  if (E.isLeft(result)) {
    console.error("Failed to create environment")
    return
  }
  const id = result.right.createUserEnvironment.id
  // 等待期间列表可能增删或重排，只更新对应的临时记录。
  const local = environmentsStore.value.environments.find((env) => env.id === tempId)
  if (local) {
    currentEnvironmentValueService.updateEnvironmentID(tempId, id)
    local.id = id
    removeDuplicateEntry(id)
  }
  return id
}

async function syncNewEnvironment(env: Environment) {
  const tempId = env.id
  const pending = createRemoteEnvironment(env).catch((error) => {
    console.error("Failed to create environment", error)
    return undefined
  })
  pendingCreates.set(tempId, pending)
  try {
    await pending
  } finally {
    pendingCreates.delete(tempId)
  }
}

function syncLastEnvironment() {
  const env = environmentsStore.value.environments.at(-1)
  if (env) return syncNewEnvironment(env)
}

export const storeSyncDefinition: StoreSyncDefinitionOf<
  typeof environmentsStore
> = {
  createEnvironment: syncLastEnvironment,
  duplicateEnvironment({ envIndex }) {
    if (envIndex >= 0 && envIndex < environmentsStore.value.environments.length - 1)
      return syncLastEnvironment()
  },
  async appendEnvironments({ envs }) {
    await Promise.all(envs.map(syncNewEnvironment))
  },
  updateEnvironment({ envIndex, updatedEnv }) {
    const backendId = environmentsStore.value.environments[envIndex].id
    if (backendId) {
      updateUserEnvironment(
        backendId,
        updatedEnv.name,
        JSON.stringify(
          stripClientLocalValuesForWire(updatedEnv.variables)
        )
      )()
    }
  },
  async deleteEnvironment({ envID }) {
    if (!envID) return
    const id = await (pendingCreates.get(envID) ?? envID)
    if (id) await deleteUserEnvironment(id)()
  },
  setGlobalVariables({ entries }) {
    const backendId = getGlobalVariableID()
    if (backendId) {
      // 无效输入不能触发全局变量清空。
      const variables = entries?.variables
      if (!Array.isArray(variables)) {
        console.error(
          "[setGlobalVariables] unexpected variables shape, skipping sync"
        )
        return
      }
      const payload = JSON.stringify({
        variables: stripClientLocalValuesForWire(variables),
      })
      updateUserEnvironment(backendId, "", payload)()
    }
  },
  clearGlobalVariables() {
    const backendId = getGlobalVariableID()

    if (backendId) {
      clearGlobalEnvironmentVariables(backendId)
    }

    // Flush "Global" entries so a later add doesn't alias stale `varIndex`.
    currentEnvironmentValueService.addEnvironment("Global", [])
  },
}

export const environmentsSyncer = getSyncInitFunction(
  environmentsStore,
  storeSyncDefinition,
  () => settingsStore.value.syncEnvironments,
  getSettingSubject("syncEnvironments")
)
