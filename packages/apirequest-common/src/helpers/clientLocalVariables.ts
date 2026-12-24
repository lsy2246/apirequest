import { type EnvironmentVariable, type HoppCollection } from "@apirequest/data";

import { getService } from "../modules/dioc";
import { CurrentValueService } from "../services/current-environment-value.service";
import { SecretEnvironmentService } from "../services/secret-environment.service";

// 所有变量共用普通变量的传输规则，当前值仍由当前设备维护。
export const stripClientLocalValuesForWire = <T extends EnvironmentVariable>(
  variables: T[]
): T[] =>
  variables.map((v) => ({
    ...v,
    secret: false,
    currentValue: "",
  }))

export const populateLocalStoresFromVariables = (
  entityId: string,
  variables: readonly EnvironmentVariable[]
) => {
  if (!entityId) return

  getService(CurrentValueService).addEnvironment(
    entityId,
    variables.map((v, varIndex) => ({
      key: v.key,
      currentValue: v.currentValue,
      varIndex,
      isSecret: false,
    }))
  )
}

/**
 * Promote `initialValue` into an empty `currentValue` — the wire shape
 * produced by `stripClientLocalValuesForWire`, also the Postman / Insomnia
 * format. Idempotent. The global-env rehydration path skips this on purpose:
 * there `""` means "user deliberately cleared".
 */
export const promoteInitialValueForImport = (
  variables: readonly EnvironmentVariable[]
): EnvironmentVariable[] =>
  variables.map((v) =>
    !v.currentValue && v.initialValue
      ? { ...v, currentValue: v.initialValue }
      : v
  )

/** Reallocates `variables` and `folders`; other fields alias the input. */
export const stripCollectionTreeForStore = (
  collection: HoppCollection
): HoppCollection => ({
  ...collection,
  variables: stripClientLocalValuesForWire(collection.variables ?? []),
  folders: (collection.folders ?? []).map(stripCollectionTreeForStore),
})

/**
 * Flush every node's local-store entries on delete. Flushes by both
 * `_ref_id` (personal) and `id` (team); services no-op on missing keys.
 */
export const flushLocalStoresForCollectionTree = (
  collection: HoppCollection
) => {
  const secretEnvironmentService = getService(SecretEnvironmentService)
  const currentEnvironmentValueService = getService(CurrentValueService)

  const walk = (node: HoppCollection) => {
    if (node._ref_id) {
      secretEnvironmentService.deleteSecretEnvironment(node._ref_id)
      currentEnvironmentValueService.deleteEnvironment(node._ref_id)
    }
    if (node.id) {
      secretEnvironmentService.deleteSecretEnvironment(node.id)
      currentEnvironmentValueService.deleteEnvironment(node.id)
    }
    ;(node.folders ?? []).forEach(walk)
  }
  walk(collection)
}
