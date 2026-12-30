// 本文件仅在宿主的独立上下文运行，业务脚本不能访问快照或伪造 dirty。
function command(input, owner, source, state) {
  const cmd = JSON.parse(input)
  const now = Date.now()
  const data = state
    ? JSON.parse(state)
    : {
        meta: { id: uuid(), version: 0 },
        rows: [],
        files: [],
        changes: [],
        keys: [],
      }
  const write = [
    "insert",
    "insertMany",
    "delete",
    "update",
    "upsert",
    "increment",
  ]
  if (!owner) {
    if (
      ![...write, "upload", "get", "find", "findOne", "count"].includes(cmd.op)
    )
      throw Error("无效脚本操作")
  }
  data.recordMiB = cmd.recordMiB
  data.dirty = new Set()
  const run = (c) => tableCommand(data, c, now, uuid, source)
  if (owner && ["catalog", "folder"].includes(cmd.op))
    return JSON.stringify(run(cmd))
  let result
  if (cmd.op === "upload") {
    if (
      !cmd.name ||
      typeof cmd.name !== "string" ||
      cmd.name.length > 200 ||
      typeof cmd.mime !== "string" ||
      cmd.mime.length > 100
    )
      throw Error("文件信息不完整")
    result = {
      id: uuid(),
      name: cmd.name,
      mime: cmd.mime,
      size: cmd.size,
      created: now,
    }
    data.files.push(result)
  } else if (owner && cmd.op === "files") result = data.files
  else if (owner && cmd.op === "batch") {
    if (
      !Array.isArray(cmd.items) ||
      cmd.items.some((c) => !write.includes(c.op))
    )
      throw Error("无效批处理")
    result = cmd.items.map(run)
  } else result = run(cmd)
  const stale = []
  delete data.restoreChange
  delete data.restoreVersion
  // 历史离开当前快照后仍需保留它引用的附件，只有未引用的临时上传可以回收。
  if (data.files.length && data.changes.length) {
    const history = JSON.stringify(data.changes)
    for (const file of data.files)
      if (history.includes(file.id)) file.retained = true
  }
  if (owner && cmd.op === "expire" && data.files.length) {
    const used = JSON.stringify([data.rows, data.changes])
    data.files = data.files.filter((f) => {
      if (f.retained || f.created + cmd.unusedHours * 3600000 > now || used.includes(f.id))
        return true
      stale.push(f.id)
      return false
    })
  }
  // Rust 宿主只接受布尔值，不能把受影响的行数作为写入标志。
  const changed =
    data.dirty.size > 0 ||
    stale.length > 0 ||
    ["create", "schema", "upload"].includes(cmd.op)
  delete data.recordMiB
  delete data.dirty
  if (changed) data.meta.version++
  return JSON.stringify({ result, changed, stale, data: changed ? data : null })
}
