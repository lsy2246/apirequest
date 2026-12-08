import type { CaseMap, HoppCollection, RequestCase } from "@apirequest/data"
import { CaseSchema, isGQLRequest } from "@apirequest/data"
import { cloneDeep } from "lodash-es"
import type { CaseRunResult } from "./execute"
import { emptyRunnerTestResult } from "~/helpers/test-runner/report"

export type RequestCaseSummary = Pick<RequestCase, "id" | "name" | "timeoutMs">
export type AutomationCaseGroup = { kind: "folder" | "request"; id: string }

export function casesForRequest<T extends RequestCaseSummary>(
  request: { id?: string; _ref_id?: string },
  cases: Readonly<Record<string, readonly T[]>> = {}
): readonly T[] {
  return (
    (request.id && cases[request.id]) ||
    (request._ref_id && cases[request._ref_id]) ||
    []
  )
}

// Case records are stored under the server request ID. Runner selection IDs
// can use _ref_id instead, so they cannot be used for the case batch request.
export function collectCaseRequestIDs(collection: HoppCollection): string[] {
  return [
    ...collection.folders.flatMap(collectCaseRequestIDs),
    ...collection.requests
      .map((request) => request.id ?? request._ref_id)
      .filter((id): id is string => !!id),
  ]
}

export function collectionCaseChoices<T extends RequestCaseSummary>(
  collections: HoppCollection[],
  cases: Readonly<Record<string, readonly T[]>>,
  selectedRequests?: Set<string>
) {
  const result: {
    requestID: string
    collectionID: string
    requestName: string
    entry: T
  }[] = []
  const visit = (collection: HoppCollection, path: string[]) => {
    collection.folders.forEach((folder) =>
      visit(folder, [...path, collection.name])
    )
    for (const request of collection.requests) {
      if (isGQLRequest(request)) continue
      const id = request.id || request._ref_id
      if (!id) continue
      if (selectedRequests && !selectedRequests.has(request._ref_id ?? id))
        continue
      for (const entry of casesForRequest(request, cases))
        result.push({
          requestID: id,
          collectionID: collection.id ?? collection._ref_id ?? "",
          requestName: [...path, collection.name, request.name].join(" / "),
          entry,
        })
    }
  }
  collections.forEach((collection) => visit(collection, []))
  return result
}

export type AutomationCaseNode = {
  key: string
  kind: "folder" | "request" | "case"
  name: string
  method?: string
  timeoutMs?: number
  caseIDs: string[]
  children: AutomationCaseNode[]
}

export function automationCaseTree(
  collections: HoppCollection[],
  cases: Readonly<Record<string, readonly RequestCaseSummary[]>>
): AutomationCaseNode[] {
  const folder = (
    collection: HoppCollection,
    path: string
  ): AutomationCaseNode => {
    const children = [
      ...collection.folders.map((child, index) =>
        folder(child, `${path}/${index}`)
      ),
      ...collection.requests.map((request, index): AutomationCaseNode => {
        const id = request.id ?? request._ref_id ?? `${path}/request-${index}`
        const children: AutomationCaseNode[] = isGQLRequest(request)
          ? []
          : casesForRequest(request, cases).map((entry) => ({
              key: `case:${id}:${entry.id}`,
              kind: "case",
              name: entry.name,
              timeoutMs: entry.timeoutMs,
              caseIDs: [entry.id],
              children: [],
            }))
        return {
          key: `request:${id}`,
          kind: "request",
          name: request.name,
          method: isGQLRequest(request) ? "GQL" : request.method,
          children,
          caseIDs: children.flatMap((child) => child.caseIDs),
        }
      }),
    ]
    return {
      key: `folder:${collection.id ?? collection._ref_id ?? path}`,
      kind: "folder",
      name: collection.name,
      children,
      caseIDs: children.flatMap((child) => child.caseIDs),
    }
  }
  return collections.map((collection, index) =>
    folder(collection, String(index))
  )
}

export function selectAutomationRequests(
  collections: HoppCollection[],
  requestIDs: string[]
): HoppCollection[] {
  const selected = new Set(requestIDs)
  const found = new Set<string>()
  const visit = (collection: HoppCollection): HoppCollection => ({
    ...collection,
    folders: collection.folders
      .map(visit)
      .filter((folder) => folder.folders.length || folder.requests.length),
    requests: collection.requests.filter((request) => {
      const id = request.id ?? request._ref_id ?? ""
      if (!selected.has(id)) return false
      found.add(id)
      return true
    }),
  })
  const result = collections
    .map(visit)
    .filter((folder) => folder.folders.length || folder.requests.length)
  if (found.size !== selected.size)
    throw new Error("Some selected requests no longer exist")
  return result
}

export function snapshotCases(
  choices: { requestID: string; entry: RequestCaseSummary }[]
): CaseMap {
  const result: CaseMap = {}
  choices.forEach(({ requestID, entry }) =>
    (result[requestID] ??= []).push(CaseSchema.parse(cloneDeep(entry)))
  )
  return result
}

export function caseTestResult(result: CaseRunResult) {
  const tests = emptyRunnerTestResult()
  if (result.envDiff) tests.envDiff = result.envDiff
  tests.scriptError = !!result.scriptError
  tests.scriptErrorDetails = result.scriptError
  const printable = (value: unknown) =>
    value === undefined ? "undefined" : JSON.stringify(value)
  tests.tests = [
    ...result.assertions.map((item) => ({
      description: `${item.assertion.target}${item.assertion.path ? ` · ${item.assertion.path}` : ""} ${item.assertion.operator}`,
      expectResults: [
        {
          status: item.passed ? ("pass" as const) : ("fail" as const),
          message: `${item.assertion.operator} — expected: ${printable(item.expected)}, actual: ${printable(item.actual)}${item.error ? ` (${item.error})` : ""}`,
        },
      ],
      tests: [],
    })),
    ...result.scripts.map((item) => ({
      description: item.name,
      expectResults: [
        {
          status: item.passed ? ("pass" as const) : ("fail" as const),
          message: item.message,
        },
      ],
      tests: [],
    })),
  ]
  return tests
}
