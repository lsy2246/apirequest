// 每次请求只选择一次记录，同一选择器下的多个字段始终来自同一行。
const sequence = new Map<string, number>()
type Query = (command: Record<string, unknown>) => Promise<any>
const pattern =
  /<<db\.([a-zA-Z]\w*)\.(first|last|random|next|id_[\w-]+|where_[\w-]+)\.([a-zA-Z]\w*)>>/g
export function encodeDataWhere(field: string, value: unknown) {
  const raw = new TextEncoder().encode(JSON.stringify({ [field]: value }))
  return (
    "where_" +
    btoa(Array.from(raw, (b) => String.fromCharCode(b)).join(""))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")
  )
}
export async function selectDataRow(
  table: string,
  selector: string,
  query: Query
) {
  if (selector.startsWith("id_"))
    return query({ op: "get", table, id: selector.slice(3) })
  const where = selector.startsWith("where_")
    ? JSON.parse(
        new TextDecoder().decode(
          Uint8Array.from(
            atob(selector.slice(6).replace(/-/g, "+").replace(/_/g, "/")),
            (s) => s.charCodeAt(0)
          )
        )
      )
    : {}
  let offset = 0
  if (selector === "random" || selector === "next") {
    const count = await query({ op: "count", table })
    if (!count) return null
    offset =
      selector === "random"
        ? Math.floor(Math.random() * count)
        : (sequence.get(table) ?? 0) % count
    if (selector === "next") sequence.set(table, offset + 1)
  }
  return query({
    op: "findOne",
    table,
    where,
    desc: selector === "last",
    offset,
  })
}
export async function resolveDataVariables<
  T extends {
    key: string
    currentValue?: unknown
    initialValue?: unknown
    value?: unknown
  },
>(request: any, variables: T[], query: Query) {
  const refs = new Map<string, string>(),
    rows = new Map<string, any>()
  const used = new Set<string>()
  const visit = async (value: any): Promise<void> => {
    if (typeof value === "string") {
      for (const match of value.matchAll(/<<([^<>]+)>>/g)) used.add(match[1])
      for (const [token, table, selector, field] of value.matchAll(pattern)) {
        if (refs.has(token)) continue
        const key = table + "." + selector
        if (!rows.has(key))
          rows.set(key, await selectDataRow(table, selector, query))
        const row = rows.get(key)
        if (!row || !Object.prototype.hasOwnProperty.call(row, field))
          throw Error("数据引用未找到记录或字段 " + table + "." + field)
        refs.set(
          token,
          typeof row[field] === "string"
            ? row[field]
            : JSON.stringify(row[field])
        )
      }
    } else if (Array.isArray(value)) {
      for (const item of value) await visit(item)
    } else if (
      value &&
      typeof value === "object" &&
      Object.getPrototypeOf(value) === Object.prototype
    ) {
      for (const item of Object.values(value)) await visit(item)
    }
  }
  // 仅解析待发送参数。文档、示例、脚本正文及返回值不触发数据访问。
  for (const field of ["endpoint", "headers", "params", "body", "auth"])
    await visit(request[field])
  for (const v of variables)
    if (used.has(v.key))
      await visit(v.currentValue || v.value || v.initialValue)
  if (!refs.size) return variables
  const replace = (v: unknown) =>
    typeof v === "string" ? v.replace(pattern, (t) => refs.get(t) ?? t) : v
  const extra = Array.from(
    refs,
    ([token, value]) =>
      ({
        key: token.slice(2, -2),
        currentValue: value,
        initialValue: value,
        secret: false,
      }) as unknown as T
  )
  return [
    ...extra,
    ...variables.map(
      (v) =>
        ({
          ...v,
          currentValue: replace(v.currentValue),
          initialValue: replace(v.initialValue),
          ...("value" in v ? { value: replace(v.value) } : {}),
        }) as T
    ),
  ]
}
