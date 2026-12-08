import type { WorkbenchReportStep } from "~/composables/workbenchReports"
import { reportStepFailed } from "~/helpers/runner/outcome"

export type ReportAttempt = {
  step: WorkbenchReportStep
  index: number
  failed: boolean
}
export type ReportCase = {
  key: string
  name: string
  attempts: ReportAttempt[]
}
export type ReportRequest = {
  key: string
  name: string
  method?: string
  folderPath: string[]
  direct?: ReportCase
  cases: ReportCase[]
}

export function reportTree(steps: WorkbenchReportStep[], reportName?: string) {
  const groups = new Map<string, ReportRequest>()
  const cases = new Map<string, ReportCase>()
  const knownCaseNames = new Set<string>()
  for (const step of steps) {
    const parts = step.requestName?.split(" · ")
    if (step.sourceRequest?.caseName)
      knownCaseNames.add(step.sourceRequest.caseName)
    else if (parts?.length === 2 && parts.every(Boolean))
      knownCaseNames.add(parts[1])
  }
  steps.forEach((step, index) => {
    const label = step.requestName || step.name
    // Older runs stored "request · case" as a single label. Keep ambiguous labels intact.
    const parts = step.requestName?.split(" · ")
    const last = parts?.at(-1)
    const pair =
      !step.sourceRequest &&
      parts &&
      parts.length > 1 &&
      last &&
      knownCaseNames.has(last)
        ? [parts.slice(0, -1).join(" · "), last]
        : undefined
    const name = step.sourceRequest?.name ?? pair?.[0] ?? label
    const caseName = step.sourceRequest?.caseName ?? pair?.[1] ?? ""
    const prefix = step.name.endsWith(label)
      ? step.name.slice(0, -label.length).replace(/\s*\/\s*$/, "")
      : ""
    const localPath = /^\d+ \/ /.test(prefix)
    const folderPath =
      step.folderPath ??
      (prefix
        ? localPath
          ? prefix.split(" / ").slice(1)
          : prefix.split("/")
        : [])
    // Selection runs prepend the plan name to the saved collection path.
    if (
      !step.folderPath &&
      !localPath &&
      folderPath.length > 1 &&
      folderPath[0] === reportName
    )
      folderPath.shift()
    const key = JSON.stringify([
      folderPath,
      step.sourceRequest?.id ?? [name, step.method],
    ])
    let group = groups.get(key)
    if (!group) {
      group = { key, name, method: step.method, folderPath, cases: [] }
      groups.set(key, group)
    }
    const caseKey = JSON.stringify([
      key,
      step.sourceRequest?.caseID ?? caseName,
    ])
    let entry = cases.get(caseKey)
    if (!entry) {
      entry = { key: caseKey, name: caseName, attempts: [] }
      if (caseName) group.cases.push(entry)
      else group.direct = entry
      cases.set(caseKey, entry)
    }
    entry.attempts.push({ step, index, failed: reportStepFailed(step) })
  })
  return [...groups.values()]
}

export type ReportFilter = "all" | "failed" | "passed"
export function filterReportTree(
  groups: ReportRequest[],
  search: string,
  filter: ReportFilter
) {
  const query = search.trim().toLocaleLowerCase()
  if (!query && filter === "all") return groups
  return groups.flatMap((group) => {
    const groupMatch =
      !query ||
      [group.name, group.folderPath.join(" / "), group.method].some((value) =>
        value?.toLocaleLowerCase().includes(query)
      )
    function filterEntry(entry: ReportCase) {
      const nameMatch =
        groupMatch || entry.name.toLocaleLowerCase().includes(query)
      const attempts = entry.attempts.filter(({ failed, step }) => {
        if (filter !== "all" && failed !== (filter === "failed")) return false
        if (nameMatch) return true
        const errors = (step.errorDetails ?? []).map((e) =>
          [e.code, JSON.stringify(e.data)].join(" ")
        )
        return [
          step.endpoint,
          ...(step.errors ?? []),
          ...errors,
          ...(step.assertions ?? []).flatMap((a) => [
            a.descriptor,
            ...a.expectResults.map((r) => r.message),
          ]),
        ].some((value) => value?.toLocaleLowerCase().includes(query))
      })
      return attempts.length ? { ...entry, attempts } : undefined
    }
    const direct = group.direct && filterEntry(group.direct)
    const cases = group.cases
      .map(filterEntry)
      .filter((entry): entry is ReportCase => !!entry)
    return direct || cases.length ? [{ ...group, cases, direct }] : []
  })
}

type FolderItem = {
  kind: "folder"
  key: string
  name: string
  children: NavigationItem[]
}
type RequestItem = { kind: "request"; key: string; request: ReportRequest }
type NavigationItem = FolderItem | RequestItem

export const folderKey = (path: string[]) => "folder:" + JSON.stringify(path)

export function reportFolders(requests: ReportRequest[]) {
  const roots: NavigationItem[] = []
  const folders = new Map<string, FolderItem>()
  for (const request of requests) {
    let children = roots
    request.folderPath.forEach((name, depth) => {
      const key = folderKey(request.folderPath.slice(0, depth + 1))
      let folder = folders.get(key)
      if (!folder) {
        folder = { kind: "folder", key, name, children: [] }
        folders.set(key, folder)
        children.push(folder)
      }
      children = folder.children
    })
    children.push({ kind: "request", key: request.key, request })
  }
  return roots
}

export function visibleFolderRows(
  items: NavigationItem[],
  expanded: (key: string) => boolean,
  depth = 0
) {
  const rows: ((FolderItem | RequestItem) & { depth: number })[] = []
  for (const item of items) {
    rows.push({ ...item, depth })
    if (item.kind === "folder" && expanded(item.key)) {
      rows.push(...visibleFolderRows(item.children, expanded, depth + 1))
    }
  }
  return rows
}
