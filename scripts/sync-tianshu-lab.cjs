// 仅用于测试工作区。部署目录 backend 下用 node - [--apply] 读取本文件。
// 默认只读，先校验所有契约与沙箱行为，再以同一事务发布。禁止输出用例正文或环境值。
const { randomUUID } = require("node:crypto")
const { createRequire } = require("node:module")
const use = createRequire(process.cwd() + "/runtime.cjs")
const { Client } = use("pg")
const { tableCommand, CaseSchema, HoppRESTRequest, resolveDataVariables } = use(
  "./dist/node_modules/@apirequest/data"
)
const { decrypt, encrypt } = use("./dist/src/utils")
const { parseMockRules, normalizeIncoming, prepareMock, compileMock } = use(
  "./dist/src/mock-server/mock-engine"
)
const { resolveMockAction, mockScriptPool } = use(
  "./dist/src/mock-server/mock-actions"
)
const owner = "workbench-local-owner",
  apply = process.argv.includes("--apply")
const client = new Client({ connectionString: process.env.DATABASE_URL })
const q = async (sql, ...values) => (await client.query(sql, values)).rows
const str = JSON.stringify,
  check = (v, n) => {
    if (!v) throw Error("检查失败 " + n)
  }
const catalog = new Map(),
  changes = [],
  updates = [],
  metrics = {},
  now = Date.now()
const group = [
  "测试参数",
  "测试素材",
  "异步任务",
  "渠道监控",
  "消息记录",
  "业务验证",
]
const fields = (spec) =>
  Object.entries(spec).map(([name, type]) => ({ name, type }))
const count = (k) => (metrics[k] = (metrics[k] || 0) + 1)
function register(code, name, folder, spec, ttlHours = 0, old) {
  check(!catalog.has(code), code)
  const meta = {
    ...old?.meta,
    code,
    name,
    folder: group[folder],
    fields: [...(old?.meta.fields || []), ...fields(spec)],
    ttlHours: old?.meta.ttlHours ?? ttlHours,
  }
  const state = {
    id: old?.id || randomUUID(),
    old,
    meta: {},
    changes: [],
    keys: [],
    rows: [],
    files: [],
    dirty: new Set(),
  }
  tableCommand(state, { op: "create", meta }, now, randomUUID)
  catalog.set(code, state)
  return code
}
const cmd = (c, source = "owner") =>
  tableCommand(catalog.get(c.table), c, now, randomUUID, source)
const seed = (table, data) => cmd({ table, op: "insert", data })
function file(table, name, mime, bytes) {
  const id = randomUUID()
  catalog.get(table).files.push({ id, name, mime, bytes })
  return id
}
const refs = new Map()
function ref(table, data, field) {
  const key = table + str(data)
  if (!refs.has(key)) refs.set(key, seed(table, data).id)
  return "<<db." + table + ".id_" + refs.get(key) + "." + field + ">>"
}
const notice = "lab_feishu_notices_2dfb8f59ff"
const inbox = {
  route: "text",
  status: "integer",
  attempt: "integer",
  result: "text",
  eventId: "text",
}
const jobs = {
  scope: "text",
  externalId: "text",
  provider: "text",
  status: "text",
  polls: "integer",
  control: "text",
  waitPolls: "integer",
}
function setup(tables, rules) {
  for (const row of tables) {
    const code = row.code
    const resource = /^lab_(video|material)_([a-z]+)_[0-9a-f]{10}$/.exec(code)
    if (resource) {
      const media = resource[1] === "material"
      register(
        code,
        (media ? "素材任务 · " : "视频任务 · ") + resource[2],
        2,
        media
          ? { attachment: "file", url: "text", status: "text" }
          : { status: "text", control: "text", waitPolls: "integer" },
        0,
        row
      )
      continue
    }
    const entry = {
      [notice]: ["飞书收件箱", 4, inbox],
      lab_ts_drill_phases_c36ffa56be: ["渠道性能", 3],
      lab_ts_drill_cache_97c02a48c9: ["缓存状态", 3],
      lab_ts_lab_balance_f0ec5d65cd: ["余额状态", 3],
      lab_qa166_instances_9a519753fa: ["插件配置 · 实例", 5],
      lab_qa166_policy_8f47c9f1f6: ["自动调权 · 策略", 5],
      lab_assetqa_vidu_gateway_f750cb346f: ["素材任务 · Vidu", 2],
    }[code]
    if (entry) register(code, entry[0], entry[1], entry[2] || {}, 0, row)
  }
  check(catalog.size === 15, "原表")
  register(
    "lab_callbacks",
    "任务回调",
    4,
    { ...inbox, scope: "text", body: "json" },
    168
  )
  register("lab_video_jobs", "视频任务", 2, jobs, 24)
  register("lab_image_jobs", "图片任务", 2, jobs, 24)
  register("lab_models", "模型参数", 0, { model: "text" })
  register("lab_prompts", "提示词", 0, { prompt: "text" })
  register("lab_meter", "计价用量", 0, {
    model: "text",
    scenario: "text",
    channel: "integer",
    usage: "json",
    peak: "integer",
    offPeak: "integer",
  })
  register(
    "lab_reconciliation",
    "消费与对账",
    5,
    {
      source: "text",
      requestId: "text",
      model: "text",
      expected: "decimal",
      actual: "decimal",
      matched: "boolean",
      fromSec: "integer",
      toSec: "integer",
    },
    168
  )
  register("lab_faults", "故障与恢复", 3, {
    scenario: "text",
    channel: "text",
    enabled: "boolean",
    failures: "integer",
    recoverSeconds: "integer",
    status: "integer",
    delayMs: "integer",
    successRate: "integer",
    ttlSeconds: "integer",
    partialTokens: "integer",
    mode: "text",
  })
  for (const scenario of ["性能", "缓存", "恢复"]) {
    for (const channel of scenario === "恢复" ? ["*"] : ["406", "407", "408"]) {
      seed("lab_faults", {
        scenario,
        channel,
        enabled: false,
        failures: scenario === "恢复" ? 1 : 0,
        recoverSeconds: 0,
        status: scenario === "恢复" ? 429 : 503,
        delayMs: scenario === "性能" ? 350 : 0,
        successRate: 100,
        ttlSeconds: 1800,
        partialTokens: 768,
        mode: "auto",
      })
    }
  }
  register(
    "lab_retries",
    "恢复计数",
    3,
    { scope: "text", key: "text", attempt: "integer" },
    24
  )
  for (const [table, name, ext] of [
    ["lab_pictures", "图片", "png"],
    ["lab_videos", "视频", "mp4"],
    ["lab_audio", "音频", "wav"],
  ]) {
    register(table, name, 1, {
      name: "text",
      attachment: "file",
      url: "text",
      category: "text",
      enabled: "boolean",
    })
    const used = new Set()
    for (const r of rules.filter(
      (r) =>
        r.method === "GET" &&
        r.path.startsWith("/fixtures/") &&
        r.path.endsWith("." + ext)
    )) {
      const f = r.steps[0].file
      if (!f || used.has(r.path)) continue
      used.add(r.path)
      seed(table, {
        name: r.path.split("/").pop(),
        category: "fixture",
        enabled: true,
        attachment: file(
          table,
          f.name,
          f.contentType,
          Buffer.from(f.data, "base64")
        ),
      })
    }
    check(used.size, table)
  }
  const png = rules
    .find((r) => r.id === "qa-model-gpt-image")
    .steps[0].script.code.match(/const png=(\[.*?\])/)
  for (const [i, data] of JSON.parse(png[1]).entries()) {
    const name = "sample-" + (i + 1) + ".png"
    seed("lab_pictures", {
      name,
      category: "png",
      enabled: true,
      attachment: file(
        "lab_pictures",
        name,
        "image/png",
        Buffer.from(data, "base64")
      ),
    })
  }
}
const source = (fn) =>
  fn
    .toString()
    .slice(fn.toString().indexOf("{") + 1, -1)
    .trim()
function asScript(step, code) {
  step.action = "script"
  step.script = { code, timeoutMs: Math.max(1000, step.script?.timeoutMs || 0) }
  step.body = ""
  step.template = false
  count("scripts")
}
function receive() {
  // 仅保存投递正文和业务标识。签名、认证头、查询参数均不进入消息表。
  const data = request.body ?? null,
    scope = db.scope(),
    records = db.table(config.table)
  const eventId = String(
    request.headers["x-tianshu-event-id"] ||
      data?.event_id ||
      data?.task_id ||
      data?.id ||
      data?.data?.task_id ||
      data?.header?.event_id ||
      ""
  ).slice(0, 160)
  const body =
    data && typeof data === "object"
      ? JSON.parse(
          JSON.stringify(data, (k, v) =>
            /^(?:sign|signature|authorization|token|access_token|secret|webhook_secret)$/i.test(
              k
            )
              ? undefined
              : v
          )
        )
      : data
  const route = request.path,
    status = config.statusCode,
    headers = config.headers
  const where = { route, scope, eventId }
  let attempt = records.count(where) + 1
  if (route === "/feishu/ok") {
    const row = records.findOne({ scope, kind: "current" })
    const value = { count: (row?.value?.count || 0) + 1 }
    if (row) records.update(row.id, { value }, { ifVersion: row.version })
    else records.insert({ scope, kind: "current", value })
    headers["x-mock-received"] = String(value.count)
  }
  records.insert({
    ...where,
    status,
    attempt,
    body,
    result: config.result,
    ...(config.feishu ? { kind: "message" } : {}),
  })
  return { statusCode: status, body: config.body, headers }
}
function installInbox(r) {
  const feishu = r.path.startsWith("/feishu/")
  for (const s of r.steps) {
    if (s.action === "disconnect") continue
    const ok = r.path === "/feishu/ok"
    check(ok || (s.action === "http" && !s.template), "收件 " + r.id)
    const statusCode = ok ? 200 : s.statusCode
    const config = {
      table: feishu ? notice : "lab_callbacks",
      feishu,
      statusCode,
      headers: ok ? { "content-type": "application/json" } : s.headers,
      body: ok ? { code: 0, msg: "mock-ok" } : s.body,
      result:
        s.delayMs >= 10000
          ? "延迟"
          : statusCode >= 400
            ? "失败"
            : /\/(reject|sign|limit|invalid)$/.test(r.path)
              ? "拒绝"
              : "成功",
    }
    asScript(s, "const config=" + str(config) + ";\n" + source(receive))
  }
}

function control() {
  // 配置版本变化后独立计数。次数和时间同时设置时，先到的条件结束故障。
  const channel =
    scenario === "恢复" ? "*" : String(request.headers["x-mock-channel-id"])
  const opt = db
    .table("lab_faults")
    .findOne({ scenario, channel, enabled: true })
  const int = (n, low, high, def) =>
    Number.isSafeInteger(n) && n >= low && n <= high ? n : def
  if (opt) {
    const failures = int(opt.failures, 0, 100000, 0),
      seconds = int(opt.recoverSeconds, 0, 86400, 0)
    let fail = false
    if (failures || seconds) {
      const scope = db.scope(),
        key = opt.id + ":" + opt.version + ":" + channel
      const retries = db.table("lab_retries"),
        prior = retries.findOne({ scope, key })
      const attempt = (prior?.attempt || 0) + 1
      fail =
        (!failures || attempt <= failures) &&
        (!seconds ||
          Date.now() - Date.parse(prior?.createdAt || db.now()) <
            seconds * 1000)
      if (fail) {
        if (prior) retries.increment(prior.id, "attempt")
        else retries.insert({ scope, key, attempt })
      }
    }
    if (
      fail ||
      opt.mode === "fail" ||
      Math.random() * 100 >= int(opt.successRate, 0, 100, 100)
    ) {
      const statusCode = int(opt.status, 400, 599, 503)
      return {
        statusCode,
        delayMs: int(opt.delayMs, 0, 15000, 0),
        headers: {
          "content-type": "application/json",
          "x-mock-phase": "fault",
          ...(statusCode === 429 ? { "retry-after": "1" } : {}),
        },
        body: {
          error: {
            message:
              "TS_MON_ERROR_" + (scenario === "恢复" ? "recover" : "busy"),
            type: statusCode === 429 ? "rate_limit_error" : "server_error",
            code: statusCode === 429 ? "rate_limit_exceeded" : "upstream_error",
          },
        },
      }
    }
  }
}
function monitoring(r) {
  const scenario = {
    "ts-drill-phases": "性能",
    "ts-drill-cache": "缓存",
    "ts-mon-v1-recover-chat": "恢复",
  }[r.id]
  if (!scenario) return
  const pre = "const scenario=" + str(scenario) + ";\n" + source(control) + "\n"
  for (const s of r.steps) {
    let code = s.script?.code
    if (scenario === "恢复") {
      const good = r.steps[1]
      const old = {
        headers: s.headers,
        statusCode: s.statusCode,
        delayMs: s.delayMs,
        body: JSON.parse(s.body),
      }
      const ok = {
        headers: good.headers,
        statusCode: 200,
        body: JSON.parse(good.body),
      }
      code =
        "const reply=opt?{..." +
        str(ok) +
        ",delayMs:int(opt.delayMs,0,15000,100)}:" +
        str(old) +
        ";\nif(reply.statusCode===200)reply.body.model=request.body.model;\nreturn reply;"
    } else if (scenario === "性能") {
      code = code
        .replace("const i=Math.min", "const i=opt?4:Math.min")
        .replace(
          "delayMs:[100",
          "delayMs:opt?int(opt.delayMs,0,15000,350):[100"
        )
    } else {
      code = code
        .replace(
          "const hit=last",
          'const hit=opt?.mode==="hit"||opt?.mode!=="miss"&&last'
        )
        .replace("<1800000", "<int(opt?.ttlSeconds,0,86400,1800)*1000")
        .replace(
          "last.suffix===suffix?1024:768",
          'opt?.mode==="hit"||last?.suffix===suffix?1024:int(opt?.partialTokens,0,1024,768)'
        )
        .replace(
          "return {state:s,headers",
          "return {state:s,delayMs:int(opt?.delayMs,0,15000,0),headers"
        )
    }
    asScript(s, pre + code)
  }
}
function upload() {
  const b = request.body || {},
    input = b.file ?? b.File ?? b
  const raw =
    typeof input === "string"
      ? input
      : input.base64 ||
        input.file_base64 ||
        input.FileBase64 ||
        input.data_base64 ||
        ""
  // 保留上传的二进制。外链只存引用，不由脚本向外部地址发起请求。
  const url = String(
    b.url ||
      b.URL ||
      b.Url ||
      b.FileUrl ||
      b.file_url ||
      b.source_url ||
      b.image_url ||
      ""
  )
  const embedded = /^data:([^;,]+);base64,(.*)$/.exec(raw || url)
  let base64 = embedded?.[2] || raw
  let fixture
  // 只复用已登记的本地测试素材，不从请求指定的服务器下载内容。
  const match =
    /^https:\/\/[^/?#@]+\/mock\/[\w-]+\/fixtures\/([\w.-]+\.(png|mp4|wav))(?:[?#]|$)/.exec(
      url
    )
  if (!base64 && match) {
    const library =
      match[2] === "png"
        ? "lab_pictures"
        : match[2] === "mp4"
          ? "lab_videos"
          : "lab_audio"
    const saved = db
      .table(library)
      .findOne({ category: "fixture", name: match[1], enabled: true })
    if (saved?.attachment) {
      fixture = db.file(library).get(saved.attachment)
      base64 = fixture.base64
    }
  }
  const extra = { status: "processing" }
  if (/^https?:\/\//.test(url)) extra.url = url.split(/[?#]/)[0].slice(0, 2048)
  if (base64) {
    if (
      typeof base64 !== "string" ||
      base64.length > 1048576 ||
      base64.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
    )
      return {
        statusCode: 400,
        body: { error: { code: "invalid_attachment" } },
      }
    const name = String(
      fixture?.name || input.name || b.FileName || b.filename || "asset.bin"
    ).slice(0, 180)
    const mime = String(
      fixture?.mime ||
        embedded?.[1] ||
        input.mime ||
        b.content_type ||
        "application/octet-stream"
    ).slice(0, 95)
    extra.attachment = db.file(table).upload({ name, mime, base64 }).id
  }
}
function fetchAsset() {
  if (record) {
    const status = record.fail ? "failed" : "active"
    if (record.status !== status)
      records.update(record.id, { status }, { ifVersion: record.version })
    if (!record.fail && request.query?.download === "1") {
      if (record.attachment)
        return {
          body: db.file(table).get(record.attachment),
          headers: { "content-type": "application/json" },
        }
      return record.url
        ? { body: { url: record.url } }
        : { statusCode: 404, body: { error: { code: "missing_file" } } }
    }
  }
}
function advance() {
  // control 可在表内改为 failed、cancelled、running 或 succeeded，auto 恢复原自动推进。
  const control = request.headers["x-lab-outcome"] || record.control
  const status = ["failed", "cancelled", "running", "succeeded"].includes(
    control
  )
    ? control
    : record.polls < (record.waitPolls ?? 1)
      ? "running"
      : record.fail
        ? "failed"
        : "succeeded"
  records.update(
    record.id,
    { polls: record.polls + 1, status },
    { ifVersion: record.version }
  )
}
function resource(s) {
  let code = s.script.code
  const table = code.match(/db.table\("(lab_(?:video|material)_\w+)"\)/)?.[1]
  if (!table) return
  const material = table.startsWith("lab_material")
  if (code.includes("await records.insert")) {
    code = code
      .replace(/\/\/ 只存合成编号.*\n/, "")
      .replace(
        "await records.insert({scope,",
        (material
          ? source(upload)
          : 'const extra={status:"queued",control:"auto",waitPolls:1};') +
          "\nawait records.insert({...extra,scope,"
      )
  } else if (material) {
    if (code.includes("records.delete")) return
    code = code.replace(
      "if(record.fail)return",
      source(fetchAsset) + "\n if(record.fail)return"
    )
    check(code.includes("missing_file"), table)
  } else {
    code = code.replace(
      /await records.increment[^;]+;\s+if\(record.polls\+\+===0\|\|record.fail\)\{\s+const status=[^;]+;/,
      source(advance) + '\n if(status!=="succeeded"){'
    )
    check(code.includes("x-lab-outcome"), table)
  }
  asScript(s, "const table=" + str(table) + ";\n" + code)
}
const pairs = [
  ["video-coverage-h3-submit", "video-coverage-h3-query"],
  ["video-coverage-wan-submit", "video-coverage-wan-query"],
  ["qa-model-seed25", "qa-model-seed25-status"],
  ["qa-model-wan-video", "qa-model-wan-video-status"],
  ["qa-model-seed26", "qa-model-seed26-result"],
  ["qa-model-k-video", "qa-model-k-tasks"],
  ["qa-model-ali-images", "qa-model-ali-image-status"],
]
function submitted() {
  const b = out.body,
    externalId = b?.task_id || b?.output?.task_id || b?.data?.id || b?.id
  if (externalId && (out.statusCode || 200) < 300) {
    const control = request.headers["x-lab-outcome"] || "auto"
    records.insert({
      scope,
      externalId,
      provider,
      status: "queued",
      polls: 0,
      control,
      waitPolls: 0,
    })
  }
  return out
}
function queried() {
  const externalId =
    provider === "qa-model-k-video"
      ? String(request.query.task_ids)
      : request.path.split("/").pop()
  const row = records.findOne({ scope, externalId, provider })
  // 迁移前已签发的编号仍按原协议解析，保留原有计价用量和任务进度。
  if (!row) return out
  const b = out.body,
    obj = b.task || b.output || b.data?.[0] || b
  const native = String(
    obj.task_status || obj.status || "succeeded"
  ).toLowerCase()
  const control = request.headers["x-lab-outcome"] || row.control
  const status = ["failed", "cancelled", "running", "succeeded"].includes(
    control
  )
    ? control
    : row.polls < (row.waitPolls || 0)
      ? "running"
      : native
  records.update(
    row.id,
    { status, polls: row.polls + 1 },
    { ifVersion: row.version }
  )
  if (status === native || status === "succeeded") return out
  const failed = status === "failed" || status === "cancelled"
  const error = failed ? { message: "Mock task " + status } : null
  if (b.output)
    return {
      body: {
        request_id: externalId,
        output: {
          task_id: externalId,
          task_status:
            status === "cancelled" ? "CANCELED" : status.toUpperCase(),
          ...(error ? { code: "MockTaskError", message: error.message } : {}),
        },
      },
    }
  const item = { id: externalId, status, ...(error ? { error } : {}) }
  if (b.task) return { body: { task: item } }
  if (Array.isArray(b.data)) return { body: { ...b, data: [item] } }
  return { body: item }
}
function images() {
  // 只替换普通 PNG，透明层和 SVG 仍由原来的协议脚本处理。多图优先不重复。
  const items = db
    .table("lab_pictures")
    .find({ where: { enabled: true, category: "png" }, limit: 64 })
    .items.filter((x) => x.attachment)
  for (let j = items.length - 1; j > 0; j--) {
    const i = Math.floor(Math.random() * (j + 1))
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  for (let i = 0; i < Math.min(n, items.length, png.length); i++) {
    const f = db.file("lab_pictures").get(items[i].attachment)
    if (f.mime === "image/png" && f.base64.startsWith("iVBORw0KGgo"))
      png[i] = f.base64
  }
}
function install(r) {
  if (r.path.startsWith("/feishu/") || /回调.*接收/.test(r.name))
    return installInbox(r)
  monitoring(r)
  const s = r.steps[0],
    code = s.script?.code
  if (!code) return
  const pair = pairs.find((p) => p.includes(r.id))
  if (pair) {
    const table =
      pair[0] === "qa-model-ali-images" ? "lab_image_jobs" : "lab_video_jobs"
    const prefix =
      'const records=db.table("' +
      table +
      '"),scope=db.scope(),provider=' +
      str(pair[0]) +
      ";\n"
    let original = code
    if (
      r.id === "video-coverage-h3-query" ||
      r.id === "video-coverage-wan-query"
    ) {
      original = code
        .replace(
          "const age=",
          'const force=(request.headers["x-lab-outcome"]||records.findOne({scope,externalId:taskID,provider})?.control)==="succeeded";\nconst age=force?5000:'
        )
        .replace(
          "scenario]=pieces;",
          "originalScenario]=pieces;const scenario=force?'s':originalScenario;"
        )
    }
    asScript(
      s,
      prefix +
        "const out=(()=>{\n" +
        original +
        "\n})();\n" +
        source(pair[0] === r.id ? submitted : queried)
    )
  } else if (/^(?:nb3-protocol-|qa-model-gpt-)/.test(r.id)) {
    const marker = code.includes("const pics=") ? "const pics=" : "const batch="
    check(code.includes(marker) && code.includes("const png="), r.id)
    let replacement = code.replace(
      marker,
      "{\n" + source(images) + "\n}\n" + marker
    )
    if (r.id === "qa-model-gpt-tool")
      replacement = replacement.replace(
        "r.output[0].result=out;",
        'r.output[0].result=fmt==="png"?(' + sourceForTool() + "):out;"
      )
    asScript(s, replacement)
  } else resource(s)
}
function sourceForTool() {
  return "(()=>{const png=[out];" + source(images) + ";return png[0]})()"
}

// 请求引用只接入已核对的输入字段，不碰域名、鉴权、签名、错误码样本或其他协议参数。
function bind(text) {
  if (!text || text.includes("<<db.") || text.includes("TS_CACHE_1:"))
    return text
  let b
  try {
    b = JSON.parse(text)
  } catch {
    return text
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return text
  let changed = false
  const visit = (obj, depth = 0) => {
    if (!obj || typeof obj !== "object" || depth > 10) return
    for (const [key, v] of Object.entries(obj)) {
      if (typeof v === "object") {
        visit(v, depth + 1)
        continue
      }
      if (typeof v !== "string" || v.includes("<<")) continue
      if (
        !depth &&
        key === "model" &&
        /^[\w.-]{2,95}$/.test(v) &&
        !/(unknown|invalid|missing|bad-model|not-exist)/i.test(v)
      ) {
        obj[key] = ref("lab_models", { model: v }, "model")
      } else if (
        key === "prompt" &&
        v.length <= 300 &&
        /^[^"\\\n\r]+$/.test(v) &&
        /纸船|小船|湖面|水彩|风筝|清晨|paper boat|山谷/.test(v)
      ) {
        obj[key] = ref("lab_prompts", { prompt: v }, "prompt")
      } else if (
        /^https:\/\/[^/?#@]+\/mock\/[\w-]+\/fixtures\/[\w.-]+\.(?:png|wav|mp4)$/.test(
          v
        )
      ) {
        const table = v.endsWith("png")
          ? "lab_pictures"
          : v.endsWith("wav")
            ? "lab_audio"
            : "lab_videos"
        obj[key] = ref(
          table,
          { url: v, name: v.split("/").pop(), category: "url", enabled: true },
          "url"
        )
      }
      if (obj[key] !== v) changed = true
    }
  }
  visit(b)
  if (!changed) return text
  // 仅替换目标字符串，保留原来的数字精度、空白、键顺序。
  const original = JSON.parse(text)
  const tokens = new Map()
  function compare(a, b) {
    if (typeof b === "string" && b.startsWith("<<db."))
      tokens.set(str(a), str(b))
    if (b && typeof b === "object")
      for (const k of Object.keys(b)) compare(a[k], b[k])
  }
  compare(original, b)
  const result = text.replace(/"(?:[^"\\]|\\.)*"/g, (v) => tokens.get(v) || v)
  return str(JSON.parse(result)) === str(b) ? result : text
}
function pricing(o) {
  const v = JSON.parse(o.variables.CASE_CACHE_CHECK)
  const row = seed("lab_meter", {
    model: v.name,
    scenario: v.label,
    channel: v.pin,
    usage: v.n,
    peak: v.price,
    offPeak: v.off,
  })
  const body = o.overrides.body
  const token = "TS_CACHE_1:" + v.n.join(":")
  check(body.text.includes(token) && o.scripts === "custom", "计价用例")
  body.text = body.text.replace(token, "TS_CACHE_1:<<lab_meter_values>>")
  o.preRequestScript +=
    '\n// 在发送前冻结本次实际用量及预期金额，计价时段仍由真实日志时间决定。\nconst meterRow=db.table("lab_meter").get("' +
    row.id +
    '");\n' +
    source(loadMeter)
  o.testScript = o.testScript
    .replace(
      /^const v=JSON\.parse\(get\("CASE_CACHE_CHECK"\).*$/m,
      'const v=JSON.parse(hopp.request.variables.get("lab_meter_snapshot"));'
    )
    .replace(
      'assert(v.name+" "+v.label',
      source(savePrice) + '\nassert(v.name+" "+v.label'
    )
  check(
    o.testScript.includes("lab_meter_snapshot") &&
      o.testScript.includes("lab_reconciliation"),
    "价格断言"
  )
  // 只保留协议与时段，移除写死的用量和价格。
  const { n, price, off, ...other } = v
  o.variables.CASE_CACHE_CHECK = str(other)
  count("prices")
}
function loadMeter() {
  const config = JSON.parse(
    hopp.request.variables.get("CASE_CACHE_CHECK") ||
      hopp.env.get("CASE_CACHE_CHECK")
  )
  if (
    !meterRow ||
    config.name !== meterRow.model ||
    config.pin !== meterRow.channel ||
    !Array.isArray(meterRow.usage) ||
    meterRow.usage.length !== 8 ||
    !meterRow.usage.every((n) => Number.isSafeInteger(n) && n >= 0) ||
    ![meterRow.peak, meterRow.offPeak].every(Number.isSafeInteger)
  )
    throw Error("计价用量配置无效")
  hopp.request.variables.set("lab_meter_values", meterRow.usage.join(":"))
  hopp.request.variables.set(
    "lab_meter_snapshot",
    JSON.stringify({
      ...config,
      n: meterRow.usage,
      price: meterRow.peak,
      off: meterRow.offPeak,
    })
  )
}
function savePrice() {
  db.table("lab_reconciliation").insert({
    source: "计价",
    requestId: String(rid),
    model: v.name,
    expected: String(expected),
    actual: String(row.quota),
    matched: row.quota === expected,
  })
}
function systemScripts(r, o) {
  if (o.scripts !== "custom") return
  if (r.title === "飞书试发") {
    const suffix = o.testScript.match(/const suffix="-(\w+)"/)?.[1]
    const route =
      suffix || (/本次试发仅成功投递一次/.test(o.testScript) ? "ok" : null)
    if (!route) return
    // 试发在测试脚本中发出，在投递前置取时间戳，不重复发出任何请求。
    if (suffix) o.testScript = "const labStart=Date.now();\n" + o.testScript
    else {
      o.preRequestScript =
        'hopp.request.variables.set("lab_start",String(Date.now()));\n' +
        o.preRequestScript
      o.testScript =
        'const labStart=Number(hopp.request.variables.get("lab_start"));\n' +
        o.testScript
    }
    o.testScript +=
      '\nconst received=db.table("' +
      notice +
      '").findOne({kind:"message",route:"/feishu/' +
      route +
      '",createdAt:{gte:new Date(labStart).toISOString()}});\nhopp.test("收件箱存在本次投递正文",()=>hopp.expect(!!received?.body).toBe(true));'
    count("notificationChecks")
  }
  if (r.title === "净额对账断言" && o.testScript.includes("ref.totals.quota")) {
    o.testScript +=
      '\nconst net=ref.totals.quota-ref.totals.refund_quota;\ndb.table("lab_reconciliation").insert({source:"区间净额",fromSec:start,toSec:end,expected:String(net),actual:String(j.net_quota),matched:ok&&j.net_quota===net});'
    count("netChecks")
  }
  if (
    r.title === "司辰与天枢消费净额对账" &&
    o.testScript.includes("o.totals.length")
  ) {
    o.testScript = o.testScript.replace(
      ' check("两端总净额',
      ' if(o.totals.length===1&&Number.isFinite(Number(o.totals[0].amount))&&unit>0){\n  const amount=(d.totals.quota-d.totals.refund_quota)*rate/unit;\n  db.table("lab_reconciliation").insert({source:"司辰 · "+currency,fromSec:start,toSec:end,expected:amount.toFixed(12),actual:Number(o.totals[0].amount).toFixed(12),matched:matches(d.totals,o.totals[0])});\n }\n check("两端总净额'
    )
    count("netChecks")
  }
}
function monitorChecks() {
  const settings = db
    .table("lab_faults")
    .find({ where: { scenario: labScenario }, limit: 20 }).items
  hopp.test("模拟策略及恢复参数有效", () =>
    hopp
      .expect(
        settings.length > 0 &&
          settings.every(
            (c) =>
              c.successRate >= 0 &&
              c.successRate <= 100 &&
              c.delayMs >= 0 &&
              c.delayMs <= 15000 &&
              c.failures >= 0 &&
              c.recoverSeconds >= 0 &&
              c.status >= 400 &&
              c.status <= 599 &&
              c.ttlSeconds >= 0 &&
              c.partialTokens >= 0 &&
              c.partialTokens <= 1024
          )
      )
      .toBe(true)
  )
}
function requestUpdates(r, path, cases) {
  const req = r.request,
    old = str(req),
    oldCases = str(cases)
  const base = path[0],
    body = req.body
  if (base === "网关流量模拟") {
    const data = JSON.parse(body.body)
    check(
      req.preRequestScript.includes("TS_ENV") &&
        req.preRequestScript.includes("mock"),
      "流量环境保护"
    )
    if (data.prompt) {
      const table = data.seconds ? "lab_video_inputs" : "lab_image_inputs"
      register(table, data.seconds ? "视频流量参数" : "图片流量参数", 0, {
        model: "text",
        prompt: "text",
        size: "text",
        input_reference: "text",
      })
      for (const prompt of [
        data.prompt,
        "测试流量，海边的白色风车缓慢转动。",
        "测试流量，林间晨雾逐渐散开。",
      ]) {
        const { model, size, input_reference } = data
        seed(table, {
          model,
          size,
          prompt,
          ...(input_reference ? { input_reference } : {}),
        })
      }
      for (const key of ["model", "prompt", "size", "input_reference"])
        if (data[key]) data[key] = "<<db." + table + ".random." + key + ">>"
    } else if (r.title === "同优先级渠道分流") {
      register("lab_chat_inputs", "对话流量参数", 0, {
        model: "text",
        content: "text",
      })
      for (const model of ["qwen-turbo", "glm-4-air"])
        for (const content of ["ts-mon-v1-fast", "ts-mon-v1-normal"])
          seed("lab_chat_inputs", { model, content })
      data.model = "<<db.lab_chat_inputs.random.model>>"
      data.messages[0].content = "<<db.lab_chat_inputs.random.content>>"
    } else {
      data.model = ref("lab_models", { model: data.model }, "model")
      const text = data.messages?.[0]?.content
      if (text && !text.includes("<<") && !text.startsWith("TS_CACHE_1:"))
        data.messages[0].content = ref(
          "lab_prompts",
          { prompt: text },
          "prompt"
        )
      if (text?.startsWith("TS_CACHE_1:")) {
        register("lab_cache_inputs", "缓存流量参数", 0, { content: "text" })
        for (const content of [
          text,
          "TS_CACHE_1:768:16:256:0:0:0:0:0",
          "TS_CACHE_1:1024:32:0:128:0:0:0:0",
        ])
          seed("lab_cache_inputs", { content })
        data.messages[0].content = "<<db.lab_cache_inputs.random.content>>"
      }
    }
    body.body = JSON.stringify(data, null, 2)
    count("traffic")
  } else {
    const model = base === "模型验证" || path[1] === "素材与资产"
    if (
      model &&
      body?.contentType === "application/json" &&
      !/request\.(body|setBody)/.test(req.preRequestScript)
    )
      body.body = bind(body.body)
    for (const o of cases) {
      if (o.variables.CASE_CACHE_CHECK) pricing(o)
      else if (
        model &&
        o.overrides.body.mode === "json" &&
        !/request\.(body|setBody)/.test(o.preRequestScript)
      )
        o.overrides.body.text = bind(o.overrides.body.text)
      systemScripts(r, o)
    }
    const scenario = {
      渠道与模型性能: "性能",
      缓存命中率与读写用量: "缓存",
      渠道冷却与规则命中: "恢复",
    }[r.title]
    if (scenario) {
      const extra =
        "\nconst labScenario=" + str(scenario) + ";\n" + source(monitorChecks)
      req.testScript += extra
      for (const o of cases) if (o.scripts === "custom") o.testScript += extra
    }
  }
  if (old !== str(req)) {
    check(HoppRESTRequest.safeParse(req).success, "请求格式 " + r.title)
    updates.push(r)
  }
  if (oldCases !== str(cases)) {
    check(CaseSchema.array().safeParse(cases).success, "用例格式 " + r.title)
    const before = JSON.parse(oldCases)
    metrics.cases =
      (metrics.cases || 0) +
      cases.filter((o, i) => str(o) !== str(before[i])).length
    changes.push({ id: r.id, cases })
  }
}

async function verify(servers, entries) {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const rules = servers.flatMap((s) => parseMockRules(s.ruleSet.rules))
  const rule = (id) => rules.find((r) => r.id === id)
  const selected = servers.find((s) =>
    s.ruleSet.rules.some((r) => r.id === "ts-drill-cache")
  )
  const plan = compileMock(parseMockRules(selected.ruleSet.rules))
  const pick = (body) =>
    prepareMock(
      plan,
      normalizeIncoming({
        path: "/ts-cache-v1/v1/chat/completions",
        method: "POST",
        body,
      })
    ).select({ hits: {}, states: {} })?.rule.id
  const probe = {
    model: "gpt-6.2-sol",
    stream: false,
    messages: [{ role: "user", content: "hi" }],
  }
  check(pick(probe) === "ts-mon-v1-cache-health-no-max", "缺省探测")
  check(
    pick({ ...probe, max_tokens: 16 }) === "ts-mon-v1-cache-health-probe",
    "原探测"
  )
  check(
    pick({ ...probe, max_tokens: 0 }) === "ts-cache-meter-v1-openai",
    "异常计价分流"
  )
  const refQuery = async (c) => cmd(c, "runner")
  let bindings = 0
  for (const { r, cases } of entries) {
    for (const obj of [r.request, ...cases]) {
      const body = obj.overrides?.body?.text ?? obj.body?.body
      if (typeof body === "string" && body.includes("<<db.")) {
        const vars = await resolveDataVariables(
          { body: { body } },
          [],
          refQuery
        )
        const args = new Map(vars.map((v) => [v.key, v.currentValue]))
        JSON.parse(
          body.replace(/<<(db\.[^<>]+)>>/g, (_, k) => {
            check(args.has(k), "参数引用")
            return args.get(k)
          })
        )
        bindings++
      }
      for (const src of [obj.preRequestScript, obj.testScript])
        if (src?.includes("db.table(")) new AsyncFunction("hopp", "db", src)
    }
  }
  console.log("已解析请求正文", bindings)
  // 沙箱使用独立数据副本，不把验证用的故障、回执或测试任务混入种子数据。
  const states = structuredClone(catalog)
  const run = (c) => {
    const state = states.get(c.table)
    check(state, c.table)
    if (c.op === "download") {
      const f = state.files.find((f) => f.id === c.id)
      return {
        name: f.name,
        mime: f.mime,
        base64: Buffer.from(f.bytes).toString("base64"),
      }
    }
    if (c.op === "upload") {
      const f = { id: randomUUID(), name: c.name, mime: c.mime }
      state.files.push({ ...f, bytes: Buffer.from(c.base64, "base64") })
      return f
    }
    return tableCommand(state, c, Date.now(), randomUUID, "mock:verify")
  }
  const call = async (id, body = {}, options = {}, idx = 0) => {
    const r = rule(id)
    const req = normalizeIncoming({
      method: r.method,
      path: r.pathMode === "exact" ? r.path : "/v1/chat/completions",
      body,
      ...options,
    })
    const s = r.steps[idx]
    try {
      const result = await resolveMockAction(
        s,
        req,
        options.params || {},
        async (c) => run(c),
        "test"
      )
      let json
      try {
        json = JSON.parse(result.body)
      } catch {}
      return { ...result, json }
    } catch (e) {
      console.error("沙箱", id, String(e.message).slice(0, 120))
      throw e
    }
  }
  for (const r of rules)
    for (const s of r.steps)
      if (s.script?.code) new AsyncFunction("request", "db", s.script.code)

  // 通过自动化实际使用的请求构造器检查变量生效顺序，只准备请求，不执行网络发送。
  const { prepareWorkbenchRequest, bindRunnerTables } = use(
    "./dist/node_modules/@apirequest/runner"
  )
  const { buildCaseRequest } = use("./dist/node_modules/@apirequest/data")
  bindRunnerTables((key, raw) =>
    str(raw ? { value: run(JSON.parse(raw)) } : {})
  )
  const sample = entries.find((e) =>
    e.cases.some((c) => c.variables.CASE_CACHE_CHECK)
  )
  const entry = sample.cases.find((c) => c.variables.CASE_CACHE_CHECK)
  const draft = buildCaseRequest(sample.r.request, entry)
  draft.preRequestScript = draft.preRequestScript.slice(
    draft.preRequestScript.indexOf("// 在发送前冻结")
  )
  const prepared = async (draft) => {
    const input = {
      draft: {
        ...draft,
        endpoint: "https://example.invalid/no-send",
        auth: { authType: "none", authActive: false },
        headers: [],
        params: [],
      },
      envs: { selected: [], global: [] },
      ancestorPre: [],
      ancestorPost: [],
      variables: [],
    }
    const out = await prepareWorkbenchRequest(input, AbortSignal.timeout(10000))
    if (!out.right) console.log("构造失败", str(out.left).slice(0, 130))
    check(out.right, "请求准备")
    return {
      request: out.right.request,
      body: JSON.parse(Buffer.from(out.right.relay.data, "base64")),
    }
  }
  const meter = await prepared(draft)
  check(
    str(meter.body).includes(
      "TS_CACHE_1:" + states.get("lab_meter").rows[0].usage.join(":")
    ) &&
      meter.request.requestVariables.some(
        (v) => v.key === "lab_meter_snapshot" && v.value
      ),
    "计价快照"
  )
  const traffic = entries.find((e) =>
    e.r.request.body?.body?.includes("lab_video_inputs.random.")
  )
  const media = await prepared({ ...traffic.r.request, preRequestScript: "" })
  check(
    media.body.model === "viduq1-classic" && !str(media.body).includes("<<db."),
    "流量参数"
  )
  let notifications = 0
  for (const r of rules.filter(
    (r) => r.path.startsWith("/feishu/") || /回调.*接收/.test(r.name)
  )) {
    for (const [i, s] of r.steps.entries()) {
      if (s.action === "disconnect") continue
      const res = await call(
        r.id,
        { id: "test", content: { text: "demo" }, sign: "placeholder" },
        {},
        i
      )
      const row = states
        .get(r.path.startsWith("/feishu/") ? notice : "lab_callbacks")
        .rows.at(-1)
      check(
        res.statusCode === row.status &&
          row.route === r.path &&
          row.body.content.text === "demo" &&
          !row.body.sign &&
          res.delayMs === s.delayMs,
        "收件 " + r.id
      )
      notifications++
    }
  }
  const channel = { headers: { "x-mock-channel-id": "406" } }
  const perf = () => call("ts-drill-phases", { model: "qwen-turbo" }, channel)
  for (const status of [200, 200, 503, 200, 200])
    check((await perf()).statusCode === status, "调权")
  const fault = (scenario, data) =>
    Object.assign(
      states.get("lab_faults").rows.find((x) => x.scenario === scenario),
      { enabled: true },
      data
    )
  fault("性能", { failures: 1, delayMs: 250 })
  check(
    (await perf()).statusCode === 503 && (await perf()).delayMs === 250,
    "可调故障"
  )
  const cache = (s) =>
    call(
      "ts-drill-cache",
      { model: "qwen-turbo", messages: [{ content: "TS_LAB:verify:" + s }] },
      channel
    )
  for (const [k, n] of [
    ["a:0", 0],
    ["a:1", 1024],
    ["b:2", 768],
    ["b:1900", 0],
  ])
    check(
      (await cache(k)).json.usage.prompt_tokens_details.cached_tokens === n,
      "缓存 " + k
    )
  fault("缓存", { mode: "fail" })
  check((await cache("c:1")).statusCode === 503, "缓存故障")
  fault("恢复", { failures: 2 })
  for (const status of [429, 429, 200])
    check(
      (await call("ts-mon-v1-recover-chat", probe, {}, 1)).statusCode ===
        status,
      "限流恢复"
    )
  check(
    (await call("ts-cache-meter-v1-openai", probe)).statusCode === 400,
    "缺失用量"
  )
  const asset = await call("assetqa-ctyun-upload", {
    file: { name: "sample.txt", mime: "text/plain", base64: "YWJj" },
  })
  const id = asset.json.data.Id
  const target = {
    path: "/v1/api/assets/" + id,
    params: { id },
    query: { download: "1" },
  }
  check(
    (await call("assetqa-ctyun-query", {}, target)).json.base64 === "YWJj",
    "附件下载"
  )
  await call("assetqa-ctyun-delete", {}, target)
  check(
    (await call("assetqa-ctyun-query", {}, target)).statusCode === 404,
    "附件删除"
  )

  const byUrl = await call("assetqa-ctyun-upload", {
    url: "https://example.invalid/mock/fixture/fixtures/blue.png",
  })
  check(
    !!states
      .get("lab_material_ctyun_56d375dbe2")
      .rows.find((x) => x.externalId === byUrl.json.data.Id)?.attachment,
    "素材引用"
  )
  const image = await call(
    "qa-model-ali-images",
    { model: "wan2.6-t2i", parameters: { n: 2 } },
    { path: "/api/v1/services/aigc/image-generation/generation" }
  )
  const imageId = image.json.output.task_id
  check(!!imageId, "异步图片创建")
  const imageResult = await call(
    "qa-model-ali-image-status",
    {},
    { method: "GET", path: "/api/v1/tasks/" + imageId }
  )
  check(imageResult.json.output.task_status === "SUCCEEDED", "异步图片结果")
  const video = await call("assetqa-ark-video-submit")
  const poll = () =>
    call(
      "assetqa-ark-video-query",
      {},
      { path: "/api/v3/contents/generations/tasks/" + video.json.id }
    )
  check(
    (await poll()).json.status === "running" &&
      (await poll()).json.status === "succeeded",
    "视频"
  )
  const job = await call("qa-model-seed25", { resolution: "720p", duration: 5 })
  const query = () =>
    call(
      "qa-model-seed25-status",
      {},
      { path: "/api/v3/contents/generations/tasks/" + job.json.id }
    )
  for (const control of ["failed", "cancelled", "succeeded"]) {
    states.get("lab_video_jobs").rows.at(-1).control = control
    check((await query()).json.status === control, "任务状态 " + control)
  }
  const pics = await call(
    "qa-model-gpt-image",
    { model: "gpt-image-2.6-flare", n: 3 },
    { path: "/v1/images/generations" }
  )
  check(new Set(pics.json.data.map((it) => it.b64_json)).size === 3, "多图")
  console.log(
    "沙箱已验证收件步骤",
    notifications,
    "以及探测、计价异常、调权、缓存、恢复、附件、视频和多图"
  )
}

async function publish(servers) {
  // 重复读快照和数据库版本共同保护已打开的编辑器。并发保存时整体回滚，不覆盖用户修改。
  const [config] = await q(
    'select id,value from "WorkbenchConfig" where "ownerUid"=$1 and kind=$2 for update',
    owner,
    "data-folders"
  )
  check(config, "目录")
  for (const [code, t] of catalog) {
    if (t.old) {
      const rows = await q(
        'update "DataTable" set meta=$1,version=version+1 where id=$2 and owner=$3 and version=$4 returning id',
        t.meta,
        t.id,
        owner,
        t.old.version
      )
      check(rows.length === 1, "原表版本 " + code)
      continue
    }
    await q(
      'insert into "DataTable"(id,owner,code,meta) values($1,$2,$3,$4)',
      t.id,
      owner,
      code,
      t.meta
    )
    for (const f of t.files)
      await q(
        'insert into "DataFile"("tableId",id,name,mime,bytes,retained) values($1,$2,$3,$4,$5,true)',
        t.id,
        f.id,
        f.name,
        f.mime,
        f.bytes
      )
    if (!t.rows.length) continue
    await q(
      "insert into \"DataRow\"(\"tableId\",id,value,expires) select $1,x->>'id',x,(x->>'expiresAt')::timestamptz from jsonb_array_elements($2::jsonb) x",
      t.id,
      str(t.rows)
    )
    await q(
      'insert into "DataChange"("tableId","changeId","rowId",value) select $1,x->>\'id\',x->>\'rowId\',x from jsonb_array_elements($2::jsonb) x',
      t.id,
      str(t.changes.slice().reverse())
    )
  }
  const used = (
    await q(
      "select distinct meta->>'folder' as name from \"DataTable\" where owner=$1",
      owner
    )
  ).map((r) => r.name)
  const paths = JSON.parse(config.value)
  const keep = paths.filter(
    (p) =>
      !["天枢 · 外部服务", "天枢 · 上游接口"].includes(p) ||
      [...used, ...paths.filter((x) => x !== p)].some(
        (x) => x === p || x?.startsWith(p + "/")
      )
  )
  await q(
    'update "WorkbenchConfig" set value=$1,"updatedOn"=now() where id=$2 and "ownerUid"=$3',
    str([...new Set([...group, ...keep])]),
    config.id,
    owner
  )
  // 用户请求摘要由原库触发器同步。用例 ID、名称、超时不变，保留自动化选择及顺序。
  for (const r of updates) {
    const rows = await q(
      'update "UserRequest" set request=$1,"updatedOn"=now() where id=$2 and "userUid"=$3 returning id',
      r.request,
      r.id,
      owner
    )
    check(rows.length === 1, "请求版本")
  }
  for (const r of changes) {
    const summary = r.cases.map(({ id, name, timeoutMs }) => ({
      id,
      name,
      timeoutMs,
    }))
    const rows = await q(
      'update "WorkbenchRequestCases" set value=$1,summary=$2::jsonb,revision=revision+1,"updatedOn"=now() where "requestID"=$3 and "ownerUid"=$4 returning value',
      encrypt(str(r.cases)),
      str(summary),
      r.id,
      owner
    )
    check(
      rows.length === 1 && decrypt(rows[0].value) === str(r.cases),
      "用例回读"
    )
  }
  for (const s of servers) {
    const rows = await q(
      'update "MockServer" set "ruleSet"=$1,"configVersion"=$2,"updatedOn"=now() where id=$3 and "creatorUid"=$4 and "configVersion"=$5 returning id',
      s.ruleSet,
      randomUUID(),
      s.id,
      owner,
      s.configVersion
    )
    check(rows.length === 1, "规则版本")
  }
}

async function main() {
  await client.connect()
  await q(
    "BEGIN ISOLATION LEVEL REPEATABLE READ " +
      (apply ? "READ WRITE" : "READ ONLY")
  )
  try {
    const servers = await q(
      'select id,name,"configVersion","ruleSet" from "MockServer" where "creatorUid"=$1 and "deletedAt" is null and name like $2',
      owner,
      "天枢 · %"
    )
    const tables = await q(
      'select id,meta,code,version from "DataTable" where owner=$1',
      owner
    )
    const all = servers.flatMap((s) => s.ruleSet.rules)
    check(servers.length === 3, "服务范围")
    if (tables.some((t) => t.code === "lab_meter")) {
      check(
        all.some((r) => r.id === "ts-mon-v1-cache-health-no-max") &&
          tables.some((t) => t.code === "lab_callbacks"),
        "迁移状态"
      )
      console.log("迁移已执行，保留后续编辑")
      return
    }
    setup(tables, all)
    const inherited = "ts-mon-v1-cache-health-probe"
    const upstream = servers.find((s) =>
      s.ruleSet.rules.some((r) => r.id === inherited)
    )
    const health = structuredClone(all.find((r) => r.id === inherited))
    health.id = "ts-mon-v1-cache-health-no-max"
    health.name = "缓存监控 · 健康探测 · 未传最大令牌数"
    health.priority--
    health.conditions = health.conditions.map((c) =>
      c.key === "max_tokens"
        ? { source: "body", key: "max_tokens", operator: "absent" }
        : c
    )
    upstream.ruleSet.rules.push(health)
    for (const r of all) install(r)
    for (const server of servers) parseMockRules(server.ruleSet.rules)
    const folders = new Map(
      (
        await q(
          'select title,id,"parentID" from "UserCollection" where "userUid"=$1',
          owner
        )
      ).map((r) => [r.id, r])
    )
    const requests = await q(
      'select r.id,r.title,r."collectionID",r.request,c.value from "UserRequest" r join "WorkbenchRequestCases" c on r.id=c."requestID" and r."userUid"=c."ownerUid" where r."userUid"=$1',
      owner
    )
    const entries = []
    for (const r of requests) {
      const path = []
      for (
        let f = folders.get(r.collectionID);
        f && path.length < 15;
        f = folders.get(f.parentID)
      )
        path.unshift(f.title)
      if (!["网关流量模拟", "系统功能验证", "模型验证"].includes(path[0]))
        continue
      const cases = JSON.parse(decrypt(r.value))
      requestUpdates(r, path, cases)
      entries.push({ r, cases })
    }
    check(
      metrics.prices === 911 &&
        metrics.traffic === 10 &&
        metrics.notificationChecks === 7 &&
        metrics.netChecks === 2,
      "配置覆盖 " + str(metrics)
    )
    check(
      !tables.some((t) => catalog.has(t.code) && !catalog.get(t.code).old),
      "同名表"
    )
    const seeds = [...catalog.values()].filter((t) => !t.old)
    console.log(
      str({
        apply,
        metrics,
        requests: updates.length,
        caseSets: changes.length,
        newTables: seeds.length,
        rows: seeds.reduce((a, t) => a + t.rows.length, 0),
        files: seeds.reduce((a, t) => a + t.files.length, 0),
      })
    )
    await verify(servers, entries)
    if (apply) {
      await publish(servers)
      await q("commit")
      console.log("配置更新已提交")
    }
  } finally {
    await q("rollback").catch(() => {})
    await client.end()
    await mockScriptPool.close()
  }
}
main().catch((e) => {
  console.error(
    e.message?.startsWith("检查失败") ? e.message : e.code || e.name,
    String(e.stack)
      .split("\n")
      .filter((x) => x.trim().startsWith("at "))
      .slice(0, 5)
      .join("\n")
  )
  process.exitCode = 1
})
