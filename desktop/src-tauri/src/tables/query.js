// 此上下文只加载仓库内的可信代码。所有输入值和 JSON 路径都使用参数绑定。
const sql = (statement, ...params) =>
  JSON.parse(database(statement, JSON.stringify(params)))
const first = (...args) => sql(...args)[0]
const stringify = JSON.stringify
const active = "(expires IS NULL OR expires>?)"
const equality = (field) =>
  field.type === "decimal" ? "apr_decimal_key(value->>?)=?" : "value->?=?"
const encode = (field, v) =>
  field.type === "decimal" ? decimalKey(v) : stringify(v)
function query(s, c, now) {
  tableCommand(s, c, now, uuid)
  const {
    where = {},
    sort = "createdAt",
    desc = true,
    search = "",
    select,
    limit = Math.min(50, s.queryRows),
    offset = 0,
  } = c
  const tests = ["t=?", active],
    args = [s.meta.id, new Date(now).toISOString()]
  const field = (name) => s.meta.fields.find((f) => f.name === name) ?? { name }
  for (const [name, w] of Object.entries(where)) {
    const f = field(name)
    if (w === null || typeof w !== "object" || Array.isArray(w)) {
      tests.push(w == null ? "value->?=?" : equality(f))
      args.push(name, w == null ? "null" : encode(f, w))
      continue
    }
    for (const [op, v] of Object.entries(w)) {
      const decimal = f.type === "decimal"
      const expr = decimal ? "apr_decimal_key(value->>?)" : "value->>?"
      if (op === "in") {
        const items = Array.isArray(v) ? v : []
        if (decimal) {
          tests.push(
            "(" +
              expr +
              " IN (SELECT value FROM json_each(?)) OR (? AND value->?='null'))"
          )
          args.push(
            name,
            stringify(items.filter((x) => x != null).map(decimalKey)),
            items.includes(null),
            name
          )
        } else {
          tests.push("value->? IN (SELECT value FROM json_each(?))")
          args.push(name, stringify(items.map((x) => stringify(x))))
        }
      } else {
        const operator = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[op]
        if (v == null) {
          tests.push("0")
          continue
        }
        tests.push(
          "json_type(value,?)=json_type(?) AND " + expr + operator + "?"
        )
        args.push("$." + name, stringify(v), name, decimal ? decimalKey(v) : v)
      }
    }
  }
  if (search) {
    tests.push("instr(lower(value),lower(?))>0")
    args.push(search)
  }
  const from = " FROM data_rows WHERE " + tests.join(" AND ")
  const total =
    c.op === "findOne" ? null : first("SELECT count(*)" + from, ...args)
  if (c.op === "count") return total
  const key =
    sort === "createdAt"
      ? "created"
      : sort === "id"
        ? "id"
        : field(sort).type === "decimal"
          ? "apr_decimal_key(value->>?)"
          : "value->>?"
  const dir = desc ? " DESC" : " ASC"
  if (key.includes("?")) args.push(sort)
  const projection = select
    ? `(SELECT json_group_object(j.key,json(data_rows.value->j.key))
      FROM json_each(data_rows.value) j WHERE j.key IN (SELECT value FROM json_each(?)))`
    : "value"
  if (select) args.unshift(stringify(select))
  const items = sql(
    "SELECT " +
      projection +
      from +
      " ORDER BY " +
      key +
      dir +
      ",id" +
      dir +
      " LIMIT ? OFFSET ?",
    ...args,
    c.op === "findOne" ? 1 : limit,
    offset
  )
  return c.op === "findOne" ? (items[0] ?? null) : { total, items }
}
function catalog() {
  return sql(`SELECT json_set(meta,'$.version',version,'$.counts',json_object(
 'rows',(SELECT count(*) FROM data_rows WHERE t=data_tables.id),
 'files',(SELECT count(*) FROM data_files WHERE t=data_tables.id))) FROM data_tables ORDER BY code`)
}
function folders(paths) {
  sql("DELETE FROM data_folders")
  for (const [i, path] of paths.entries())
    sql("INSERT INTO data_folders VALUES(?,?)", path, i)
}
function putRow(t, row) {
  sql(
    "INSERT INTO data_rows(t,id,value) VALUES(?,?,?) ON CONFLICT(t,id) DO UPDATE SET value=excluded.value",
    t,
    row.id,
    stringify(row)
  )
}
function putChange(t, change) {
  sql("INSERT INTO data_changes(t,value) VALUES(?,?)", t, stringify(change))
}
function putKey(t, k) {
  sql(
    `INSERT INTO data_keys(t,source,key,row_id,payload) VALUES(?,?,?,?,?)
 ON CONFLICT(t,source,key) DO UPDATE SET row_id=excluded.row_id,payload=excluded.payload`,
    t,
    k.source,
    k.key,
    k.id,
    k.payload
  )
}
function policy() {
  return (
    first(
      "SELECT value FROM store_values WHERE scope='local' AND namespace='data-catalog' AND key='retention'"
    ) ?? { revision: 0, values: tablePolicy() }
  )
}
function savePolicy(c) {
  const old = policy()
  if (c.revision !== old.revision || !c.values)
    throw Error("清理设置已变更，请重新加载")
  const next = { revision: old.revision + 1, values: tablePolicy(c.values) }
  sql(
    "INSERT OR REPLACE INTO store_values VALUES('local','data-catalog','retention',?)",
    stringify(next)
  )
  return next
}
function prune(meta, c, now) {
  const { revision, values } = policy()
  const auto = c.op === "expire"
  const at = c.op === "cleanup" ? c.preview?.at : now
  if (!Number.isSafeInteger(at) || at < 0 || at > now) throw Error("请重新预览")
  const t = meta.id,
    cut = tableCutoff(values, t, at, auto)
  if (!cut) {
    if (auto) return 0
    throw Error("已排除此表")
  }
  const ranked = `WITH ranked AS (
 SELECT seq,value->>'time' AS stamp,length(CAST(value AS BLOB)) AS size,
 row_number() OVER w AS pos,sum(length(CAST(value AS BLOB))) OVER w AS total
 FROM data_changes WHERE t=? WINDOW w AS (ORDER BY seq DESC))
 ,victims AS(SELECT * FROM ranked WHERE stamp<? OR (?>0 AND pos>?) OR (?>0 AND total>?)) `
  const args = [t, cut.date, cut.count, cut.count, cut.bytes, cut.bytes]
  const summary = first(
    ranked +
      "SELECT json_object('count',count(*),'bytes',coalesce(sum(size),0)) FROM victims",
    ...args
  )
  const preview = { ...summary, at, revision, version: meta.version, id: t }
  if (c.op === "cleanupPreview") return preview
  if (!auto && Object.keys(preview).some((k) => preview[k] !== c.preview[k]))
    throw Error("数据已变更，请重新预览")
  if (summary.count)
    sql(
      ranked +
        "DELETE FROM data_changes WHERE seq IN (SELECT seq FROM victims)",
      ...args
    )
  return summary.count
}
// 同时检查快照和当前记录。保留仍能由历史恢复的附件。
const unreferenced = `id NOT IN (
 SELECT j.value FROM data_rows r,json_each(r.value) j WHERE r.t=? AND j.type='text'
 UNION SELECT j.value FROM data_changes h,json_each(h.value,'$.before') j WHERE h.t=? AND j.type='text'
 UNION SELECT j.value FROM data_changes h,json_each(h.value,'$.after') j WHERE h.t=? AND j.type='text'
 UNION SELECT f.value->>'default' FROM data_tables d,json_each(d.meta,'$.fields') f WHERE d.id=? AND f.value->>'default' IS NOT NULL)`
function usage(t, iso) {
  const rows = first(
    `SELECT json_object('rows',count(*) FILTER(WHERE ` +
      active +
      `),'rowBytes',coalesce(sum(length(CAST(value AS BLOB))),0),'expired',count(*) FILTER(WHERE expires<=?)) FROM data_rows WHERE t=?`,
    iso,
    iso,
    t
  )
  const history = first(
    "SELECT json_object('history',count(*),'historyBytes',coalesce(sum(length(CAST(value AS BLOB))),0)) FROM data_changes WHERE t=?",
    t
  )
  const files = first(
    "SELECT json_object('files',count(*),'bytes',coalesce(sum(length(bytes)),0)) FROM data_files WHERE t=?",
    t
  )
  const unused = files.files
    ? first(
        "SELECT json_object('unused',count(*),'unusedBytes',coalesce(sum(length(bytes)),0)) FROM data_files WHERE t=? AND " +
          unreferenced,
        t,
        t,
        t,
        t,
        t
      )
    : { unused: 0, unusedBytes: 0 }
  return {
    ...rows,
    ...history,
    ...files,
    ...unused,
    totalBytes: rows.rowBytes + history.historyBytes + files.bytes,
  }
}
function parts(t, options) {
  const data = {}
  if (options.rows)
    data.rows = sql("SELECT value FROM data_rows WHERE t=? ORDER BY id", t)
  if (options.history)
    data.history = sql(
      "SELECT value FROM data_changes WHERE t=? ORDER BY seq",
      t
    )
  if (options.files)
    data.files = sql(
      "SELECT json_object('id',id,'name',name,'mime',mime,'base64',apr_encode(bytes)) FROM data_files WHERE t=? ORDER BY id",
      t
    )
  return data
}
function exportTables(input, limits) {
  const opts = tableOptions(input)
  const catalog = {
    folders: sql("SELECT json_quote(path) FROM data_folders ORDER BY position"),
  }
  if (opts.settings) catalog.settings = limits
  const entries = [tableEntry({}, catalog)]
  for (const meta of sql("SELECT meta FROM data_tables ORDER BY code"))
    entries.push(tableEntry(meta, parts(meta.id, opts)))
  return entries
}
function importTables(entries, limits, now) {
  const seen = new Set()
  for (const entry of entries) {
    if (seen.has(entry.id)) throw Error("重复的数据表")
    seen.add(entry.id)
    const data = entry.data
    if (entry.id === "table:@catalog") {
      if (
        !Array.isArray(data.folders) ||
        data.folders.some(
          (p) =>
            typeof p !== "string" ||
            p
              .split("/")
              .some(
                (x) => !x.trim() || x !== x.trim() || [".", ".."].includes(x)
              )
        )
      )
        throw Error("无效的数据表目录")
      folders([
        ...new Set([
          ...sql("SELECT json_quote(path) FROM data_folders ORDER BY position"),
          ...data.folders,
        ]),
      ])
      if (data.settings) {
        const saved = first(
          "SELECT value FROM store_values WHERE scope='local' AND namespace='data-catalog' AND key='limits'"
        )
        sql(
          "INSERT OR REPLACE INTO store_values VALUES('local','data-catalog','limits',?)",
          stringify({
            revision: (saved?.revision ?? 0) + 1,
            values: data.settings,
          })
        )
      }
      continue
    }
    const code = data.meta?.code,
      meta = first("SELECT meta FROM data_tables WHERE code=?", code)
    const t = meta?.id ?? uuid()
    const existing = meta
      ? parts(t, {
          rows: data.rows?.length,
          history: data.history?.length,
          files: data.files?.length,
        })
      : {}
    const index = (items = []) => new Map(items.map((r) => [r.id, r]))
    const current = meta
      ? {
          meta,
          populated: first(
            "SELECT EXISTS(SELECT 1 FROM data_rows WHERE t=?) OR EXISTS(SELECT 1 FROM data_changes WHERE t=?)",
            t,
            t
          ),
          rows: index(existing.rows),
          files: index(
            existing.files ??
              sql("SELECT json_object('id',id) FROM data_files WHERE t=?", t)
          ),
          history: index(existing.history),
        }
      : undefined
    const plan = planTable(entry, current, limits, now, uuid)
    sql(
      "INSERT INTO data_tables(id,code,meta) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET meta=excluded.meta,version=version+1,schema_version=schema_version+1",
      t,
      code,
      stringify({ ...plan.meta, id: t })
    )
    for (const f of plan.files) {
      if (
        first("SELECT length(apr_decode(?))", f.base64) >
        limits.fileMiB * 1048576
      )
        throw Error("文件过大")
      sql(
        "INSERT INTO data_files VALUES(?,?,?,?,?,apr_decode(?))",
        t,
        f.id,
        f.name,
        f.mime,
        now,
        f.base64
      )
    }
    for (const r of plan.rows) putRow(t, r)
    for (const h of plan.history) putChange(t, h)
  }
  return true
}
