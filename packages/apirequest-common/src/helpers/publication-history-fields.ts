import type { HistoryEntry } from "@apirequest/data"

const fieldOrder = [
  "目录",
  "请求",
  "参数",
  "请求体",
  "请求头",
  "认证方式",
  "请求变量",
  "查询",
  "变量",
  "环境",
  "响应示例",
  "预期响应",
  "说明",
]

// Snapshot key order can differ across storage engines and revisions.
export function historyFieldRows(item: HistoryEntry, compare: boolean) {
  const sides = compare ? [item.before, item.after] : [item.after]
  const keys = new Set(sides.flatMap((side) => Object.keys(side?.fields ?? {})))
  const ordered = fieldOrder.filter((key) => keys.delete(key))
  return [...ordered, ...keys].map((name) => {
    const values = sides.map((side) => side?.fields[name])
    return { name, values, changed: compare && values[0] !== values[1] }
  })
}
