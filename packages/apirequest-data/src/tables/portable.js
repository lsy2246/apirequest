import { tableCommand, decimalKey } from "./engine.js"
// 包内表按代码寻址。工作区内部表 ID、版本、幂等键及定时清理授权不随包迁移。
export function tableOptions(input) {
  return Object.fromEntries(
    ["rows", "files", "history", "settings"].map((k) => [
      k,
      input?.[k] === true,
    ])
  )
}
export function tableEntry(meta, parts = {}) {
  const { code, name, fields, folder = "", order = 0, ttlHours = 0 } = meta
  const id = code ? "table:" + code : "table:@catalog"
  return {
    id,
    kind: "table",
    dependencies: [],
    omitted: [],
    name: name ?? "数据表目录",
    data: code
      ? { meta: { code, name, fields, folder, order, ttlHours }, ...parts }
      : parts,
  }
}
export function tableScope(entry, options, previous) {
  if (entry.kind !== "table") return entry
  const data = { ...entry.data }
  if (
    previous?.data?.meta &&
    entry.data.meta &&
    stable(previous.data.meta.fields) !== stable(entry.data.meta.fields) &&
    ((!options?.rows && previous.data.rows?.length) ||
      (!options?.history && previous.data.history?.length))
  )
    throw Error(entry.name + " 仍有未选中的云端数据，不能覆盖不同的表结构")
  const allowed = tableOptions(options)
  for (const k of Object.keys(allowed))
    if (!allowed[k]) {
      delete data[k]
      if (previous?.data?.[k] !== undefined) data[k] = previous.data[k]
    }
  return { ...entry, data }
}
export function tableDependencies(entries) {
  function scan(item, set) {
    if (typeof item === "string") {
      for (const match of item.matchAll(
        /(?:\bdb\s*\.\s*(?:table|file)\s*\(\s*["'`]|<<db\.)([a-zA-Z]\w{0,62})(?=["'`]|\.)/g
      ))
        set.add("table:" + match[1])
    } else if (item && typeof item === "object")
      for (const v of Object.values(item)) scan(v, set)
  }
  return entries.map((entry) => {
    if (entry.kind === "table") return entry
    const deps = new Set(entry.dependencies)
    scan(entry.data, deps)
    return { ...entry, dependencies: [...deps] }
  })
}
export function tableCopy(entry, suffix) {
  if (!entry.data.meta) throw Error("数据表目录只能合并")
  const meta = {
    ...entry.data.meta,
    name: entry.name + "（导入副本）",
    code:
      entry.data.meta.code.slice(0, 50) +
      "_" +
      suffix.replaceAll("-", "").slice(0, 12),
  }
  return {
    ...entry,
    id: "table:" + meta.code,
    name: meta.name,
    data: { ...entry.data, meta },
  }
}
function stable(v) {
  return v && typeof v === "object"
    ? Array.isArray(v)
      ? "[" + v.map(stable) + "]"
      : "{" +
        Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ":" + stable(v[k])) +
        "}"
    : JSON.stringify(v)
}
// 按 ID 合并新增内容，绝不把相同 ID 的不同正文当成同一条记录。
export function planTable(entry, current, limits, now, uuid) {
  const { meta, rows = [], files = [], history = [] } = entry.data
  if (
    entry.id !== "table:" + meta?.code ||
    !Array.isArray(rows) ||
    !Array.isArray(files) ||
    !Array.isArray(history)
  )
    throw Error("无效的数据表条目")
  const clean = tableCommand(
    { meta: {}, rows: [] },
    { op: "create", meta },
    now,
    uuid
  )
  if (
    current?.populated &&
    stable(current.meta.fields) !== stable(clean.fields)
  )
    throw Error(
      meta.code + " 已有数据，字段结构不一致，请先迁移字段或选择导入副本"
    )
  const fresh = (items, existing, label) => {
    const seen = new Set()
    return items.filter((r) => {
      if (
        !r ||
        typeof r.id !== "string" ||
        !/^[a-zA-Z0-9_-]+$/.test(r.id) ||
        seen.has(r.id)
      )
        throw Error(meta.code + " 的" + label + "标识无效或重复")
      seen.add(r.id)
      const old = existing?.get(r.id)
      if (!old) return true
      if (stable(old) !== stable(r))
        throw Error(
          meta.code + " 的" + label + " ID 冲突 " + r.id + "，请导入副本"
        )
      return false
    })
  }
  const added = fresh(rows, current?.rows, "记录"),
    uploads = fresh(files, current?.files, "附件"),
    changes = fresh(history, current?.history, "历史")
  for (const f of uploads)
    if (
      !f.name ||
      typeof f.name !== "string" ||
      f.name.length > 200 ||
      typeof f.mime !== "string" ||
      f.mime.length > 100 ||
      typeof f.base64 !== "string" ||
      f.base64.length > Math.ceil((limits.fileMiB * 1048576) / 3) * 4
    )
      throw Error("附件无效或超过上限")
  const fileIds = new Set([
    ...(current?.files?.keys() ?? []),
    ...uploads.map((f) => f.id),
  ])
  const validTime = (x) =>
    typeof x === "string" &&
    Number.isFinite(Date.parse(x)) &&
    new Date(x).toISOString() === x
  const version = (x) => Number.isSafeInteger(x) && x >= 1
  for (const change of changes) {
    if (
      !validTime(change.time) ||
      !version(change.version) ||
      typeof change.rowId !== "string" ||
      !Array.isArray(change.changed) ||
      typeof change.action !== "string" ||
      typeof change.source !== "string" ||
      (!change.before && !change.after)
    )
      throw Error("无效的变更历史")
    for (const row of [change.before, change.after])
      if (row && row.id !== change.rowId)
        throw Error("变更历史与记录 ID 不匹配")
  }
  const all = [...(current?.rows?.values() ?? []), ...added]
  for (const row of added) {
    if (
      !validTime(row.createdAt) ||
      !validTime(row.updatedAt) ||
      !version(row.version) ||
      (row.expiresAt != null && !validTime(row.expiresAt))
    )
      throw Error("记录版本或时间无效")
  }
  for (const f of meta.fields) {
    if (f.type === "file") {
      const check = (id) => {
        if (id != null && !fileIds.has(id))
          throw Error(meta.code + " 缺少附件 " + id + "，请勾选附件")
      }
      check(f.default)
      for (const r of added) check(r[f.name])
      for (const h of changes) {
        check(h.before?.[f.name])
        check(h.after?.[f.name])
      }
    }
  }
  if (added.length) {
    const ids = new Set(
      all
        .filter(
          (r) => !r.expiresAt || r.expiresAt > new Date(now).toISOString()
        )
        .map((r) => r.id)
    )
    const unique = new Map(
      meta.fields.filter((f) => f.unique).map((f) => [f.name, new Set()])
    )
    for (const r of all)
      if (ids.has(r.id))
        for (const f of meta.fields)
          if (f.unique && r[f.name] != null) {
            const key =
                f.type === "decimal" ? decimalKey(r[f.name]) : r[f.name],
              values = unique.get(f.name)
            if (values.has(key)) throw Error("唯一键冲突 " + f.name)
            values.add(key)
          }
    const state = {
      meta: { ...clean, version: 1 },
      rows: added,
      files: [],
      hasFile: (id) => fileIds.has(id),
      lookup: (id) => ids.has(id),
      prechecked: true,
      recordMiB: limits.recordMiB,
    }
    tableCommand(state, { op: "schema", meta: clean, ifVersion: 1 }, now, uuid)
  }
  return { meta: clean, rows: added, files: uploads, history: changes }
}
