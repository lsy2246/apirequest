import {
  environmentsStore,
  getAggregateEnvsWithCurrentValue,
} from "~/newstore/environments"
import { useLocalStorage } from "@vueuse/core"
import type { Environment, HoppRESTRequest } from "@apirequest/data"

// Absence follows the workspace selection. An empty string explicitly disables it.
const choices = useLocalStorage<Record<string, string>>(
  "apirequest.debug-environments",
  {}
)

export function debugEnvironmentID(
  request: HoppRESTRequest
): string | undefined {
  const key = request._ref_id || request.id
  if (!key) return undefined
  // Read even an absent key so Vue tracks the first override and its removal.
  const id = choices.value[key]
  return typeof id === "string" ? id : undefined
}

export function chooseDebugEnvironment(request: HoppRESTRequest, id?: string) {
  const key = request._ref_id || request.id
  if (!key) return
  if (id === undefined) delete choices.value[key]
  else choices.value[key] = id
}

export function requestEnvironment(
  id: string,
  environments: Environment[]
): Environment {
  return (
    environments.find((env) => env.id === id) ?? {
      id: "",
      name: "",
      variables: [],
    }
  )
}

export function debugVariables(request?: HoppRESTRequest) {
  const id = request && debugEnvironmentID(request)
  return getAggregateEnvsWithCurrentValue(
    id === undefined
      ? undefined
      : requestEnvironment(id, environmentsStore.value.environments)
  )
}
