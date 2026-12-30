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
import { tableFieldTypes } from "@apirequest/data"
export const types: Record<string, string> = tableFieldTypes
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
export function exportRows(table: Table, csv: boolean) {
  const parts: BlobPart[] = csv ? [] : ["["]
  let started = false
  return {
    append(rows: any[]) {
      if (!rows.length) return
      if (started) parts.push(csv ? "\r\n" : ",\n")
      const values = rows.map((row) =>
        Object.fromEntries(
          table.fields.map((f) => [f.name, row[f.name] ?? null])
        )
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
            { escapeFormulae: true, header: !started }
          )
        : JSON.stringify(values).slice(1, -1)
      parts.push(new Blob([text]))
      started = true
    },
    save() {
      if (!csv) parts.push("]")
      saveFile(
        new Blob(parts, { type: csv ? "text/csv" : "application/json" }),
        table.code + (csv ? ".csv" : ".json")
      )
    },
  }
}
