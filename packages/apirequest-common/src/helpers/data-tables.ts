import Papa from "papaparse"
import { workbenchMcpAPI, workbenchSchedulesAvailable } from "./workbench-mcp"

export type Column = {
  name: string
  type: string
  required?: boolean
  unique?: boolean
  values?: string[]
  default?: unknown
}
export type Table = {
  id: string
  name: string
  code: string
  folder: string
  version: number
  fields: Column[]
  ttlHours: number
  order: number
  counts?: { rows: number; files: number }
}
export const types: Record<string, string> = {
  text: "文本",
  integer: "整数",
  decimal: "精确小数",
  boolean: "布尔",
  time: "日期时间",
  enum: "枚举",
  json: "JSON",
  file: "文件",
  relation: "关联本表记录",
}
export async function tablesAPI(cmd: Record<string, unknown>): Promise<any> {
  if (workbenchSchedulesAvailable()) return workbenchMcpAPI("tables", cmd)
  const { invoke } = await import("@tauri-apps/api/core")
  return invoke("workbench_data", { action: cmd })
}
export function convert(v: any, f: Column) {
  if (v == null || v === "") return null
  if (f.type === "integer") return Number(v)
  if (f.type === "boolean" && ["true", "false"].includes(String(v)))
    return String(v) === "true"
  if (f.type === "json") return JSON.parse(v)
  return v
}
export function importRows(input: string, csv: boolean, fields: Column[]) {
  const parsed = csv
    ? Papa.parse<Record<string, string>>(input, {
        header: true,
        skipEmptyLines: true,
      })
    : null
  if (parsed?.errors.length) throw Error(parsed.errors[0].message)
  const rows = parsed?.data ?? JSON.parse(input)
  if (!Array.isArray(rows) || !rows.length) throw Error("至少导入一条记录")
  return rows.map((r) => {
    const data: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r)) {
      const f = fields.find((f) => f.name === k)
      if (!f) throw Error("未知字段 " + k)
      data[k] = csv ? convert(v, f) : v
    }
    return data
  })
}
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.download = name
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export function exportRows(rows: any[], table: Table, csv: boolean) {
  const values = rows.map((row) =>
    Object.fromEntries(table.fields.map((f) => [f.name, row[f.name] ?? null]))
  )
  const text = csv
    ? Papa.unparse(
        values.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => [
              k,
              v != null && typeof v === "object" ? JSON.stringify(v) : v,
            ])
          )
        ),
        { escapeFormulae: true }
      )
    : JSON.stringify(values, null, 2)
  saveFile(
    new Blob([text], { type: csv ? "text/csv" : "application/json" }),
    table.code + (csv ? ".csv" : ".json")
  )
}
