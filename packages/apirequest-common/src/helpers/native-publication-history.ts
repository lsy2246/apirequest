import { historyFieldRows } from "./publication-history-fields"
import { invoke } from "@tauri-apps/api/core"
import { v4 as uuid } from "uuid"
import {
  historyTree,
  branchSummary,
  type HistoryBranch,
  type HistoryEntry,
  readPublicationOptions,
  revisionSummary,
  revisionMessage,
  type RevisionContent,
  type RevisionInfo,
} from "@apirequest/data"

// Keep immutable pages out of the kernel's eagerly loaded workspace JSON.
const scope = "publication-history"
export const readRevision = (key: string) =>
  invoke<RevisionContent | null>("workbench_store", {
    action: { type: "get", scope, key },
  })
export const removeRevision = (key: string) =>
  invoke<void>("workbench_store", { action: { type: "remove", scope, key } })
export const writeRevision = (key: string, value: RevisionContent) =>
  invoke<void>("workbench_store", {
    action: { type: "put", scope, key, value },
  })

export type LocalRevision = RevisionInfo & { title: string; key: string }
export type DocumentConfig = { id: string } & Record<string, unknown>

// Read the same escaped, path-only page that was published, including snapshots
// created before history was enabled. No access to today's workspace is needed.
export function localContent(doc: DocumentConfig): RevisionContent {
  const page = new DOMParser().parseFromString(
    String(doc.publicationHTML),
    "text/html"
  )
  const items: RevisionContent = [
    { id: "root", kind: "document", name: String(doc.title), fields: {} },
  ]
  for (const article of Array.from(
    page.querySelectorAll("main section, main article")
  )) {
    const fields: Record<string, string> = {}
    const path: string[] = []
    const folder = article.tagName === "SECTION"
    let section = folder ? article : article.parentElement
    while (section?.tagName === "SECTION") {
      path.unshift(section.firstElementChild?.textContent ?? "")
      section = section.parentElement
    }
    if (path.length) fields["目录"] = path.join(" / ")
    if (folder) {
      const id = article.getAttribute("data-folder-id")
      if (id)
        items.push({ id, kind: "folder", name: path[path.length - 1], fields })
      continue
    }
    fields["请求"] = article.querySelector("code")?.textContent ?? ""
    for (const item of Array.from(article.querySelectorAll("[data-field]"))) {
      const key = item.getAttribute("data-field")
      if (key) fields[key] = item.querySelector("pre")?.textContent ?? ""
    }
    const description = article.querySelector("p")?.textContent
    if (description) fields["说明"] = description
    items.push({
      id: article.id.slice("doc-item-".length),
      kind: "request",
      name: article.querySelector("h3")?.textContent ?? "",
      fields,
    })
  }
  return items
}

export function localRevisions(doc: DocumentConfig): LocalRevision[] {
  if (Array.isArray(doc.revisions)) return doc.revisions
  if (!doc.publicationHTML) return []
  return [
    {
      revision: 1,
      title: String(doc.title),
      key: "",
      createdOn: "",
      trigger: "baseline",
      summary: revisionSummary([], localContent(doc))!,
      deliveries: [],
    },
  ]
}

export async function appendLocalRevision(
  existing: DocumentConfig | undefined,
  saved: DocumentConfig,
  trigger: RevisionInfo["trigger"],
  write: (key: string, content: RevisionContent) => Promise<void>
) {
  const revisions = existing ? [...localRevisions(existing)] : []
  const previous = existing?.publicationHTML ? localContent(existing) : []
  const content = localContent(saved)
  // Missing folder IDs alone are not a published content change.
  const comparable =
    previous.some((item) => item.fields["目录"]) &&
    !previous.some((item) => item.kind === "folder")
      ? content.filter((item) => item.kind !== "folder")
      : content
  const summary = revisionSummary(previous, comparable)
  if (summary) {
    // Immutable payloads are written first. The document and pending deliveries
    // become visible together on the subsequent workspace write.
    if (revisions[0] && !revisions[0].key) {
      revisions[0] = { ...revisions[0], key: "publication-revision." + uuid() }
      await write(revisions[0].key, previous)
    }
    const key = "publication-revision." + uuid()
    await write(key, content)
    revisions.unshift({
      revision: revisions.length + 1,
      key,
      title: String(saved.title),
      createdOn: new Date().toISOString(),
      trigger,
      summary,
      deliveries: readPublicationOptions(saved.options).channelIDs.map(
        (channelID) => ({
          channelID,
          eventId: uuid(),
          status: "pending",
          attempts: 0,
        })
      ),
    })
  }
  return { revisions, changed: !!summary }
}

export async function localRevisionContent(
  doc: DocumentConfig,
  number: number
) {
  const revision = localRevisions(doc).find(
    (entry) => entry.revision === number
  )
  if (revision && !revision.key) return localContent(doc)
  if (revision?.key.startsWith("publication-revision.")) {
    const saved = await readRevision(revision.key)
    if (saved) return saved
  }
  throw new Error("历史版本不存在")
}

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
function renderFields(item: HistoryEntry, compare: boolean) {
  const rows = historyFieldRows(item, compare).map(
    ({ name, values, changed }) => {
      const cells = values.map((value, index) => {
        const style =
          changed && value !== undefined
            ? index
              ? ' class="added"'
              : ' class="removed"'
            : ""
        return `<pre${style}>${escape(value ?? "—")}</pre>`
      })
      return `<b>${escape(name)}</b>${cells.join("")}`
    }
  )
  if (!compare) return `<article>${rows.join("")}</article>`
  const headings = [item.before, item.after].map(
    (side) => `<strong>${escape(side?.name ?? "—")}</strong>`
  )
  return `<section>${headings.join("")}${rows.join("")}</section>`
}

function renderBranch(node: HistoryBranch, compare: boolean): string {
  const items = node.entries.map((item) => {
    const label = compare && item.label ? item.label + " · " : ""
    const method = compare && item.method ? item.method + " " : ""
    const origin = item.from
      ? " · 原位置：" + item.from
      : item.pathChange
        ? " · " + item.pathChange
        : ""
    const edits = item.edits?.length ? " · " + item.edits.join("、") : ""
    const heading = escape(label + method + item.name + edits + origin)
    const style = item.from ? ' class="moved"' : ""
    if (item.inline) return `<p${style}>${heading}</p>`
    const content = renderFields(item, compare)
    return `<details><summary${style}>${heading}</summary>${content}</details>`
  })
  for (const folder of node.folders.values()) {
    const heading = [
      folder.status,
      folder.name,
      branchSummary(folder),
      folder.from && "原位置：" + folder.from,
    ]
      .filter((value): value is string => !!value)
      .map(escape)
      .join(" · ")
    const style = folder.from ? ' class="moved"' : ""
    const children = renderBranch(folder, compare)
    items.push(
      children
        ? `<details><summary${style}>${heading}</summary>${children}</details>`
        : `<p${style}>${heading}</p>`
    )
  }
  return items.join("")
}

export async function historyHTML(doc: DocumentConfig, route: string) {
  if (
    !readPublicationOptions(doc.options).shareHistory ||
    !/^history(?:\/\d+(?:\/\d+)?)?$/.test(route)
  )
    throw new Error("历史版本不可用")
  const base = "/docs/" + encodeURIComponent(doc.id)
  const versions = localRevisions(doc)
  const [, selected, before] = route.split("/")
  const links = versions
    .map(
      ({ revision, createdOn, summary }) =>
        `<li><a href="${base}/history/${revision}">第 ${revision} 版</a> · ${escape(createdOn || "初始快照")} · ${escape(revisionMessage(summary))}
      ${selected && revision !== Number(selected) ? `<a href="${base}/history/${selected}/${revision}">与第 ${selected} 版对比</a>` : ""}</li>`
    )
    .join("")
  let body = ""
  let title = String(doc.title)
  if (selected) {
    const current = await localRevisionContent(doc, Number(selected))
    const previous = before
      ? await localRevisionContent(doc, Number(before))
      : []
    const tree = historyTree(previous, current, !!before)
    title = tree.document?.name ?? title
    body =
      (before
        ? `<h2>第 ${before} 版 → 第 ${selected} 版</h2>`
        : `<h2>正在查看第 ${selected} 版</h2>`) +
      (renderBranch(tree, !!before) || (before ? "内容相同" : ""))
  }
  return {
    html: `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>历史记录 · ${escape(title)}</title><style>
    body{max-width:64rem;margin:2rem auto;padding:0 1rem;font:16px/1.7 system-ui;overflow-wrap:anywhere}
    .moved{color:#2563eb}summary{cursor:pointer;padding:.5rem 0;border-bottom:1px solid #8885}details details{margin-left:1rem}
    article,section{border-top:1px solid #8885;padding:1rem}section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem}
    section b{grid-column:1/-1}section pre{background:#8881;padding:.5rem;margin:0;border-radius:.25rem}
    section .removed{background:#d44a4a12}section .added{background:#36ab7015}
    pre{white-space:pre-wrap;margin:.25rem 0 1rem}ul{max-height:15rem;overflow:auto}
    </style><a href="${base}">返回最新版</a><h1>历史记录 · ${escape(title)}</h1><ul>${links}</ul>${body}</html>`,
  }
}
