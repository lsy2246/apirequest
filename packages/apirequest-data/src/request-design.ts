import { parseTemplateString, type EnvironmentVariable } from "./environment"
import type { HoppRESTRequest } from "./rest"
import { HoppRESTResponseOriginalRequest } from "./rest-request-response"

export const LATEST_RESPONSE_NAME = "__workbench_latest_response__"

type DesignInputs = Pick<
  HoppRESTRequest,
  "endpoint" | "headers" | "params" | "body" | "designVariables"
>

// Use only the chosen environment's public defaults. Current values are personal.
export function designVariables(
  request: DesignInputs,
  environment: EnvironmentVariable[],
  inheritedHeaders: unknown = []
) {
  const keys = new Set<string>()
  function collect(value: unknown) {
    if (typeof value === "string") {
      for (const match of value.matchAll(/<<([^<>]{1,256})>>/g))
        keys.add(match[1])
    } else if (value && typeof value === "object") {
      Object.values(value).forEach(collect)
    }
  }
  collect([
    request.endpoint,
    request.params,
    request.headers,
    request.body,
    inheritedHeaders,
  ])
  const defaults = new Map(environment.map((v) => [v.key, v]))
  const variables: EnvironmentVariable[] = []
  for (const key of keys) {
    const source = defaults.get(key)
    const secret = !!source?.secret
    const override =
      request.designVariables &&
      Object.prototype.hasOwnProperty.call(request.designVariables, key)
        ? request.designVariables[key]
        : ""
    const initialValue = secret ? "" : override || source?.initialValue || ""
    collect(initialValue)
    variables.push({ key, initialValue, currentValue: "", secret })
  }
  return variables.map((v) => ({
    ...v,
    currentValue: parseTemplateString(
      v.initialValue,
      variables,
      false,
      true,
      true
    ),
    defaultValue: v.secret ? "" : defaults.get(v.key)?.initialValue || "",
  }))
}

type Folder = {
  data?: string
  headers?: unknown
  folders: readonly Folder[]
  requests: readonly { name: string }[]
}

export function designEnvironmentIDs(tree: Folder): string[] {
  const ids = new Set<string>()
  function visit(folder: Folder) {
    for (const request of folder.requests) {
      if (
        "designEnvironmentID" in request &&
        typeof request.designEnvironmentID === "string" &&
        request.designEnvironmentID
      )
        ids.add(request.designEnvironmentID)
    }
    folder.folders.forEach(visit)
  }
  visit(tree)
  return [...ids]
}

// The public tree must not retain scripts, debug values, or a saved response's
// original runtime request. Each example belongs to the same published request.
export function designSnapshot<T extends Folder>(
  tree: T,
  environments: ReadonlyMap<string, EnvironmentVariable[]>
): T {
  function visit(folder: Folder, inherited: unknown[]): Folder {
    const data = folder.data ? JSON.parse(folder.data) : undefined
    const headers = [...inherited, data?.headers ?? folder.headers ?? []]
    const requests = folder.requests.map((raw) => {
      if (!("endpoint" in raw)) return raw
      const request = raw as HoppRESTRequest
      const {
        designEnvironmentID,
        designVariables: _overrides,
        ...fields
      } = request
      const environment = designEnvironmentID
        ? environments.get(designEnvironmentID)
        : []
      if (!environment) throw new Error("Design environment not found")
      const requestVariables = designVariables(
        request,
        environment,
        headers
      ).map((v) => ({
        key: v.key,
        active: true,
        value: v.currentValue,
      }))
      const originalRequest = HoppRESTResponseOriginalRequest.parse({
        ...fields,
        requestVariables,
      })
      const responses = Object.fromEntries(
        Object.entries(request.responses ?? {})
          .filter(([name]) => name !== LATEST_RESPONSE_NAME)
          .map(([name, response]) => [name, { ...response, originalRequest }])
      )
      return {
        ...fields,
        requestVariables,
        preRequestScript: "",
        testScript: "",
        responses,
      }
    })
    const clear = { variables: [], preRequestScript: "", testScript: "" }
    return {
      ...folder,
      requests,
      ...(data ? { data: JSON.stringify({ ...data, ...clear }) } : {}),
      ...("variables" in folder ? clear : {}),
      folders: folder.folders.map((child) => visit(child, headers)),
    }
  }
  return visit(tree, []) as T
}
