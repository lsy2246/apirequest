// 只在升级事务中加载，失败回滚旧快照和附件。
function migrate() {
  const values = " FROM store_values WHERE scope='local' AND namespace=?"
  const read = (ns, key) =>
    first("SELECT value" + values + " AND key=?", ns, key)
  const remove = (ns, key) => sql("DELETE" + values + " AND key=?", ns, key)
  const paths = read("data-catalog", "folders")
  if (paths) {
    folders(paths)
    remove("data-catalog", "folders")
  }
  for (const code of sql("SELECT json_quote(key)" + values, "data-tables")) {
    const {
      meta,
      rows,
      changes = [],
      files = [],
      keys = [],
    } = read("data-tables", code)
    const t = meta.id,
      ns = "data-history-" + t
    delete meta.task
    delete meta.history
    delete meta.grants
    delete meta.scriptFiles
    delete meta.counts
    const taken = new Set(meta.fields.map((f) => f.name))
    const splitters = []
    for (const field of [...meta.fields]) {
      if (!["files", "file"].includes(field.type)) continue
      field.type = "file"
      let suffix = 1
      const names = [field.name]
      const split = (obj, k) => {
        if (!Array.isArray(obj?.[k])) return
        const ids = obj[k]
        obj[k] = ids[0] ?? null
        for (let i = 1; i < ids.length; i++) {
          if (!names[i]) {
            let name
            do {
              const tail = "_" + ++suffix
              name = field.name.slice(0, 63 - tail.length) + tail
            } while (taken.has(name))
            taken.add(name)
            names.push(name)
            meta.fields.push({
              name,
              type: "file",
              ...(obj === field ? { default: ids[i] } : {}),
            })
          }
          if (obj !== field) obj[names[i]] = ids[i]
        }
      }
      split(field, "default")
      splitters.push((row) => split(row, field.name))
    }
    sql(
      "INSERT INTO data_tables(id,code,meta,version) VALUES(?,?,?,?)",
      t,
      code,
      stringify(meta),
      meta.version
    )
    for (const row of rows) {
      for (const split of splitters) split(row)
      putRow(t, row)
    }
    for (const k of keys)
      if (first("SELECT 1 FROM data_rows WHERE t=? AND id=?", t, k.id))
        putKey(t, k)
    function history(c) {
      for (const split of splitters) {
        split(c.before)
        split(c.after)
      }
      putChange(t, c)
    }
    for (const key of sql(
      "SELECT json_quote(key)" + values + " ORDER BY key",
      ns
    ))
      history(read(ns, key))
    sql("DELETE" + values, ns)
    for (const c of changes.reverse()) history(c)
    for (const f of files) {
      sql(
        `INSERT INTO data_files(t,id,name,mime,created,bytes) SELECT ?,?,?,?,?,apr_decode(value->>'base64')` +
          values +
          " AND key=? RETURNING 1",
        t,
        f.id,
        f.name,
        f.mime,
        f.created,
        "data-attachments",
        f.id
      ).length || failMissing()
      remove("data-attachments", f.id)
    }
    sql("UPDATE data_tables SET meta=? WHERE id=?", stringify(meta), t)
    remove("data-tables", code)
  }
  function failMissing() {
    throw Error("旧数据表附件缺失，迁移已撤销")
  }
}
