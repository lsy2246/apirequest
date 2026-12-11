import {
  publicationEnvironmentVariables,
  publicationID,
  publicationInput,
  type PublicationVariableSetting,
  type PublishedDocumentSection,
} from "./documentation-publication"
import { parseTemplateString, type EnvironmentVariable } from "./environment"
import { GlobalEnvironment } from "./global-environment"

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
    for (const [, key] of value.matchAll(/<<([^<>]{1,256})>>/g)) keys.add(key)
  } else if (value && typeof value === "object") {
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

function publicationVariableSources(
  environment: EnvironmentVariable[],
  globals: unknown
) {
  const globalList =
    globals == null ? [] : GlobalEnvironment.parse(globals).variables
  const sources = new Map(
    publicationEnvironmentVariables(globalList).map((variable) => [
      variable.key,
      variable,
    ])
  )
  for (const variable of environment) {
    if (
      variable.secret ||
      variable.currentValue ||
      variable.initialValue ||
      !sources.has(variable.key)
    )
      sources.set(variable.key, variable)
  }
  return sources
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
  environment: unknown,
  globals: unknown
): PublicationVariable[] {
  const selected = publicationEnvironmentVariables(environment)
  return collectPublicationVariables(
    root,
    publicationVariableSources(selected, globals)
  )
}

export function publicationVariableSnapshot(
  root: VariableTree,
  environment: unknown,
  globals: unknown
) {
  const selected = publicationEnvironmentVariables(environment)
  const sources = publicationVariableSources(selected, globals)
  const variables = collectPublicationVariables(root, sources)
  const snapshot = new Map(selected.map((variable) => [variable.key, variable]))
  for (const { key } of variables) {
    const source = sources.get(key)
    if (source) snapshot.set(key, source)
  }
  return { variables, environmentVariables: [...snapshot.values()] }
}

export function readPublicationVariableSettings(
  value: unknown
): PublicationVariableSetting[] {
  const parsed = publicationInput.shape.variableSettings.safeParse(value)
  return parsed.success ? (parsed.data ?? []) : []
}

export function scopedPublicationVariableSettings(
  settings: PublicationVariableSetting[],
  variables: PublicationVariable[]
): PublicationVariableSetting[] {
  const byKey = new Map(variables.map((variable) => [variable.key, variable]))
  const unique = new Map(settings.map((setting) => [setting.key, setting]))
  return [...unique.values()].flatMap(({ key, value, enabled, requests }) => {
    const variable = byKey.get(key)
    if (!variable) return []
    const used = new Set(variable.uses.map(({ id }) => id))
    const overrides = variable.secret
      ? []
      : (requests ?? []).filter(({ id, value }) => used.has(id) && value)
    const shared = variable.secret ? undefined : value
    if (enabled !== false && !shared && !overrides.length) return []
    return [
      {
        key,
        ...(enabled === false ? { enabled } : {}),
        ...(shared ? { value: shared } : {}),
        ...(overrides.length ? { requests: overrides } : {}),
      },
    ]
  })
}

type PublicationOverrides = NonNullable<
  PublishedDocumentSection["variableOverrides"]
>

export function publicationVariableOverrides(
  settings: PublicationVariableSetting[],
  id: string
): PublicationOverrides {
  return settings.flatMap<PublicationOverrides[number]>(
    ({ key, enabled, value, requests }) => {
      if (enabled === false) return [{ key, value: null }]
      const override =
        requests?.find((request) => request.id === id)?.value || value
      return override ? [{ key, value: override }] : []
    }
  )
}

export function applyPublicationVariableOverrides(
  variables: EnvironmentVariable[],
  overrides: PublicationOverrides
): EnvironmentVariable[] {
  if (!overrides.length) return variables
  const result = new Map(variables.map((variable) => [variable.key, variable]))
  for (const { key, value } of overrides) {
    if (result.get(key)?.secret) continue
    result.set(key, {
      key,
      currentValue: value ?? `<<${key}>>`,
      initialValue: "",
      secret: false,
    })
  }
  return [...result.values()]
}
