import {
  publicationEnvironmentVariables,
  publicationID,
  publicationInput,
  type PublicationVariableSetting,
} from "./documentation-publication"
import { parseTemplateString, type EnvironmentVariable } from "./environment"

export type PublicationVariable = {
  key: string
  secret: boolean
  uses: { id: string; value?: string }[]
}

type VariableTree = {
  data?: string
  auth?: unknown
  headers?: unknown
  variables?: unknown
  requests: readonly { id?: string; _ref_id?: string }[]
  folders: readonly VariableTree[]
}

function referencedKeys(value: unknown, keys: Set<string>) {
  if (typeof value === "string") {
    for (const [, key] of value.matchAll(/<<([^<>]+)>>/g)) keys.add(key)
  } else if (value && typeof value === "object") {
    if ("active" in value && value.active === false) return
    Object.values(value).forEach((item) => referencedKeys(item, keys))
  }
}

function folderProperties(
  folder: VariableTree
): Pick<VariableTree, "variables" | "auth" | "headers"> {
  if (!folder.data) return folder
  try {
    const parsed = JSON.parse(folder.data)
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

function collectPublicationVariables(
  root: VariableTree,
  sources: ReadonlyMap<string, EnvironmentVariable>
): PublicationVariable[] {
  const entries = new Map<string, PublicationVariable>()

  function visit(
    folder: VariableTree,
    parent: ReadonlyMap<string, EnvironmentVariable>,
    inherited: Set<string>
  ) {
    const properties = folderProperties(folder)
    const scope = new Map(parent)
    for (const variable of publicationEnvironmentVariables(
      properties.variables
    )) {
      if (variable.secret || variable.currentValue || variable.initialValue)
        scope.set(variable.key, variable)
    }
    const inheritedKeys = new Set(inherited)
    referencedKeys([properties.auth, properties.headers], inheritedKeys)

    for (const request of folder.requests) {
      const id = publicationID(request)
      if (!id) continue
      const fields = request as Record<string, unknown>
      const keys = new Set(inheritedKeys)
      referencedKeys(
        [
          fields.endpoint,
          fields.url,
          fields.query,
          fields.variables,
          fields.auth,
          fields.headers,
          fields.params,
          fields.body,
        ],
        keys
      )
      if (!keys.size) continue

      const effective = new Map(scope)
      if (Array.isArray(fields.requestVariables)) {
        for (const variable of fields.requestVariables) {
          if (
            variable?.active &&
            typeof variable.key === "string" &&
            typeof variable.value === "string" &&
            variable.value
          ) {
            effective.set(variable.key, {
              key: variable.key,
              currentValue: variable.value,
              initialValue: "",
              secret: false,
            })
          }
        }
      }
      const values = [...effective.values()]
      // The set also visits dependencies referenced by a value.
      for (const key of keys) {
        const variable = effective.get(key)
        const raw = variable?.currentValue || variable?.initialValue
        const secret = !!variable?.secret
        if (raw && !secret) referencedKeys(raw, keys)
        const value =
          raw && !secret
            ? parseTemplateString(raw, values, false, true, true)
            : undefined
        const entry = entries.get(key) ?? { key, secret: false, uses: [] }
        entry.secret ||= secret
        entry.uses.push({ id, ...(value ? { value } : {}) })
        entries.set(key, entry)
      }
    }
    for (const child of folder.folders) visit(child, scope, inheritedKeys)
  }

  visit(root, sources, new Set())
  return [...entries.values()]
    .map((entry) =>
      entry.secret
        ? { ...entry, uses: entry.uses.map(({ id }) => ({ id })) }
        : entry
    )
    .sort((a, b) => a.key.localeCompare(b.key))
}

export function publicationVariables(
  root: VariableTree,
  environment: unknown
): PublicationVariable[] {
  const sources = publicationEnvironmentVariables(environment).map((v) => [v.key, v] as const)
  return collectPublicationVariables(root, new Map(sources))
}

export function readPublicationVariableSettings(
  value: unknown
): PublicationVariableSetting[] {
  return publicationInput.shape.variableSettings.parse(value) ?? []
}
