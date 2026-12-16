import { workbenchLimit } from "./service-capacity"
import type { HistoryBranch } from "./publication-history-tree"
export * from "./publication-history-tree"
import { z } from "zod"

const storedPublicationOptions = z.object({
  shareHistory: z.boolean(),
  channelIDs: z.array(z.string().min(1).max(200)),
})
// 调低发送渠道数只约束新写入，读取历史文档时保留已有渠道和分享开关。
export const publicationOptions = storedPublicationOptions.refine(
  ({ channelIDs }) => channelIDs.length <= workbenchLimit("notificationChannels"),
  { path: ["channelIDs"] }
)
export type PublicationOptions = z.infer<typeof publicationOptions>

export function readPublicationOptions(value: unknown): PublicationOptions {
  const parsed = storedPublicationOptions.safeParse(value)
  return parsed.success
    ? { ...parsed.data, channelIDs: [...new Set(parsed.data.channelIDs)] }
    : { shareHistory: false, channelIDs: [] }
}

// Only display fields go into historical snapshots. Never retain workspace objects here.
export type RevisionItem = {
  id: string
  kind: "request" | "folder" | "document"
  name: string
  fields: Record<string, string>
}
export type RevisionContent = RevisionItem[]
export type RevisionSummary = {
  added: number
  modified: number
  removed: number
  moved: number
  documentChanged: boolean
}
export type RevisionDelivery = {
  channelID: string
  eventId: string
  status: "pending" | "failed" | "sent" | "skipped"
  attempts: number
  error?: string
}
export type RevisionInfo = {
  revision: number
  createdOn: string
  trigger: "publish" | "refresh" | "settings" | "baseline"
  summary: RevisionSummary
  deliveries?: RevisionDelivery[]
}
export type PublicationHistory = {
  options?: PublicationOptions
  revisions: RevisionInfo[]
}

export function revisionMessage(summary: RevisionSummary) {
  const { added, modified, moved = 0, removed } = summary
  return added + modified + moved + removed
    ? `新增 ${added} · 修改 ${modified}${moved ? " · 移动 " + moved : ""} · 移除 ${removed}`
    : "文档信息或目录已更新"
}

export function revisionPayload(
  publicationId: string,
  title: string,
  info: RevisionInfo,
  eventId: string,
  source: "web" | "desktop",
  url: string,
  tree: HistoryBranch,
  shareHistory: boolean
) {
  return {
    event:
      info.trigger === "publish"
        ? "documentation.published"
        : "documentation.updated",
    eventId,
    source,
    publicationId,
    title,
    revision: info.revision,
    publishedAt: info.createdOn,
    summary: tree.summary ?? info.summary,
    changes: notificationChanges(tree),
    url,
    ...(shareHistory && info.revision > 1
      ? {
          historyUrl:
            source === "desktop"
              ? url + "/history/" + info.revision + "/" + (info.revision - 1)
              : url + "?history=" + info.revision,
        }
      : {}),
  }
}
export async function deliverRevision(
  delivery: RevisionDelivery,
  send: () => Promise<void>
): Promise<RevisionDelivery> {
  for (let attempt = 1; ; attempt++) {
    const attempts = delivery.attempts + attempt
    try {
      await send()
      return { ...delivery, attempts, status: "sent", error: undefined }
    } catch (cause) {
      const failure = (cause ?? {}) as { retryable?: boolean; reason?: string }
      if (attempt === 3 || failure.retryable === false)
        return {
          ...delivery,
          attempts,
          status: "failed",
          error: failure.reason || "发送失败，请检查网络和渠道配置",
        }
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    }
  }
}

type NotificationChange = {
  kind: RevisionItem["kind"]
  name: string
  action: "added" | "modified" | "removed" | "moved" | "renamed" | "context"
  previousName?: string
  from?: string
  method?: string
  edits?: string[]
  count?: number
  children?: NotificationChange[]
}

// Only this projection leaves the workspace. Do not serialize HistoryEntry's snapshots.
function notificationChanges(node: HistoryBranch): NotificationChange[] {
  const changes: NotificationChange[] = []
  for (const { before, after, from, method, edits } of node.entries) {
    const item = (after ?? before)!
    if (item.kind === "folder" || (item.kind === "document" && !before))
      continue
    const renamed = before && after && before.name !== after.name
    changes.push({
      kind: item.kind,
      name: item.name,
      method,
      from,
      previousName: renamed ? before.name : undefined,
      action: !before
        ? "added"
        : !after
          ? "removed"
          : from
            ? "moved"
            : renamed && !edits?.length
              ? "renamed"
              : "modified",
      edits: edits?.length ? edits : undefined,
    })
  }
  for (const folder of node.folders.values()) {
    const description = folder.entries.some(
      (e) => (e.after ?? e.before)?.kind === "folder" && e.before && e.after
    )
    changes.push({
      kind: "folder",
      name: folder.currentName ?? folder.name,
      previousName: folder.previousName,
      from: folder.from,
      action: folder.from
        ? "moved"
        : folder.previousName
          ? "renamed"
          : folder.status === "新增"
            ? "added"
            : folder.status === "移除"
              ? "removed"
              : description
                ? "modified"
                : "context",
      edits: description ? ["目录说明变更"] : undefined,
      count: folder.count,
      children: notificationChanges(folder),
    })
  }
  return changes
}

const markers = {
  added: "🟢 新增",
  modified: "🟠 修改",
  removed: "🔴 移除",
  moved: "🔵 移动",
  renamed: "🟠",
  context: "",
}
function line(value: string, max = 96) {
  const text = Array.from(
    value
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replaceAll("<", "＜")
      .replaceAll(">", "＞")
  )
  return text.length > max
    ? text.slice(0, max - 1).join("") + "…"
    : text.join("")
}

// Keep complete rows, including the old location, within the bot message budget.
function treeText(changes: NotificationChange[]) {
  const rows: string[] = []
  let hidden = 0,
    shown = 0,
    bytes = 0
  const encoder = new TextEncoder()
  function visit(nodes: NotificationChange[], prefix: string) {
    nodes.forEach((node, i) => {
      const last = i === nodes.length - 1
      const folder = node.kind === "folder"
      const indent = prefix + (last ? "   " : "│  ")
      const rename =
        node.previousName && !node.from
          ? "（原" + line(node.previousName) + "）"
          : ""
      const count = folder && node.count ? " · " + node.count + " 个接口" : ""
      const label = [
        markers[node.action],
        folder ? "📁" : node.method,
        line(node.name) + rename + count,
      ]
        .filter(Boolean)
        .join(" ")
      const text = [
        prefix + (last ? "└─ " : "├─ ") + label,
        node.from && indent + "原位置：" + line(node.from, 180),
        node.edits?.length && indent + node.edits.join("、"),
      ]
        .filter(Boolean)
        .join("\n")
      const size = encoder.encode(JSON.stringify(text)).length
      if (hidden || shown >= 15 || rows.length >= 45 || bytes + size > 11500) {
        if (node.action !== "context") hidden++
      } else {
        rows.push(text)
        bytes += size
        if (!folder) shown++
      }
      if (node.children) visit(node.children, indent)
    })
  }
  visit(changes, "")
  if (hidden) rows.push("还有 " + hidden + " 项变更未展开")
  return rows.join("\n")
}

export function revisionNotificationCard(
  payload: ReturnType<typeof revisionPayload>
) {
  const { title, revision, summary, url, historyUrl, changes, publishedAt } =
    payload
  const plain = (content: string) => ({ tag: "plain_text", content })
  const block = (content: string) => ({ tag: "div", text: plain(content) })
  const button = (label: string, link: string, type: string) => ({
    tag: "button",
    text: plain(label),
    type,
    behaviors: [{ type: "open_url", default_url: link }],
  })
  const stats =
    payload.event === "documentation.published"
      ? "首次发布 · " + summary.added + " 个接口"
      : summary.added + summary.modified + summary.moved + summary.removed
        ? [
            markers.added + " " + summary.added,
            markers.modified + " " + summary.modified,
            ...(summary.moved ? [markers.moved + " " + summary.moved] : []),
            markers.removed + " " + summary.removed,
          ].join("   ")
        : revisionMessage(summary)
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "blue",
      title: plain(
        "APIRequest · " + line(title, 80) + " · 第 " + revision + " 版"
      ),
    },
    body: {
      elements: [
        block(stats),
        ...(changes.length ? [{ tag: "hr" }, block(treeText(changes))] : []),
        block(publishedAt),
        button("查看文档", url, "primary"),
        ...(historyUrl ? [button("查看完整变更", historyUrl, "default")] : []),
      ],
    },
  }
}
