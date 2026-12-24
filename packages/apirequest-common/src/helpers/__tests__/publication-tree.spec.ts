import { expect, it } from "vitest"
import {
  historyTree,
  revisionPayload,
  revisionNotificationCard,
  revisionSummary,
  type RevisionContent,
  type RevisionItem,
} from "@apirequest/data"

function dir(id: string, path: string): RevisionItem {
  return {
    kind: "folder",
    id,
    name: path.split(" / ").at(-1)!,
    fields: { 目录: path },
  }
}
function req(id: string, path: string, name = id): RevisionItem {
  return {
    kind: "request",
    id,
    name,
    fields: { 目录: path, 请求: "GET https://private.test/?token=private" },
  }
}
function notification(
  before: RevisionContent,
  after: RevisionContent,
  shareHistory = true
) {
  const tree = historyTree(before, after, true)
  const payload = revisionPayload(
    "doc",
    "订单",
    {
      revision: 2,
      hash: "0123456789abcdef01234567",
      summary: tree.summary!,
      createdOn: "2026-12-15",
      trigger: "refresh",
    },
    "event",
    "web",
    "https://example.test/view/doc/current",
    tree,
    shareHistory
  )
  return {
    payload,
    tree,
    card: JSON.stringify(revisionNotificationCard(payload)),
  }
}
it("reports one moved subtree and only its independently edited descendants", () => {
  const snapshot = (parent: string) => {
    const path = parent + " / 对账单"
    const leaf = path + " / 每日"
    const rows = Array.from({ length: 100 }, (_, i) => req("查询" + i, leaf))
    if (parent === "财务") {
      rows[42].fields["请求体"] = "private"
      rows[42].fields["参数"] = JSON.stringify([
        { key: "page", value: "secret" },
      ])
    }
    return [
      dir("orders", "订单"),
      dir("finance", "财务"),
      dir("bills", path),
      dir("daily", leaf),
      ...rows,
    ]
  }
  const { payload, card } = notification(snapshot("订单"), snapshot("财务"))
  expect(payload.summary).toMatchObject({
    moved: 1,
    modified: 1,
    added: 0,
    removed: 0,
  })
  expect(payload.changes).toHaveLength(1)
  expect(payload.changes[0]).toMatchObject({ name: "财务", count: 100 })
  expect(payload.changes[0].children).toMatchObject([
    {
      name: "对账单",
      action: "moved",
      from: "订单",
      count: 100,
      children: [
        {
          name: "每日",
          children: [
            {
              name: "查询42",
              action: "modified",
              edits: ["新增参数 page", "请求体变更"],
            },
          ],
        },
      ],
    },
  ])
  expect(card).toContain("原位置：订单")
  expect(card).toContain("查看完整变更")
  expect(JSON.stringify(payload) + card).not.toMatch(/secret|private|查询99/)
})
it("reports a moved, renamed and edited API only once under its new parent", () => {
  const a = dir("a", "订单")
  const b = dir("b", "售后")
  const endpoint = req("id", "售后", "退款进度")
  endpoint.fields["响应示例"] = "private"
  const { payload, card, tree } = notification(
    [a, req("id", "订单", "退款状态"), b],
    [a, b, endpoint],
    false
  )
  expect(payload.summary).toMatchObject({
    moved: 1,
    modified: 0,
    added: 0,
    removed: 0,
  })
  expect(payload.changes).toMatchObject([
    {
      name: "售后",
      children: [
        {
          action: "moved",
          name: "退款进度",
          from: "订单 / 退款状态",
          previousName: "退款状态",
          edits: ["响应示例变更"],
        },
      ],
    },
  ])
  expect(tree.folders.get("id:b")?.entries[0].inline).toBe(false)
  expect(card).toContain("🔵 移动 GET 退款进度")
  expect(card).not.toMatch(/查看完整变更|private/)
  expect(payload.historyUrl).toBeUndefined()
})
it("compares parent IDs even when two sibling folders have the same name", () => {
  const a = dir("a", "同名")
  const b = dir("b", "同名")
  const row = req("r", "同名")
  expect(revisionSummary([a, row, b], [a, b, row])?.moved).toBe(1)
  expect(revisionSummary([a, row, b], [a, row, b])).toBeUndefined()
  const { payload } = notification([a, row], [b, req("new", "同名", "r")])
  expect(payload.summary).toMatchObject({ moved: 0, added: 1, removed: 1 })
})
it("keeps removed entries inside a moved directory without showing it twice", () => {
  const a = dir("a", "订单"),
    b = dir("b", "财务")
  const { payload } = notification(
    [a, dir("c", "订单 / 支付"), req("r", "订单 / 支付"), b],
    [a, b, dir("c", "财务 / 支付")]
  )
  expect(payload.changes).toHaveLength(1)
  expect(payload.changes[0].children).toMatchObject([
    { action: "moved", children: [{ action: "removed" }] },
  ])
})
it("limits Feishu to 15 APIs, leaves JSON complete and preserves links on large trees", () => {
  const rows = Array.from({ length: 101 }, (_, i) =>
    req(String(i), "", "查询" + i + "长".repeat(500))
  )
  const { card, payload } = notification([], rows)
  expect(payload.changes).toHaveLength(101)
  expect(card.match(/新增 GET/g)).toHaveLength(15)
  expect(card).toContain("还有 86 项变更未展开")
  expect(card).toContain("current/0123456789abcdef01234567")
  expect(new TextEncoder().encode(card).length).toBeLessThan(18000)
})
