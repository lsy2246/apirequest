// 比较任意精度小数，不经过浮点转换。负数倒排，终止字符使 -1.21 排在 -1.2 前。
export function decimalKey(v) {
  if (typeof v !== "string" || !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(v))
    throw Error("精确小数必须使用十进制字符串")
  const [integer, fraction = ""] = v.replace(/^-/, "").split(".")
  const digits =
    integer.length.toString().padStart(10, "0") +
    integer +
    "." +
    fraction.replace(/0+$/, "")
  if (v.startsWith("-") && (integer !== "0" || /[1-9]/.test(fraction)))
    return "0" + digits.replace(/[0-9]/g, (n) => String(9 - Number(n))) + ":"
  return "1" + digits
}

export const tableReadOps = /** @type {const} */ ([
  "get",
  "find",
  "findOne",
  "count",
])
export const tableWriteOps = /** @type {const} */ ([
  "insert",
  "insertMany",
  "update",
  "delete",
  "upsert",
  "increment",
])
export const tableFieldTypes = {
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

// 两端只在可信宿主执行此函数。调用者先核对表归属、权限，提交时再检查读取版本。
// 业务脚本只能传入结构化命令，不能接触全表快照、时钟或 ID 生成器。
export function tableCommand(state, cmd, now, uuid, source = "owner") {
  const fail = (message) => {
    throw new Error(message)
  }
  const object = (v) => v && typeof v === "object" && !Array.isArray(v)
  const key = (k) =>
    typeof k === "string" &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(k) &&
    !(k in Object.prototype)
  const text = (v, n = Infinity) =>
    typeof v === "string" && v.trim() && !v.includes("\0") && v.length <= n
  const bounded = (v, min, max) =>
    Number.isSafeInteger(v) && v >= min && v <= max
  const system = ["id", "version", "createdAt", "updatedAt", "expiresAt"]
  const { rows, changes, meta } = state
  const { op, id } = cmd
  const owner = source === "owner"
  // 目录由用户创建的空目录和所有已占用路径组成。
  if (owner && ["catalog", "folder"].includes(op)) {
    const paths = new Set(state.folders ?? [])
    for (const t of state.tables) {
      let path = ""
      for (const part of (t.folder || "").split("/").filter(Boolean)) {
        path = path ? path + "/" + part : part
        paths.add(path)
      }
    }
    const folders = [...paths]
    if (op === "catalog") return { folders, tables: state.tables }
    const { from = "", to = "", before } = cmd
    const inside = (p) => p === from || p.startsWith(from + "/")
    if (from && (!paths.has(from) || typeof from !== "string"))
      fail("文件夹已变更，请刷新")
    if (!to) {
      if (
        !from ||
        folders.some((p) => p !== from && inside(p)) ||
        state.tables.some((t) => inside(t.folder || ""))
      )
        fail("只能删除空文件夹")
      return { folders: folders.filter((p) => p !== from), moved: [] }
    }
    if (
      !text(to) ||
      to.split("/").some((p) => !p || p !== p.trim() || [".", ".."].includes(p))
    )
      fail("文件夹名称无效")
    const parent = to.slice(0, Math.max(0, to.lastIndexOf("/")))
    if ((parent && !paths.has(parent)) || (from && inside(parent)))
      fail("目标目录无效")
    if (to !== from && paths.has(to)) fail("同名文件夹已存在")
    const rewrite = (p) => {
      const updated = to + p.slice(from.length)
      return updated
    }
    const result = folders.filter((p) => !inside(p))
    const index = before ? result.indexOf(before) : result.length
    if (index < 0) fail("目标目录已变更")
    result.splice(
      index,
      0,
      ...(from ? folders.filter(inside).map(rewrite) : [to])
    )
    return {
      folders: result,
      moved:
        from && from !== to
          ? state.tables
              .filter((t) => inside(t.folder || ""))
              .map((t) => ({ code: t.code, folder: rewrite(t.folder) }))
          : [],
    }
  }
  const types = Object.keys(tableFieldTypes)
  const compareKey = (name, value) =>
    value != null &&
    meta.fields.some((f) => f.name === name && f.type === "decimal")
      ? decimalKey(value)
      : value
  const fields = () => meta.fields.map((f) => f.name)
  const enabled = (name) => system.includes(name) || fields().includes(name)
  const iso = new Date(now).toISOString()
  const active = (row) => !row.expiresAt || row.expiresAt > iso
  const get = (id) =>
    state.prechecked
      ? state.lookup(id)
      : (rows.find((r) => r.id === id && active(r)) ?? state.lookup?.(id))
  const validate = (row) => {
    for (const n of Object.keys(row)) if (!enabled(n)) fail("未知字段 " + n)
    for (const f of meta.fields) {
      const v = row[f.name]
      if (v == null || v === "") {
        if (f.required) fail("缺少必填字段 " + f.name)
        if (v === "" && f.type !== "text") fail("字段类型错误 " + f.name)
        if (v == null) continue
      }
      const file = (x) =>
        typeof x === "string" &&
        (state.hasFile?.(x) ?? state.files.some((file) => file.id === x))
      const valid = {
        text: () => typeof v === "string",
        integer: () => Number.isSafeInteger(v),
        decimal: () =>
          typeof v === "string" && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(v),
        boolean: () => typeof v === "boolean",
        time: () => typeof v === "string" && Number.isFinite(Date.parse(v)),
        enum: () => f.values.includes(v),
        json: () => true,
        file: () => file(v),
        relation: () => typeof v === "string" && !!get(v),
      }
      if (!valid[f.type]()) fail("字段类型或引用错误 " + f.name)
      if (f.type === "time") row[f.name] = new Date(v).toISOString()
      if (
        !state.uniqueChecked &&
        !state.prechecked &&
        f.unique &&
        (state.duplicate?.(f, row[f.name], row.id) ||
          rows.some(
            (r) =>
              r.id !== row.id &&
              active(r) &&
              compareKey(f.name, r[f.name]) === compareKey(f.name, row[f.name])
          ))
      )
        fail("唯一键冲突 " + f.name)
    }
    // 按实际 UTF-8 字节计算，兼容没有 TextEncoder 的桌面 QuickJS。
    // 修改表结构时仍允许读取此前按较大额度保存的记录。
    if (op !== "schema" || state.prechecked) {
      const limit = state.recordMiB ?? 10
      const json = JSON.stringify(row)
      let bytes = 0
      if (state.byteLength) bytes = state.byteLength(json)
      else if (typeof TextEncoder !== "undefined")
        bytes = new TextEncoder().encode(json).length
      else
        for (const ch of json) {
          const n = ch.codePointAt(0)
          bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4
        }
      if (bytes > limit * 1048576) fail("单条记录不能超过 " + limit + " MiB")
    }
  }
  if (owner && ["create", "schema"].includes(op)) {
    const m = cmd.meta
    if (
      !object(m) ||
      !key(m.code) ||
      !text(m.name) ||
      !Array.isArray(m.fields) ||
      (m.folder &&
        (!text(m.folder) ||
          m.folder
            .split("/")
            .some((p) => !p || p !== p.trim() || p === "." || p === ".."))) ||
      !bounded(
        m.ttlHours ?? 0,
        0,
        Math.floor((8640000000000000 - now) / 3600000)
      )
    )
      fail("表设置无效")
    const seen = new Set(system)
    for (const f of m.fields) {
      if (
        !key(f.name) ||
        seen.has(f.name) ||
        !types.includes(f.type) ||
        (f.type === "enum" &&
          (!Array.isArray(f.values) ||
            !f.values.length ||
            !f.values.every((v) => text(v)))) ||
        (f.unique && f.type === "json")
      )
        fail("字段无效或重名 " + f.name)
      seen.add(f.name)
    }
    if (op === "schema") {
      if (meta.code !== m.code || cmd.ifVersion !== meta.version)
        fail("版本冲突")
      // 不隐式丢弃旧值，避免改名或删字段导致现有记录不可恢复。
      if (
        meta.fields.some(
          (f) => !seen.has(f.name) && rows.some((r) => r[f.name] != null)
        )
      )
        fail("请先清空要移除的字段")
    }
    Object.assign(meta, {
      name: m.name.trim(),
      code: m.code,
      folder: m.folder || "",
      fields: m.fields,
      ttlHours: m.ttlHours ?? 0,
      order: Number.isFinite(m.order) ? m.order : 0,
    })
    for (const r of state.prechecked ? rows : rows.filter(active)) validate(r)
    return meta
  }
  if (owner && op === "history") {
    const { offset = 0, limit = changes.length } = cmd
    if (
      !bounded(offset, 0, Number.MAX_SAFE_INTEGER) ||
      !bounded(limit, 0, Number.MAX_SAFE_INTEGER)
    )
      fail("历史分页无效")
    return changes.slice(offset, offset + limit)
  }
  if (owner && op === "restore") {
    // 持久化历史由宿主按表读取，不能接受客户端直接传入的恢复内容。
    const c = changes.find((c) => c.id === cmd.change) ?? state.restoreChange
    if (!c?.before || c.id !== cmd.change) fail("无可恢复的版本")
    const data = Object.fromEntries(
      meta.fields
        .filter((f) => Object.hasOwn(c.before, f.name))
        .map((f) => [f.name, c.before[f.name]])
    )
    const current = get(c.before.id)
    if (current ? current.version !== cmd.ifVersion : cmd.ifVersion !== 0)
      fail("版本冲突")
    if (!current && rows.some((r) => r.id === c.before.id))
      fail("请等待过期记录清理后再恢复")
    return write(
      current,
      data,
      "restore",
      c.before.id,
      changes.reduce(
        (max, x) => (x.rowId === c.rowId ? Math.max(max, x.version) : max),
        state.restoreVersion ?? c.version
      )
    )
  }
  if (owner && op === "clear") {
    if (cmd.ifVersion !== meta.version || cmd.id !== meta.id) fail("版本冲突")
    const count = rows.length
    // 清空也保留每行的旧值，便于按行恢复。避免在循环中重复查找和删除记录。
    const removed = []
    for (const row of rows) {
      state.dirty.add(row.id)
      removed.push({
        id: uuid(),
        rowId: row.id,
        source,
        action: "clear",
        version: row.version + 1,
        time: iso,
        changed: fields().filter((name) => row[name] !== undefined),
        before: row,
        after: null,
      })
    }
    // 不将整表展开为函数参数，避免大表清空时超过 JS 参数个数上限。
    state.changes = removed.concat(changes)
    rows.length = 0
    state.keys = []
    return count
  }
  if (op === "get") return get(id) ?? null
  if (["find", "findOne", "count"].includes(op)) {
    const {
      where = {},
      sort = "createdAt",
      desc = true,
      limit = Math.min(50, state.queryRows ?? 500),
      offset = 0,
      search = "",
      select,
    } = cmd
    if (
      !object(where) ||
      typeof search !== "string" ||
      typeof desc !== "boolean" ||
      !enabled(sort) ||
      !bounded(limit, 1, state.queryRows ?? 500) ||
      !bounded(offset, 0, Number.MAX_SAFE_INTEGER) ||
      (select && (!Array.isArray(select) || !select.every(enabled)))
    )
      fail("查询参数错误")
    const tests = Object.entries(where).map(([n, w]) => {
      if (!enabled(n)) fail("未知查询字段 " + n)
      if (!object(w)) {
        const value = compareKey(n, w)
        return (r) => compareKey(n, r[n]) === value
      }
      const ops = {
        gt: (a, b) => a > b,
        gte: (a, b) => a >= b,
        lt: (a, b) => a < b,
        lte: (a, b) => a <= b,
        in: (a, b) => Array.isArray(b) && b.includes(a),
      }
      if (!Object.keys(w).every((k) => Object.hasOwn(ops, k)))
        fail("查询运算符无效")
      const checks = Object.entries(w).map(([k, v]) => {
        const value =
          k === "in" && Array.isArray(v)
            ? v.map((x) => compareKey(n, x))
            : compareKey(n, v)
        return (a) =>
          k === "in"
            ? ops[k](a, value)
            : a != null &&
              value != null &&
              typeof a === typeof value &&
              ops[k](a, value)
      })
      return (r) => checks.every((test) => test(compareKey(n, r[n])))
    })
    const matched = rows.filter(
      (r) =>
        active(r) &&
        tests.every((t) => t(r)) &&
        (!search ||
          JSON.stringify(r).toLowerCase().includes(search.toLowerCase()))
    )
    if (op === "count") return matched.length
    matched.sort((a, b) => {
      const left = compareKey(sort, a[sort]),
        right = compareKey(sort, b[sort])
      const order =
        left == null
          ? right == null
            ? 0
            : -1
          : right == null
            ? 1
            : left < right
              ? -1
              : left > right
                ? 1
                : 0
      return (
        (order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) * (desc ? -1 : 1)
      )
    })
    const items = matched
      .slice(offset, offset + limit)
      .map((r) =>
        select ? Object.fromEntries(select.map((k) => [k, r[k]])) : r
      )
    return op === "findOne"
      ? (items[0] ?? null)
      : { items, total: matched.length }
  }
  if (op === "insertMany") {
    if (!Array.isArray(cmd.items)) fail("导入内容无效")
    return cmd.items.map((data) => write(null, data, "insert"))
  }
  if (op === "insert") {
    const k = cmd.idempotencyKey
    if (k != null) {
      if (!text(k, 200)) fail("幂等键无效")
      const payload = JSON.stringify(cmd.data)
      const prior = state.keys.find(
        (x) => x.key === k && x.source === source && get(x.id)
      )
      if (prior) {
        if (prior.payload !== payload) fail("幂等键与请求内容冲突")
        return get(prior.id)
      }
      const row = write(null, cmd.data, op)
      state.keys.push({ key: k, source, id: row.id, payload })
      return row
    }
    return write(null, cmd.data, op)
  }
  if (op === "upsert") {
    if (
      !meta.fields.some((f) => f.name === cmd.key && f.unique) ||
      cmd.data?.[cmd.key] == null
    )
      fail("必须指定唯一键")
    const prev = rows.find(
      (r) =>
        active(r) &&
        compareKey(cmd.key, r[cmd.key]) ===
          compareKey(cmd.key, cmd.data[cmd.key])
    )
    if (prev && cmd.ifVersion !== prev.version) fail("版本冲突")
    return write(prev, cmd.data, op)
  }
  if (owner && op === "expire") {
    const stale = rows.filter((r) => !active(r))
    for (const row of stale) write(row, null, "expire")
    return stale.length
  }
  const prev = get(id)
  if (!prev) fail("记录不存在或已过期")
  if (op !== "increment" || cmd.ifVersion != null)
    if (cmd.ifVersion !== prev.version) fail("版本冲突")
  if (op === "delete") {
    if (
      state.referenced?.(id) ||
      rows.some(
        (r) =>
          active(r) &&
          r.id !== id &&
          meta.fields.some((f) => f.type === "relation" && r[f.name] === id)
      )
    )
      fail("记录仍被引用")
    return write(prev, null, op)
  }
  if (op === "increment") {
    if (
      !meta.fields.some((f) => f.name === cmd.field && f.type === "integer") ||
      !Number.isSafeInteger(cmd.by)
    )
      fail("增量必须是整数")
    return write(prev, { [cmd.field]: (prev[cmd.field] ?? 0) + cmd.by }, op)
  }
  if (op === "update") return write(prev, cmd.data, op)
  fail("不支持的数据操作")
  function write(before, data, action, restoreId, restoreVersion = 0) {
    const version = Math.max(before?.version ?? 0, restoreVersion) + 1
    const id = before?.id ?? restoreId ?? uuid()
    let after = null
    if (!["expire", "delete"].includes(action)) {
      if (!object(data) || Object.keys(data).some((n) => !fields().includes(n)))
        fail("数据包含未知字段或系统列")
      const defaults = Object.fromEntries(
        meta.fields
          .filter((f) => f.default !== undefined)
          .map((f) => [f.name, f.default])
      )
      after = {
        ...(before && action !== "restore" ? before : defaults),
        ...data,
        id,
        version,
        createdAt: before?.createdAt ?? iso,
        updatedAt: iso,
        expiresAt: before
          ? before.expiresAt
          : meta.ttlHours
            ? new Date(now + meta.ttlHours * 3600000).toISOString()
            : null,
      }
      validate(after)
    }
    if (before) rows.splice(rows.indexOf(before), 1)
    if (after) rows.push(after)
    else state.keys = state.keys.filter((x) => x.id !== id)
    const changed = fields().filter(
      (n) => JSON.stringify(before?.[n]) !== JSON.stringify(after?.[n])
    )
    changes.unshift({
      id: uuid(),
      rowId: id,
      version,
      source,
      action,
      time: iso,
      changed,
      before: before ?? null,
      after: after ?? null,
    })
    state.dirty.add(id)
    return after ?? { id, version }
  }
}
