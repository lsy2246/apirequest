import type {
  RevisionItem,
  RevisionContent,
  RevisionSummary,
} from "./publication-history"

type Change = { before?: RevisionItem; after?: RevisionItem }
export type HistoryEntry = Change & {
  key: string
  name: string
  label: string
  inline: boolean
  pathChange?: string
  from?: string
  method?: string
  edits?: string[]
}
export type HistoryBranch = {
  document?: RevisionItem
  summary?: RevisionSummary
  previousName?: string
  currentName?: string
  status?: string
  from?: string
  name: string
  folders: Map<string, HistoryBranch>
  entries: HistoryEntry[]
  count: number
}

function branch(name: string): HistoryBranch {
  return { name, folders: new Map(), entries: [], count: 0 }
}

function contentChanged(before?: RevisionItem, after?: RevisionItem) {
  const keys = new Set([
    ...Object.keys(before?.fields ?? {}),
    ...Object.keys(after?.fields ?? {}),
  ])
  keys.delete("目录")
  return [...keys].some((key) => before?.fields[key] !== after?.fields[key])
}

// Both snapshot producers visit a folder before its requests and children.
// Resolve each location while traversing, before a same-named sibling replaces it.
type Folder = { key: string; name: string; path: string; parent?: Folder }
function indexFolders(content: RevisionContent) {
  const folders = new Map<string, Folder>()
  const locations = new Map<RevisionItem, Folder>()
  const totals = new Map<string, number>()
  const paths = new Map<string, Folder>()
  function locate(path: string): Folder | undefined {
    if (!path) return
    if (paths.has(path)) return paths.get(path)
    // A path without a folder record can group entries, but cannot prove identity.
    let parent: Folder | undefined
    let prefix = ""
    for (const name of path.split(" / ")) {
      prefix = prefix ? prefix + " / " + name : name
      parent = paths.get(prefix) ?? {
        key: "path:" + prefix,
        name,
        parent,
        path: prefix,
      }
      paths.set(prefix, parent)
    }
    return parent
  }
  for (const item of content) {
    const path = item.fields["目录"]
    if (!path) continue
    if (item.kind === "folder" && item.id) {
      const parentPath = path.slice(0, -item.name.length).replace(/ \/ $/, "")
      const folder = {
        key: "id:" + item.id,
        name: item.name,
        path,
        parent: locate(parentPath),
      }
      paths.set(path, folder)
      folders.set(folder.key, folder)
      locations.set(item, folder)
    } else {
      const folder = locate(path)
      if (folder) locations.set(item, folder)
      if (item.kind === "request") {
        for (let dir = folder; dir; dir = dir.parent)
          totals.set(dir.key, (totals.get(dir.key) ?? 0) + 1)
      }
    }
  }
  const incomplete = Array.from(paths.values()).some((folder) =>
    folder.key.startsWith("path:")
  )
  return { folders, locations, totals, incomplete }
}

function folderBranch(folder: Folder, old?: Folder, current?: Folder) {
  const node = branch(folder.name)
  if (!old || !current) {
    if (old || current) node.status = current ? "新增" : "移除"
    return node
  }
  const renamed = old.name !== current.name
  // A renamed ancestor changes the display path, not the child's parent.
  const moved =
    old.parent?.key !== current.parent?.key &&
    !old.parent?.key.startsWith("path:") &&
    !current.parent?.key.startsWith("path:")
  if (renamed) {
    node.previousName = old.name
    node.currentName = current.name
    if (!moved) node.name = old.name + " → " + current.name
  }
  if (moved) {
    node.status = "移动"
    node.from = renamed ? old.path : (old.parent?.path ?? "根目录")
  }
  return node
}

function folderDetails(item?: RevisionItem) {
  if (!item) return
  const fields = { ...item.fields }
  delete fields["目录"]
  return { ...item, fields }
}

function parentKey(item: RevisionItem, index: ReturnType<typeof indexFolders>) {
  const folder = index.locations.get(item)
  return (item.kind === "folder" ? folder?.parent : folder)?.key
}

function compareSnapshots(previous: RevisionContent, current: RevisionContent) {
  const old = indexFolders(previous)
  const next = indexFolders(current)
  const key = (item: RevisionItem) => item.kind + ":" + item.id
  const remaining = new Map(previous.map((item) => [key(item), item]))
  const changes: (Change & { moved?: boolean })[] = []
  const summary: RevisionSummary = {
    added: 0,
    modified: 0,
    moved: 0,
    removed: 0,
    documentChanged: false,
  }
  for (const after of current) {
    const before = remaining.get(key(after))
    remaining.delete(key(after))
    if (!before) {
      changes.push({ after })
      if (after.kind === "request") summary.added++
      else summary.documentChanged = true
      continue
    }
    const a = parentKey(before, old)
    const b = parentKey(after, next)
    const pathChanged = before.fields["目录"] !== after.fields["目录"]
    const known = !a?.startsWith("path:") && !b?.startsWith("path:")
    const moved = a !== b && known
    const edited = after.name !== before.name || contentChanged(before, after)
    if (!pathChanged && !moved && !edited) continue
    // A parent's relocation alone doesn't modify the API or any child directory.
    if (known && !moved && !edited) continue
    changes.push({ before, after, moved })
    if (moved) summary.moved++
    if (after.kind !== "request") summary.documentChanged = true
    else if (!moved) summary.modified++
  }
  for (const before of remaining.values()) {
    changes.push({ before })
    if (before.kind === "request") summary.removed++
    else summary.documentChanged = true
  }
  return { old, next, changes, summary: changes.length ? summary : undefined }
}

export function revisionDiff(before: RevisionContent, after: RevisionContent) {
  return compareSnapshots(before, after).changes
}

export function revisionSummary(
  before: RevisionContent,
  after: RevisionContent
) {
  return compareSnapshots(before, after).summary
}

function parameterNames(raw: string | undefined): string[] {
  if (!raw) return []
  try {
    const list = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    return list
      .map((p) => p?.key)
      .filter((k) => typeof k === "string" && /^[\w.\-\[\]]{1,64}$/.test(k))
  } catch {
    return []
  }
}

// Share only published names and field categories. Never copy a field value into notifications.
function editLabels(before: RevisionItem, after: RevisionItem) {
  const result: string[] = []
  for (const key of [
    "请求",
    "说明",
    "参数",
    "请求变量",
    "请求头",
    "认证方式",
    "请求体",
    "查询",
    "变量",
    "响应示例",
    "预期响应",
    "环境",
  ]) {
    if (before.fields[key] === after.fields[key]) continue
    if (key === "参数") {
      const prior = new Set(parameterNames(before.fields[key]))
      const added = parameterNames(after.fields[key]).filter(
        (name) => !prior.has(name)
      )
      if (added.length) {
        result.push(
          "新增参数 " +
            added.slice(0, 3).join("、") +
            (added.length > 3 ? " 等" : "")
        )
        continue
      }
    }
    result.push(key + "变更")
  }
  return result
}

export function historyTree(
  previous: RevisionContent,
  current: RevisionContent,
  compare: boolean
) {
  const root = branch("")
  const { old, next, changes, summary } = compareSnapshots(previous, current)
  root.summary = summary
  for (const { before, after, moved } of changes) {
    const item = after ?? before!
    if (!compare && item.kind === "document") {
      root.document = item
      continue
    }
    // A removed child of a moved directory belongs under the surviving branch.
    const chain: Folder[] = []
    let folder = (after ? next : old).locations.get(item)
    while (folder) {
      folder = next.folders.get(folder.key) ?? folder
      chain.push(folder)
      folder = folder.parent
    }
    let node = root
    for (const dir of chain.reverse()) {
      let child = node.folders.get(dir.key)
      if (!child) {
        child = compare
          ? folderBranch(
              dir,
              old.folders.get(dir.key),
              next.folders.get(dir.key)
            )
          : branch(dir.name)
        if (
          (old.incomplete && child.status === "新增") ||
          (next.incomplete && child.status === "移除")
        )
          child.status = undefined
        node.folders.set(dir.key, child)
      }
      node = child
      if (node.from || node.previousName)
        node.count = next.totals.get(dir.key) ?? 0
    }
    if (item.kind === "request" && !node.from && !node.previousName)
      node.count++
    if (item.kind === "folder") {
      if (!contentChanged(before, after)) continue
      node.entries.push({
        before: folderDetails(before),
        after: folderDetails(after),
        key: "folder:" + item.id,
        name: "目录说明",
        label: !before ? "新增" : !after ? "移除" : "修改",
        inline: false,
      })
      continue
    }
    const renamed = before && after && before.name !== after.name
    const inline = !!before && !!after && !contentChanged(before, after)
    const original = before?.fields["目录"] || "根目录"
    const from = moved
      ? renamed
        ? original + " / " + before!.name
        : original
      : undefined
    const pathChange =
      before &&
      after &&
      !moved &&
      before.fields["目录"] !== after.fields["目录"] &&
      parentKey(before, old) !== parentKey(after, next)
        ? original + " → " + (after.fields["目录"] || "根目录")
        : undefined
    const method = item.fields["请求"]?.match(
      /^(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD|CONNECT|TRACE|GraphQL)\s/
    )?.[1]
    node.entries.push({
      before,
      after,
      key: item.kind + ":" + item.id,
      name: renamed && !moved ? before.name + " → " + after.name : item.name,
      label: !before
        ? "新增"
        : !after
          ? "移除"
          : moved
            ? "移动"
            : inline
              ? ""
              : "修改",
      inline,
      from,
      pathChange,
      method,
      edits: before && after ? editLabels(before, after) : [],
    })
  }
  // A moved or renamed subtree already includes all its current APIs. Roll
  // that total up once, even when a child also has an independent edit.
  function countBranch(node: HistoryBranch) {
    for (const child of node.folders.values()) {
      countBranch(child)
      if (!node.from && !node.previousName) node.count += child.count
    }
  }
  countBranch(root)
  return root
}

export function branchSummary(node: HistoryBranch) {
  return node.count ? node.count + " 个接口" : ""
}
