// 宿主在同一 SQLite 事务内逐条执行写操作，失败由 Rust 丢弃整个事务。
const writes = tableWriteOps
const reads = [...tableReadOps, "download"]
function command(input, source, config, now) {
  const c = JSON.parse(input),
    limits = JSON.parse(config)
  const owner = source === "owner",
    op = c.op
  if (!owner && ![...reads, ...writes, "upload"].includes(op))
    throw Error("无效脚本操作")
  const run = (s) => tableCommand(s, c, now, uuid, source)
  if (op === "exportTables") return stringify(exportTables(c.options, limits))
  if (op === "importTables")
    return stringify(importTables(c.entries, limits, now))
  if (op === "retention") return stringify(policy())
  if (op === "saveRetention") return stringify(savePolicy(c))
  if (op === "tables") return stringify(catalog())
  if (op === "catalog" || op === "folder") {
    const result = run({
      tables: catalog(),
      folders: sql(
        "SELECT json_quote(path) FROM data_folders ORDER BY position"
      ),
    })
    if (op === "catalog") return stringify({ ...result, limits })
    folders(result.folders)
    for (const { code, folder } of result.moved)
      sql(
        "UPDATE data_tables SET meta=json_set(meta,'$.folder',?),version=version+1,schema_version=schema_version+1 WHERE code=?",
        folder,
        code
      )
    return stringify(result.folders)
  }
  if (op === "create") {
    const meta = run({ meta: { id: uuid(), version: 1 }, rows: [] })
    sql(
      "INSERT INTO data_tables(id,code,meta) VALUES(?,?,?)",
      meta.id,
      meta.code,
      stringify(meta)
    )
    return stringify(meta)
  }
  if (typeof c.table !== "string") throw Error("缺少表代码")
  const meta = first(
    "SELECT json_set(meta,'$.version',version) FROM data_tables WHERE code=?",
    c.table
  )
  if (!meta) throw Error("未找到表")
  const t = meta.id,
    iso = new Date(now).toISOString()
  const bump = () =>
    sql("UPDATE data_tables SET version=version+1 WHERE id=?", t)
  const row = (id) =>
    first("SELECT value FROM data_rows WHERE t=? AND id=?", t, id)
  function state() {
    return {
      meta,
      byteLength,
      rows: [],
      changes: [],
      files: [],
      keys: [],
      dirty: new Set(),
      recordMiB: limits.recordMiB,
      queryRows: limits.queryRows,
      lookup: (id) =>
        first(
          "SELECT value FROM data_rows WHERE t=? AND id=? AND " + active,
          t,
          id,
          iso
        ),
      hasFile: (id) =>
        first("SELECT 1 FROM data_files WHERE t=? AND id=?", t, id),
      duplicate: (f, v, id) =>
        first(
          "SELECT 1 FROM data_rows WHERE t=? AND id<>? AND " +
            active +
            " AND " +
            equality(f) +
            " LIMIT 1",
          t,
          id,
          iso,
          f.name,
          encode(f, v)
        ),
      referenced: (id) =>
        meta.fields.some(
          (f) =>
            f.type === "relation" &&
            first(
              "SELECT 1 FROM data_rows WHERE t=? AND id<>? AND " +
                active +
                " AND value->>?=? LIMIT 1",
              t,
              id,
              iso,
              f.name,
              id
            )
        ),
    }
  }
  if (op === "usage") return stringify(usage(t, iso))
  if (op === "cleanup" || op === "cleanupPreview") {
    const result = prune(meta, c, now)
    if (op === "cleanup" && result) bump()
    return stringify(result)
  }
  if (op === "get") return stringify(run(state()))
  if (["find", "findOne", "count"].includes(op))
    return stringify(query(state(), c, now))
  if (op === "files")
    return stringify(
      sql(
        `SELECT json_object('id',id,'name',name,'mime',mime,'size',length(bytes),'created',created)
 FROM data_files WHERE t=? AND (? OR id IN(SELECT value FROM json_each(?)))`,
        t,
        !Array.isArray(c.ids),
        stringify(c.ids ?? [])
      )
    )
  if (op === "history") {
    const { offset = 0, limit = Math.min(50, limits.queryRows) } = c
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > limits.queryRows
    )
      throw Error("历史分页无效")
    return stringify(
      sql(
        "SELECT value FROM data_changes WHERE t=? ORDER BY seq DESC LIMIT ? OFFSET ?",
        t,
        limit,
        offset
      )
    )
  }
  if (op === "clear" || op === "drop") {
    if (c.id !== t || c.ifVersion !== meta.version) throw Error("版本冲突")
    if (op === "drop") {
      sql("DELETE FROM data_tables WHERE id=?", t)
      return stringify({ deleted: true })
    }
  }
  if (op === "schema") {
    const next = run({ ...state(), meta: { ...meta } })
    // 只将正在校验的行传给引擎，唯一键、关联和附件通过 SQL 查找。
    for (const f of next.fields.filter((x) => x.unique)) {
      const key =
        f.type === "decimal" ? "apr_decimal_key(value->>?)" : "value->?"
      if (
        first(
          "SELECT 1 FROM data_rows WHERE t=? AND " +
            active +
            " AND value->>? IS NOT NULL GROUP BY " +
            key +
            " HAVING count(*)>1 LIMIT 1",
          t,
          iso,
          f.name,
          f.name
        )
      )
        throw Error("唯一键冲突 " + f.name)
    }
    let last = ""
    for (;;) {
      const page = sql(
        "SELECT value FROM data_rows WHERE t=? AND id>? ORDER BY id LIMIT 64",
        t,
        last
      )
      if (!page.length) break
      const s = {
        ...state(),
        meta: { ...meta },
        rows: page,
        uniqueChecked: true,
      }
      run(s)
      last = page.at(-1).id
    }
    sql(
      "UPDATE data_tables SET meta=?,version=version+1,schema_version=schema_version+1 WHERE id=?",
      stringify(next),
      t
    )
    next.version++
    return stringify(next)
  }
  if (op === "clear" || op === "expire") {
    const filter =
      op === "clear" ? "t=?" : "t=? AND expires IS NOT NULL AND expires<=?"
    const args = op === "clear" ? [t] : [t, iso]
    const count = first(
      "SELECT count(*) FROM data_rows WHERE " + filter,
      ...args
    )
    if (count) {
      sql(
        `INSERT INTO data_changes(t,value)
      SELECT t,json_object('id',apr_uuid(),'rowId',id,'source','owner','action',?,
       'version',(value->>'version')+1,'time',?,'before',json(value),'after',null,
       'changed',(SELECT json_group_array(key) FROM json_each(value)
       WHERE key IN (SELECT value FROM json_each(?)))) FROM data_rows WHERE ` +
          filter,
        op,
        iso,
        stringify(meta.fields.map((f) => f.name)),
        ...args
      )
      sql("DELETE FROM data_rows WHERE " + filter, ...args)
    }
    let changed = count
    if (op === "expire") {
      changed += prune(meta, c, now)
      const cutoff = now - limits.unusedHours * 3600000
      if (
        first(
          "SELECT 1 FROM data_files WHERE t=? AND created<? LIMIT 1",
          t,
          cutoff
        )
      ) {
        sql(
          "DELETE FROM data_files WHERE t=? AND created<? AND " + unreferenced,
          t,
          cutoff,
          t,
          t,
          t,
          t
        )
        changed += first("SELECT changes()")
      }
    }
    if (changed) bump()
    return stringify(count)
  }
  function write(cmd) {
    const s = state()
    let target
    if (cmd.op === "restore") {
      s.restoreChange = first(
        "SELECT value FROM data_changes WHERE t=? AND id=?",
        t,
        cmd.change
      )
      const id = s.restoreChange?.rowId
      s.restoreVersion = first(
        "SELECT value->'version' FROM data_changes WHERE t=? AND row_id=? ORDER BY seq DESC LIMIT 1",
        t,
        id
      )
      target = row(id)
    } else if (cmd.op === "upsert") {
      const f = meta.fields.find((f) => f.unique && f.name === cmd.key)
      const v = cmd.data?.[cmd.key]
      if (f && v != null)
        target = first(
          "SELECT value FROM data_rows WHERE t=? AND " +
            active +
            " AND " +
            equality(f) +
            " LIMIT 1",
          t,
          iso,
          f.name,
          encode(f, v)
        )
    } else if (cmd.op === "insert" && typeof cmd.idempotencyKey === "string") {
      const k = first(
        `SELECT json_object('id',row_id,'source',source,'key',key,'payload',payload)
       FROM data_keys WHERE t=? AND source=? AND key=?`,
        t,
        source,
        cmd.idempotencyKey
      )
      if (k && s.lookup(k.id)) s.keys.push(k)
    } else if (cmd.id) target = row(cmd.id)
    if (target) s.rows.push(target)
    const result = tableCommand(s, cmd, now, uuid, source)
    for (const change of s.changes) {
      if (change.after) putRow(t, change.after)
      else sql("DELETE FROM data_rows WHERE t=? AND id=?", t, change.rowId)
      putChange(t, change)
      modified = true
    }
    for (const k of s.keys) if (s.dirty.has(k.id)) putKey(t, k)
    return result
  }
  let modified = false
  function apply(cmd) {
    if (cmd.op !== "insertMany") return write(cmd)
    if (!Array.isArray(cmd.items)) throw Error("导入内容无效")
    return cmd.items.map((data) => write({ op: "insert", data }))
  }
  if (
    op === "batch" &&
    (!Array.isArray(c.items) || c.items.some((x) => !writes.includes(x.op)))
  )
    throw Error("无效批处理")
  if (![...writes, "batch", "restore"].includes(op)) throw Error("未知操作")
  const out = op === "batch" ? c.items.map(apply) : apply(c)
  if (modified) bump()
  return stringify(out)
}
