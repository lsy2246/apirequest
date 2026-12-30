// 测试服务器上由工作台后端目录执行。旧样本保留原单价和原始额度，实际日志仅参与断言。
// 文件作为模块由同步工具调用，先预检，再对已核对的版本做事务更新。
const str = JSON.stringify

function check(value, message) {
  if (!value) throw Error(message)
}
function tokenRate(v) {
  const m =
    /^\[((?:text|token)\.(?:input(?:\.cache_(?:read|write))?|output)) ([\d.]+) (USD|CNY) token\]$/.exec(
      v.CASE_ASSERT
    )
  if (!m || v.CASE_WORKER.split("｜")[0] !== m[1]) return
  const rate = Number(m[2]) / (m[3] === "CNY" ? 7 : 1)
  if (Number.isFinite(rate) && rate > 0) return rate
}
// 输出也需要输入，必须从同型号、同档位的独立输入样本取得单价，不能用消费日志倒推。
function contextWindow(worker) {
  const field = (k) =>
    Number(worker.match(new RegExp("'" + k + "': (\\d+)"))?.[1] || 0)
  return [Math.max(100, field("gt") + 1, field("gte")), field("lte") || 1100000]
}
// 仅提取发布价表中的常量单价与简单条件。未知语法、重叠档位均不推断。
// 不使用 eval，也不取实扣结果作为预期。通过原价、上下文区间和请求参数消除档位歧义。
function condition(line, body, length) {
  const matches = line
    .replace(
      /\(param\("(\w+)"\) \?\? ("\w+"|true|false)\) == ("\w+"|true|false)/g,
      (_, k, d, v) => str((body[k] ?? JSON.parse(d)) === JSON.parse(v))
    )
    .replace(/pc_cache_mode == "(explicit|implicit)"/g, (_, v) =>
      str((body.cached_content ? "explicit" : "implicit") === v)
    )
    .replace(/len (<=|>=|>|<) (\d+)/g, (_, op, a) =>
      str(
        op === "<"
          ? length < +a
          : op === ">"
            ? length > +a
            : op === "<="
              ? length <= +a
              : length >= +a
      )
    )
  if (!/^(?:true|false|\(|\)| and | or )+$/.test(matches)) return
  let current = matches
  for (let i = 0; i < 24; i++) {
    const reduced = current
      .replace(/\((true|false)\)/g, "$1")
      .replace(/(true|false) and (true|false)/g, (_, x, y) =>
        str(x === "true" && y === "true")
      )
      .replace(/(true|false) or (true|false)/g, (_, x, y) =>
        str(x === "true" || y === "true")
      )
    if (current === reduced) break
    current = reduced
  }
  if (current === "true" || current === "false") return current === "true"
}
function lookup(expr, term, body, length, peak) {
  const section = expr
    .split("(" + term + " == 0 ? 0.0 : " + term + " * ")[1]
    ?.split("unpriced()")[0]
  if (!section) return
  const choices = section.split("== 1 ? ").at(-1)
  const matches = []
  for (const m of choices.matchAll(/\((pc_g\d+) \? ([\d.]+) : /g)) {
    const cond = expr.split("let " + m[1] + " = ")[1]?.split(";")[0]
    if (!cond) return
    const valid =
      cond.includes("pc_cn_holiday == false") && cond.includes('hour("UTC")')
        ? peak !== cond.startsWith("!")
        : condition(cond, body, length)
    if (valid === undefined) return
    if (valid) matches.push(Number(m[2]))
  }
  if (matches.length === 1) return matches[0]
}
function resolveTerms(expr, rate, slot, body, min, max, time) {
  const term = ["p", "c", "cr", "cc", "cc1h", "cc12h"][slot]
  const sizes = new Set([min])
  for (const m of expr.matchAll(/len (>=|>) (\d+)/g)) {
    const start = Number(m[2]) + (m[1] === ">" ? 1 : 0)
    if (start > min && start <= max && start <= 1100000) sizes.add(start)
  }
  const hits = []
  for (const n of sizes) {
    for (const explicit of (slot === 2 || slot === 3) &&
    expr.includes("pc_cache_mode")
      ? [false, true]
      : [false]) {
      const params = explicit
        ? { ...body, cached_content: "ts-cache-audit" }
        : body
      const perUnit = lookup(expr, term, params, n, true)
      const off = time ? lookup(expr, term, params, n, false) : perUnit
      if (![perUnit, off].some((x) => Math.abs(x - rate) < 1e-8)) continue
      const input = slot === 1 ? lookup(expr, "p", params, n, true) : 0
      const offInput =
        time && slot === 1 ? lookup(expr, "p", params, n, false) : input
      if ([perUnit, off, input, offInput].every(Number.isFinite))
        hits.push({ length: n, input, offInput, perUnit, off, explicit })
    }
  }
  return hits[0]
}
// 同一计价分项同时导入了活动价和原价时，用已核对的原价样本校验同档。
// 将重复的活动价请求改为不同用量的边界样本，保留原 ID，避免全选计划丢失引用。
function listPriceCase(o, peers) {
  const v = o.variables,
    m = v.CASE_MODEL
  const gemini = m === "gemini-3.8-flash"
  if (!gemini && !["qwen3.7-plus", "qwen3.7-plus-2026-05-26"].includes(m))
    return
  const discounted = tokenRate(v)
  if (
    !discounted ||
    (!gemini && !v.CASE_WORKER.includes("service_tier=standard"))
  )
    return
  const full = peers.filter(
    ({ variables: p }) =>
      p.CASE_MODEL === m &&
      p.CASE_WORKER === v.CASE_WORKER &&
      p.CASE_BILLING_MODE === "unit-v1" &&
      Math.abs(tokenRate(p) * (gemini ? 0.5 : 0.8) - discounted) < 1e-10
  )
  if (full.length !== 1) return
  v.CASE_ASSERT = full[0].variables.CASE_ASSERT
  const n = gemini ? 1000 : contextWindow(v.CASE_WORKER)[1]
  o.name += " · 原价 " + n + " tokens"
  return n
}
function transformText(o, peers, templates, pins, prices, times) {
  const v = o.variables,
    model = v.CASE_MODEL,
    worker = v.CASE_WORKER
  if (o.scripts !== "inherit" || o.testScript || o.preRequestScript) return
  const boundary = listPriceCase(o, peers)
  const rate = tokenRate(v)
  if (!rate) return
  const body = JSON.parse(o.overrides.body.text)
  if (
    body.messages?.[0]?.content !== "price audit" ||
    body.messages.length !== 1
  )
    return
  const [min, max] = boundary ? [boundary, boundary] : contextWindow(worker)
  if (min > max || min > 1100000) return
  const ttl = worker.match(/cache_ttl=(\w+)/)?.[1],
    speed = worker.match(/speed=(\w+)/)?.[1]
  const slot = worker.includes("cache_read")
    ? 2
    : worker.includes("cache_write")
      ? ttl === "1h"
        ? 4
        : ttl === "12h"
          ? 5
          : 3
      : worker.includes(".output")
        ? 1
        : 0
  // 一小时写入只能通过原生消息协议表达，其他用例保留 Chat 接口。
  const pin = slot === 4 ? 398 : 397
  if (!pins.get(pin)?.has(model)) return
  const template = templates.get(pin),
    usage = [0, 0, 0, 0, 0, 0, 0, 0]
  if (speed) body.speed = speed
  const time = times.get(model) || ""
  // Claude 的五折仅适用于 /v1/messages/batches。这里保留原 batch 参数，
  // 验证同步网关入口不会因该参数误打折。仅当标准单价与官方五折关系吻合时更新。
  const synchronous =
    model.startsWith("claude-") &&
    body.service_tier === "batch" &&
    speed === "standard" &&
    !prices[model]?.includes("service_tier")
  const terms = resolveTerms(
    prices[model] || "",
    synchronous ? rate * 2 : rate,
    slot,
    body,
    min,
    max,
    time
  )
  if ((time || synchronous || boundary) && !terms) return
  if (synchronous) o.name += " · 同步请求不享受批量折扣"
  if (terms?.explicit) body.cached_content = "ts-cache-audit"
  const length = terms?.length ?? min
  // 旧版 Haiku 的两档同名，复测报告需要区分跨越十万输入的两种请求。
  if (synchronous && model === "claude-haiku-5-5" && slot === 1)
    o.name += " · 输入 " + length + " tokens"
  const n = slot === 1 ? 20 : length
  usage[slot] = n
  let total = (terms?.perUnit ?? rate) * n
  if (slot === 1) {
    let inputWorker = worker.replace(".output", ".input")
    // 这两个千问版本只按思考开关区分输出价，输入沿用同版本的标准档。
    // 智谱的文本输入共用 token.input，不能把图片或缓存单价混入。
    if (
      ["qwen-plus-2025-04-28", "qwen-plus-2025-07-14"].includes(model) &&
      typeof body.enable_thinking === "boolean" &&
      worker ===
        "text.output｜service_tier=standard / thinking=" +
          (body.enable_thinking ? "True" : "False")
    )
      inputWorker = "text.input｜service_tier=standard"
    if (
      ["glm-5.3-flash", "glm-5.3-flash-260828"].includes(model) &&
      worker === "text.output｜标准档"
    )
      inputWorker = "token.input｜标准档"
    const variants = peers.filter(
      (x) =>
        x.variables.CASE_MODEL === model &&
        x.variables.CASE_WORKER === inputWorker
    )
    const rates = [
      ...new Set(variants.map((x) => tokenRate(x.variables)).filter(Boolean)),
    ]
    if (!terms && rates.length !== 1) return
    usage[0] = length
    total += length * (terms?.input ?? rates[0])
  }
  body.messages[0].content = "TS_CACHE_1:" + usage.join(":")
  body.max_tokens = Math.max(body.max_tokens, usage[1])
  const expected = Math.round(total / 2)
  check(Number.isSafeInteger(expected) && expected >= 0, "无效预期")
  const spec = {
    name: model,
    pin,
    n: usage,
    label: worker,
    price: expected,
    off: time
      ? Math.round((terms.off * n + terms.offInput * length) / 2)
      : expected,
    time,
  }
  o.variables = {
    ...v,
    CASE_ORIGINAL_QUOTA: v.CASE_EXPECT_QUOTA,
    CASE_EXPECT_QUOTA: String(expected),
    CASE_BILLING_MODE: "unit-v1",
    CASE_UNIT_SPEC: str(spec),
  }
  o.scripts = "custom"
  o.overrides.endpoint = template.overrides.endpoint
  o.overrides.headers = structuredClone(template.overrides.headers)
  o.overrides.body.text = str(body)
  o.timeoutMs = Math.max(o.timeoutMs, template.timeoutMs)
  if (pin === 398) o.name += " · 原生消息 1h"
  o.preRequestScript = `// 受控用量只能使用专用 Mock 渠道。
if(hopp.env.get("TS_ENV")!=="mock"||!hopp.env.get("TS_KEY")||!hopp.env.get("TS_ADMIN_PAT"))throw Error("单价验证仅限 Mock");
const raw=hopp.request.variables.get("CASE_UNIT_SPEC")||hopp.env.get("CASE_UNIT_SPEC");
const sample=JSON.parse(raw);
if(sample.name!==hopp.env.get("CASE_MODEL")||sample.pin!==${pin}||!Number.isSafeInteger(sample.price))throw Error("单价样本不匹配");
hopp.request.variables.set("lab_meter_snapshot",raw);`
  const script = template.testScript
  const before = script.indexOf('db.table("lab_reconciliation")'),
    after = script.indexOf('assert(v.name+" "+v.label')
  check(
    before > 0 && after > before && script.includes("row.channel===v.pin"),
    "计价模板变化"
  )
  // 单价断言直接记在运行报告。与缓存测试并行时不争写共享对账表。
  o.testScript =
    script.slice(0, before) +
    'hopp.test("["+v.label+"] 实扣 "+row.quota+" 预期 "+expected,()=>hopp.expect(row.quota).toBe(expected));'
  return "text"
}
// 只在同一单价能明确对应当前模型、动作、分辨率、时长和错峰状态时修正。
// 价表只读取常量条件，不执行数据库中的表达式。缺少条件的分段价和附加费留待核对。
function wanVideo(o, prices) {
  const v = o.variables,
    b = JSON.parse(o.overrides.body.text)
  const m = /^\[video.output ([0-9.]+) CNY second\]$/.exec(v.CASE_ASSERT)
  const expr = prices[v.CASE_MODEL]
  if (
    !m ||
    !expr ||
    !/^(720|1080)P$/.test(b.size) ||
    !v.CASE_WORKER.endsWith("resolution=" + b.size) ||
    !/^[1-9]\d?$/.test(b.seconds) ||
    b.metadata
  )
    return
  // 万相按秒计费；Flash 的有声和无声用例必须实际传入不同的上游参数。
  const rate = Number(m[1]) / 7
  const candidates = []
  for (const match of expr.matchAll(
    /(?:u\("audio"\) == (true|false) and )?u\("resolution"\) == "(\d+P)"\)+ \? ([0-9.]+) :/g
  )) {
    if (match[2] === b.size && Math.abs(Number(match[3]) - rate) < 1e-9)
      candidates.push(match[1])
  }
  if (candidates.length !== 1) return
  if (v.CASE_MODEL.endsWith("flash")) {
    if (!candidates[0]) return
    const audio = candidates[0] === "true"
    b.metadata = { parameters: { audio } }
    o.name += audio ? " · 有声" : " · 无声"
    o.overrides.body.text = str(b)
  }
  o.variables = {
    ...v,
    CASE_ORIGINAL_QUOTA: v.CASE_EXPECT_QUOTA,
    CASE_EXPECT_QUOTA: String(Math.round(rate * Number(b.seconds) * 500000)),
    CASE_USAGE_VERSION: "video-v1",
  }
  return "wan"
}
function transformVideo(o, prices, picture) {
  // 自定义脚本可能只断言任务号，未执行继承的计费验证，不能计为已核对的单价用例。
  if (o.scripts !== "inherit") return
  if (
    ["wan2.6-t2v", "wan2.6-i2v", "wan2.6-i2v-flash"].includes(
      o.variables.CASE_MODEL
    )
  )
    return wanVideo(o, prices)
  // 附加费是基础视频之外的增量。Q2 的音频附加费只适用于参考生，不能用文生替代。
  const extra = /^\[video\.(audio|prompt) ([0-9.]+) CNY video\]$/.exec(
    o.variables.CASE_ASSERT
  )
  const name = o.variables.CASE_MODEL
  if (
    extra &&
    picture &&
    ["viduq2", "viduq2-turbo", "viduq2-pro"].includes(name)
  ) {
    const spec = JSON.parse(o.overrides.body.text)
    if (spec.size !== "1280x720" || spec.seconds !== "5" || spec.metadata)
      return
    const mode = name === "viduq2" ? "reference_to_video" : "image_to_video"
    const expr = prices[name],
      audio = extra[1] === "audio"
    const lines = expr
      .split("; ")
      .filter(
        (x) =>
          x.startsWith("let pc_g") &&
          x.includes(
            'u("duration") == 5 and u("off_peak") == false and u("operation") == "' +
              mode +
              '" and u("resolution") == "720p"'
          )
      )
    if (lines.length !== 1) return
    const key = lines[0].split(" ")[1]
    const cost = Number(
      expr
        .split("== 1 ? ")
        .at(-1)
        .split("(" + key + " ? ")[1]
        ?.split(" : ")[0]
    )
    const add = Number(extra[2]) / 7
    if (
      !Number.isFinite(cost) ||
      !expr.includes(audio ? 'u("audio") == true' : 'u("is_rec") == true') ||
      !expr.includes(add.toFixed(12).slice(0, -1))
    )
      return
    spec.images = [picture]
    spec.metadata = { action: mode, audio, is_rec: !audio, off_peak: false }
    o.overrides.body.text = str(spec)
    o.name += audio ? " · 视频与音频" : " · 视频与推荐提示词"
    o.variables = {
      ...o.variables,
      CASE_ORIGINAL_QUOTA: o.variables.CASE_EXPECT_QUOTA,
      CASE_EXPECT_QUOTA: String(Math.round((cost + add) * 500000)),
      CASE_USAGE_VERSION: "video-v1",
    }
    return "extra-video"
  }
  const v = o.variables,
    m = /^\[video.output ([\d.]+) CNY video\]$/.exec(v.CASE_ASSERT)
  const match =
    /^video.output｜resolution=(\d+p) \/ output_duration_seconds=(\d+)$/.exec(
      v.CASE_WORKER
    )
  if (
    !match ||
    !m ||
    !["viduq2", "viduq2-pro", "viduq2-turbo"].includes(v.CASE_MODEL)
  )
    return
  const b = JSON.parse(o.overrides.body.text)
  if (
    b.size !== match[1] ||
    String(b.seconds) !== match[2] ||
    b.metadata ||
    b.prompt !== "price audit"
  )
    return
  const operation =
    b.images?.length === 1
      ? "image_to_video"
      : b.images?.length
        ? "start_end_to_video"
        : "text_to_video"
  const expr = prices[v.CASE_MODEL],
    cost = Number(m[1]) / 7
  const branches = expr.split("; "),
    formula = branches.pop().split("== 1 ? ").at(-1)
  const modes = new Set(),
    refs = new Set()
  for (const line of branches) {
    const key = line.match(/^let (pc_g\d+) = /)?.[1]
    if (!key) continue
    const unit = Number(
      formula.match(new RegExp("\\(" + key + " \\? ([0-9.]+) :"))?.[1]
    )
    if (!(Math.abs(unit - cost) < 1e-10)) continue
    for (const off of [true, false]) {
      const cond = `u("audio") == false and u("duration") == ${b.seconds} and u("off_peak") == ${off} and u("operation") == "${operation}" and u("resolution") == "${b.size}"`
      const matchMode = (condition) =>
        line.includes(condition) ||
        (!off &&
          line.includes(
            "(" + condition.slice(condition.indexOf('u("duration')) + ")"
          ))
      if (matchMode(cond)) modes.add(off)
      if (
        matchMode(cond.replace('"' + operation + '"', '"reference_to_video"'))
      )
        refs.add(off)
    }
  }
  // 旧生成器把参考生与图生、文生写成了同一请求。仅在原动作无匹配、
  // 参考生唯一命中原价时，显式声明动作并使用工作台内的图片。
  const reference =
    modes.size === 0 &&
    refs.size === 1 &&
    picture &&
    v.CASE_MODEL !== "viduq2-turbo"
  if (!reference && modes.size !== 1) return
  const off = (reference ? refs : modes).has(true)
  b.metadata = { off_peak: off, audio: false, is_rec: false }
  if (reference) {
    b.metadata.action = "reference_to_video"
    b.images = [picture]
    o.name += " · 参考生视频"
  }
  o.overrides.body.text = str(b)
  o.name += off ? " · 错峰" : " · 常规"
  o.variables = {
    ...v,
    CASE_ORIGINAL_QUOTA: v.CASE_EXPECT_QUOTA,
    CASE_EXPECT_QUOTA: String(Math.round(cost * 500000)),
    CASE_USAGE_VERSION: "video-v1",
  }
  return "video"
}
// 固定用量的人民币样本保留原始额度。仅迁移可由旧汇率精确再现的案例，
// 不在运行时随实扣变化。7 是本轮从测试服务器核对的汇率，单价单位为元/百万。
function repriceFixture(o, endpoint) {
  const v = o.variables
  if (
    o.scripts !== "inherit" ||
    v.CASE_ORIGINAL_QUOTA ||
    !o.overrides.body?.text
  )
    return
  const m = v.CASE_MODEL
  let cost
  if (
    m === "qwen3-tts-flash" &&
    endpoint === "<<TS_BASE>>/v1/audio/speech" &&
    v.CASE_ASSERT === "[text.input 0.8 CNY character]"
  ) {
    const input = JSON.parse(o.overrides.body.text).input
    if (typeof input !== "string" || !/^[一-龥]+$/.test(input)) return
    // 百炼按每万字符报价，中文样本按 Unicode 字符计数，不使用 UTF-8 字节数。
    v.CASE_ORIGINAL_QUOTA = v.CASE_EXPECT_QUOTA
    v.CASE_EXPECT_QUOTA = String(
      Math.round(([...input].length * 0.8 * 500000) / 10000 / 7)
    )
    v.CASE_ASSERT = "[text.input 0.8 CNY / 10000 characters]"
    return "fixture"
  }
  if (["kimi-k3.1-pro", "glm-5.3-prime"].includes(m)) {
    if (
      endpoint !== "<<TS_BASE>>/v1/chat/completions" ||
      v.CASE_WORKER !== "标准文本计价"
    )
      return
    const b = JSON.parse(o.overrides.body.text)
    if (
      b.messages?.length !== 1 ||
      b.messages[0].content !== "price audit" ||
      b.service_tier !== "standard"
    )
      return
    // 标准 Chat Mock 固定返回 100 输入、20 输出。
    const [input, output] = m === "kimi-k3.1-pro" ? [13, 68] : [16, 56]
    cost = 100 * input + 20 * output
  } else if (
    endpoint === "<<TS_BASE>>/api/v3/contents/generations/tasks" &&
    [
      "doubao-seedance-2-5-flash",
      "doubao-seedance-2-0-mini",
      "doubao-seedance-2-0-fast",
    ].includes(m)
  ) {
    const b = JSON.parse(o.overrides.body.text)
    if (
      b.duration !== 5 ||
      b.resolution !== "720p" ||
      b.ratio ||
      !Array.isArray(b.content)
    )
      return
    const types = b.content.map((c) => c.type).join(",")
    if (
      types !== "text" &&
      !(m === "doubao-seedance-2-5-flash" && types === "text,video_url")
    )
      return
    // 仅核对提交时预扣，异步终态结算由轮询用例单独验证。
    const rate =
      m === "doubao-seedance-2-0-fast"
        ? 37
        : m === "doubao-seedance-2-0-mini"
          ? 23
          : types === "text"
            ? 46
            : 28
    cost = ((b.duration * 1280 * 720 * 24) / 1024) * rate
  } else return
  if (Math.round(cost / 2 / 6.6757) !== Number(v.CASE_EXPECT_QUOTA)) return
  v.CASE_ORIGINAL_QUOTA = v.CASE_EXPECT_QUOTA
  v.CASE_EXPECT_QUOTA = String(Math.round(cost / 2 / 7))
  return "fixture"
}

// 音频分项采用独立的合成上游用量。普通请求保留原有响应，避免改变常驻模拟流量。
// 音频输出的文本输入也需要结算，使用固定的 100 个文本输入和 20 个音频输出。
const audioModels = ["gpt-audio", "gpt-audio-mini", "gpt-audio-2025-08-28"]
const audioParts = ["text.input", "text.output", "audio.input", "audio.output"]
function audioFixture(o, endpoint, pool) {
  const v = o.variables,
    model = v.CASE_MODEL,
    part = v.CASE_WORKER?.split("｜")[0]
  if (
    endpoint !== "<<TS_BASE>>/v1/chat/completions" ||
    !audioModels.includes(model) ||
    !audioParts.includes(part)
  )
    return
  const b = JSON.parse(o.overrides.body.text)
  if (
    b.messages?.length !== 1 ||
    b.messages[0].content !== "price audit" ||
    b.service_tier !== "standard" ||
    o.preRequestScript
  )
    return
  if (
    o.scripts !== "inherit" &&
    o.testScript !==
      'hopp.test("网关 HTTP 200", () => hopp.expect(hopp.response.statusCode).toBe(200));'
  )
    return
  const prices =
    model === "gpt-audio-mini" ? [0.6, 2.4, 10, 20] : [2.5, 10, 32, 64]
  const rate = prices[audioParts.indexOf(part)]
  if (v.CASE_ASSERT !== "[" + part + " " + rate.toFixed(2) + " USD token]")
    return
  const output = part === "audio.output"
  b.messages[0].content = "TS_AUDIO_UNIT_1:" + part
  b.max_tokens = 32
  if (output) {
    b.modalities = ["text", "audio"]
    b.audio ??= { voice: "alloy", format: "wav" }
  }
  v.CASE_ORIGINAL_QUOTA = v.CASE_EXPECT_QUOTA
  v.CASE_EXPECT_QUOTA = String(
    Math.round(
      (rate * (part.endsWith("input") ? 100 : 20) +
        (part.endsWith("output") ? 100 * prices[0] : 0)) /
        2
    )
  )
  v.CASE_USAGE_VERSION = "audio-v1"
  o.overrides.body.text = str(b)
  // 文本与音频输入分项不要求返回语音，仍按请求号复核一次消费及计量明细。
  const example = pool.find(
    (x) =>
      x.variables.CASE_MODEL === "gemini-3.8-flash" &&
      x.variables.CASE_BILLING_MODE === "unit-v1"
  )
  const script = example?.testScript || "",
    start = script.indexOf("const meter="),
    end = script.indexOf("let rows=[];"),
    peak = script.indexOf("const peak=")
  check(
    start > 0 &&
      end > start &&
      peak > end &&
      script.includes("row.channel===v.pin"),
    "音频计量模板变化"
  )
  o.scripts = "custom"
  v.CASE_UNIT_SPEC = str({
    name: model,
    pin: 307,
    price: Number(v.CASE_EXPECT_QUOTA),
    label: v.CASE_WORKER,
    part,
  })
  o.preRequestScript = example.preRequestScript.replace(
    "sample.pin!==397",
    "sample.pin!==307"
  )
  check(o.preRequestScript.includes("sample.pin!==307"), "音频渠道变化")
  o.testScript =
    script.slice(0, start) +
    `const response=hopp.response.body.asJSON(),u=response?.usage;
assert("区分文本和音频用量",u?.prompt_tokens===100&&u.completion_tokens===(v.part.endsWith("output")?20:0)&&(u.prompt_tokens_details?.audio_tokens||0)===(v.part==="audio.input"?100:0)&&(u.completion_tokens_details?.audio_tokens||0)===(v.part==="audio.output"?20:0));
if(v.part==="audio.output")assert("返回音频",response.choices?.[0]?.message?.audio?.data);
` +
    script.slice(end, peak) +
    'hopp.test("["+v.label+"] 实扣 "+row.quota+" 预期 "+v.price,()=>hopp.expect(row.quota).toBe(v.price));'
  return "audio"
}

// 搜索按每千次报价，原生响应必须带有搜索结果，不能把普通对话当作工具调用。
function nativeFixture(o, endpoint, pool, picture) {
  const v = o.variables,
    m = v.CASE_MODEL
  if (o.scripts !== "inherit" || o.preRequestScript || o.testScript) return
  let pin, body, expected, route, assertion
  const b = JSON.parse(o.overrides.body.text || "{}")
  if (
    m === "gemini-3.8-flash" &&
    endpoint === "<<TS_BASE>>/v1/chat/completions" &&
    /^search\.(web_search|google_maps)｜service_tier=(standard|priority)$/.test(
      v.CASE_WORKER
    )
  ) {
    const maps = v.CASE_WORKER.startsWith("search.google_maps"),
      priority = b.service_tier === "priority"
    if (
      v.CASE_ASSERT !== "[" + v.CASE_WORKER.split("｜")[0] + " 14 USD query]" ||
      b.messages?.[0]?.content !== "price audit" ||
      !v.CASE_WORKER.endsWith("=" + b.service_tier)
    )
      return
    pin = 317
    route = "<<TS_BASE>>/v1beta/models/gemini-3.8-flash:generateContent"
    body = {
      contents: [
        {
          role: "user",
          parts: [
            {
              text: maps ? "TS_GOOGLE_UNIT_1:maps" : "TS_GOOGLE_UNIT_1:search",
            },
          ],
        },
      ],
      tools: [maps ? { googleMaps: {} } : { googleSearch: {} }],
      service_tier: b.service_tier,
    }
    expected = Math.round(
      (100 * (priority ? 2.7 : 1.5) + 20 * (priority ? 13.5 : 7.5)) / 2 +
        (14 * 500000) / 1000
    )
    assertion = maps
      ? 'assert("返回地图依据",res.candidates?.[0]?.groundingMetadata?.groundingChunks?.[0]?.maps?.placeId);'
      : 'assert("返回一次搜索",res.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length===1);'
    assertion +=
      'assert("输入和输出用量",res.usageMetadata?.promptTokenCount===100&&res.usageMetadata?.candidatesTokenCount===20);'
    v.CASE_ASSERT =
      "[" + v.CASE_WORKER.split("｜")[0] + " 14 USD / 1000 queries]"
    o.name = o.name.replace("OpenAI 兼容", "Gemini 原生")
  } else if (
    endpoint === "<<TS_BASE>>/v1/embeddings" &&
    b.input === "price audit"
  ) {
    pin = 307
    route = endpoint
    if (
      m === "qwen3-vl-embedding" &&
      v.CASE_ASSERT === "[token.input 1.8 CNY token]" &&
      picture
    ) {
      body = {
        ...b,
        input: [{ type: "image_url", image_url: { url: picture } }],
      }
      expected = Math.round((100 * 1.8) / 7 / 2)
      assertion =
        'assert("图片向量用量",res.usage?.prompt_tokens_details?.image_tokens===100);'
    } else if (
      m === "qwen3.7-text-embedding" &&
      v.CASE_ASSERT === "[text.input 0.25 CNY token]" &&
      v.CASE_WORKER.endsWith("service_tier=batch")
    ) {
      body = { ...b, service_tier: "batch" }
      expected = Math.round((100 * 0.25) / 7 / 2)
      assertion = 'assert("向量输入用量",res.usage?.prompt_tokens===100);'
    } else return
    assertion += 'assert("返回向量",res.data?.[0]?.embedding?.length>0);'
  } else return
  const sample = pool.find(
    (x) =>
      x.variables.CASE_MODEL === "gemini-3.8-flash" &&
      x.variables.CASE_BILLING_MODE === "unit-v1"
  )
  const script = sample?.testScript || "",
    start = script.indexOf("const meter="),
    end = script.indexOf("let rows=[];"),
    peak = script.indexOf("const peak=")
  check(
    start > 0 &&
      end > start &&
      peak > end &&
      script.includes("row.channel===v.pin"),
    "计量模板变化"
  )
  o.overrides.endpoint = route
  o.overrides.headers = structuredClone(sample.overrides.headers)
  for (let h of o.overrides.headers)
    if (h.key === "Authorization")
      h.value = h.value.replace(">>-397", ">>-" + pin)
  check(
    o.overrides.headers.some(
      (h) => h.key === "Authorization" && h.value.endsWith(">>-" + pin)
    ),
    "计量渠道变化"
  )
  o.overrides.body.text = str(body)
  o.scripts = "custom"
  v.CASE_UNIT_SPEC = str({
    name: m,
    pin,
    price: expected,
    label: v.CASE_WORKER,
  })
  v.CASE_ORIGINAL_QUOTA = v.CASE_EXPECT_QUOTA
  v.CASE_EXPECT_QUOTA = String(expected)
  v.CASE_USAGE_VERSION = "native-v1"
  o.preRequestScript = sample.preRequestScript.replace(
    "sample.pin!==397",
    "sample.pin!==" + pin
  )
  o.testScript =
    script.slice(0, start) +
    "const res=hopp.response.body.asJSON();" +
    assertion +
    script.slice(end, peak) +
    'hopp.test("["+v.label+"] 实扣 "+row.quota+" 预期 "+v.price,()=>hopp.expect(row.quota).toBe(v.price));'
  return pin === 317 ? "search" : "vector"
}
function addNativeRules(list) {
  const defs = []
  for (let maps of [true, false]) {
    const key = maps ? "maps" : "search",
      tool = maps ? "googleMaps" : "googleSearch"
    const rule = structuredClone(
      list.find(
        (r) =>
          r.name.endsWith("Gemini 文本 generateContent") &&
          r.path === "/v1beta/models/*:generateContent"
      )
    )
    check(
      rule?.steps.length === 1 && rule.steps[0].action === "http",
      "原生文本模板变化"
    )
    Object.assign(rule, {
      id: "lab-google-unit-" + key,
      name: "Gemini 原生 · 单次" + (maps ? "地图" : "搜索") + "计量",
      priority: 550,
      pathMode: "exact",
      path: "/v1beta/models/gemini-3.8-flash:generateContent",
      conditions: [
        {
          key: "contents.0.parts.0.text",
          source: "body",
          operator: "equals",
          value: "TS_GOOGLE_UNIT_1:" + key,
        },
        {
          key: "tools.0." + tool,
          source: "body",
          operator: "exists",
          value: "",
        },
      ],
    })
    const b = JSON.parse(rule.steps[0].body)
    b.modelVersion = "gemini-3.8-flash"
    b.candidates[0].groundingMetadata = maps
      ? {
          groundingChunks: [
            { maps: { placeId: "places/qa_fixture", title: "Mock 测试地点" } },
          ],
        }
      : { webSearchQueries: ["apirequest mock"] }
    rule.steps[0].body = str(b)
    defs.push(rule)
  }
  const embed = structuredClone(
    list.find(
      (r) =>
        r.path === "/v1/embeddings" && r.name.endsWith("v1/embeddings / 正常")
    )
  )
  check(
    embed?.steps.length === 1 && embed.steps[0].action === "http",
    "向量模板变化"
  )
  // 只有实际传入图片的请求才返回图片用量。
  Object.assign(embed, {
    id: "lab-vl-embedding-image",
    name: "千问多模态向量 · 图片输入计量",
    priority: 550,
    conditions: [
      {
        key: "model",
        source: "body",
        operator: "equals",
        value: "qwen3-vl-embedding",
      },
      {
        key: "input.0.type",
        source: "body",
        operator: "equals",
        value: "image_url",
      },
    ],
  })
  const b = JSON.parse(embed.steps[0].body)
  b.usage.prompt_tokens_details = { image_tokens: 100 }
  embed.steps[0].body = str(b)
  defs.push(embed)
  for (const r of defs) {
    const old = list.find((x) => x.id === r.id)
    if (old)
      check(
        require("node:util").isDeepStrictEqual(old, r),
        "同名原生规则已修改"
      )
    else list.push(r)
  }
  return defs.length
}

async function installMeterRules(query, engine, write) {
  const owner = "workbench-local-owner"
  const rows = await query(
    'select id,"ruleSet","configVersion" from "MockServer" where "creatorUid"=$1 and "deletedAt" is null and "isActive" and name=$2',
    owner,
    "天枢 · 上游接口"
  )
  check(rows.length === 1, "上游服务不唯一")
  const s = rows[0],
    list = s.ruleSet.rules
  const tpl = list.find(
    (r) =>
      r.name.endsWith("音频 / GPT Audio 对话") &&
      r.path === "/v1/chat/completions"
  )
  check(
    tpl?.enabled &&
      tpl.method === "POST" &&
      tpl.steps.length === 1 &&
      tpl.conditions.length === 1 &&
      tpl.conditions[0].key === "model",
    "音频模板变化"
  )
  const match = audioModels.map((m) => "^" + m + "$").join("|")
  check(
    ["^gpt-audio$|^gpt-audio-mini$", match].includes(tpl.conditions[0].value),
    "音频路由变化"
  )
  tpl.conditions[0].value = match
  for (const part of audioParts) {
    const rule = structuredClone(tpl)
    rule.id = "lab-audio-unit-" + part.replace(".", "-")
    rule.name = "对话补全 · 音频计量 · " + part
    rule.priority = 550
    rule.conditions.push({
      source: "body",
      key: "messages.0.content",
      operator: "equals",
      value: "TS_AUDIO_UNIT_1:" + part,
    })
    const body = JSON.parse(rule.steps[0].body)
    const p = 100,
      c = part.endsWith("output") ? 20 : 0
    body.usage = {
      prompt_tokens: p,
      completion_tokens: c,
      total_tokens: p + c,
      prompt_tokens_details: {
        cached_tokens: 0,
        audio_tokens: part === "audio.input" ? p : 0,
      },
      completion_tokens_details: {
        audio_tokens: part === "audio.output" ? c : 0,
      },
    }
    if (part !== "audio.output")
      body.choices[0].message = {
        role: "assistant",
        content: c ? "price audit" : "",
      }
    rule.steps[0].body = str(body)
    const old = list.find((x) => x.id === rule.id)
    // 零输入会触发网关估算，仅迁移原始的零输入测试样本。
    if (old && part === "text.output") {
      const oldBody = JSON.parse(old.steps[0].body)
      if (
        oldBody.usage.prompt_tokens === 0 &&
        oldBody.usage.total_tokens === 20
      ) {
        oldBody.usage.prompt_tokens = 100
        oldBody.usage.total_tokens = 120
        old.steps[0].body = str(oldBody)
      }
    }
    if (old)
      check(
        require("node:util").isDeepStrictEqual(old, rule),
        "同名计量规则已修改"
      )
    else list.push(rule)
  }
  const nativeCount = addNativeRules(list)
  engine.compileMock(engine.parseMockRules(list))
  if (write) {
    const done = await query(
      'update "MockServer" set "ruleSet"=$1,"configVersion"=$2,"updatedOn"=now() where id=$3 and "creatorUid"=$4 and "configVersion"=$5 returning id',
      s.ruleSet,
      require("node:crypto").randomUUID(),
      s.id,
      owner,
      s.configVersion
    )
    check(done.length === 1, "音频规则写入冲突")
  }
  return audioParts.length + nativeCount
}

function prepareUsage(entries, prices, picture, verifiedPins = new Map()) {
  const pool = entries.flatMap((x) => x.cases)
  const times = new Map()
  const pins = new Map(),
    templates = new Map()
  for (const o of pool) {
    if (!o.variables.CASE_CACHE_CHECK) continue
    const { pin, name } = JSON.parse(o.variables.CASE_CACHE_CHECK)
    check(
      [397, 398].includes(pin) &&
        o.overrides.headers.some(
          (h) =>
            h.key === "Authorization" && h.value.includes("<<TS_KEY>>-" + pin)
        ),
      "专用渠道变化"
    )
    times.set(name, JSON.parse(o.variables.CASE_CACHE_CHECK).time)
    if (!pins.has(pin)) pins.set(pin, new Set())
    pins.get(pin).add(name)
    templates.set(pin, o)
  }
  // 没有旧缓存样本的日期版本只采用调用方从专用 Mock 渠道回读的型号，不能自行降级到别名。
  for (const [id, models] of verifiedPins) {
    check(templates.has(id), "找不到对应计量协议")
    for (const name of models) if (prices[name]) pins.get(id).add(name)
  }
  const changes = []
  for (const r of entries)
    for (const orig of r.cases) {
      if (
        orig.variables.CASE_BILLING_MODE !== "legacy" ||
        orig.variables.CASE_USAGE_VERSION
      )
        continue
      const o = structuredClone(orig),
        endpoint = o.overrides.endpoint || r.request.endpoint
      if ((o.overrides.method || r.request.method) !== "POST") continue
      let type
      if (endpoint === "<<TS_BASE>>/v1/chat/completions")
        type = transformText(o, pool, templates, pins, prices, times)
      if (endpoint === "<<TS_BASE>>/v1/videos")
        type = transformVideo(o, prices, picture)
      if (!type) type = nativeFixture(o, endpoint, pool, picture)
      if (!type) type = audioFixture(o, endpoint, pool)
      if (!type) type = repriceFixture(o, endpoint)
      if (type) changes.push({ r, o, orig, type })
    }
  return changes
}
module.exports = { prepareUsage, installMeterRules }

// 在工作台后端、可重复读事务内调用。只更新失败后确实复测过的原用例，保留其它用例和计划选择。
async function saveUsage(changes, reports, query, codec, schema) {
  const verified = []
  const tested = new Map()
  for (const report of reports) {
    check(
      report.automation?.status === "passed" ||
        report.automation?.status === "failed",
      "复测未完成"
    )
    for (const step of report.steps) {
      if (step.passed) tested.set(step.sourceRequest.caseID, step)
    }
  }
  for (const item of changes) {
    const step = tested.get(item.o.id)
    if (!step) continue
    const { variables: v, overrides } = item.o
    const submitted = JSON.parse(step.requestSnapshot.body.text)
    const target = JSON.parse(overrides.body.text)
    check(
      step.sourceRequest.id === item.r.id &&
        step.sourceRequest.caseName === item.o.name &&
        step.statusCode === 200 &&
        (item.type === "search"
          ? step.requestSnapshot.endpoint?.endsWith(
              "/models/" + v.CASE_MODEL + ":generateContent"
            )
          : submitted.model === v.CASE_MODEL),
      "复测标识变化"
    )
    const amounts = [Number(v.CASE_EXPECT_QUOTA)]
    if (item.type === "search" || item.type === "vector") {
      if (item.type === "vector") target.model = submitted.model
      if (Array.isArray(target.input)) {
        check(
          target.input.length === 1 &&
            submitted.input?.[0]?.image_url?.url?.includes("/mock/"),
          "图片地址变化"
        )
        target.input[0].image_url.url = submitted.input[0].image_url.url
      }
      check(
        require("node:util").isDeepStrictEqual(target, submitted),
        "原生请求变化"
      )
    } else if (item.type === "fixture") {
      check(
        target.input === submitted.input &&
          target.duration === submitted.duration &&
          target.resolution === submitted.resolution &&
          target.service_tier === submitted.service_tier &&
          str(target.content?.map((c) => c.type)) ===
            str(submitted.content?.map((c) => c.type)) &&
          str(target.messages) === str(submitted.messages),
        "固定用量请求已变化"
      )
    } else if (item.type === "image" || item.type === "audio") {
      target.model = submitted.model
      check(
        require("node:util").isDeepStrictEqual(target, submitted),
        "分项请求已变化"
      )
    } else if (item.type === "text") {
      amounts.push(JSON.parse(v.CASE_UNIT_SPEC).off)
      target.model = submitted.model
      check(
        require("node:util").isDeepStrictEqual(target, submitted),
        "文本请求已变化"
      )
    } else {
      check(
        target.seconds === submitted.seconds &&
          target.size === submitted.size &&
          str(target.metadata) === str(submitted.metadata),
        "视频请求已变化"
      )
    }
    check(
      step.assertions.some(
        (a) =>
          !a.failed &&
          a.descriptor.startsWith("[" + v.CASE_WORKER + "] 实扣 ") &&
          amounts.includes(Number(a.descriptor.split(" 预期 ")[1]))
      ),
      "缺少同一预期的账单断言"
    )
    verified.push(item)
  }
  return storeCaseEdits(verified, query, codec, schema)
}
// 仅替换与原版本完全一致的用例，避免覆盖工作台并发编辑。写入不修改已有报告状态。
async function storeCaseEdits(items, query, codec, schema) {
  const owner = "workbench-local-owner",
    grouped = new Map()
  for (const item of items) {
    if (!grouped.has(item.r.id)) grouped.set(item.r.id, [])
    grouped.get(item.r.id).push(item)
  }
  let updated = 0
  for (const [id, batch] of grouped) {
    const [record] = await query(
      'select value,revision from "WorkbenchRequestCases" where "requestID"=$1 and "ownerUid"=$2 for update',
      id,
      owner
    )
    const cases = JSON.parse(codec.decrypt(record.value))
    for (const { orig, o } of batch) {
      const index = cases.findIndex((x) => x.id === orig.id)
      check(index >= 0 && str(orig) === str(cases[index]), "复测后用例已修改")
      schema.parse(o)
      cases[index] = o
      updated++
    }
    const result = await query(
      'update "WorkbenchRequestCases" set value=$1,summary=$2,revision=revision+1,"updatedOn"=now() where "requestID"=$3 and "ownerUid"=$4 and revision=$5 returning revision',
      codec.encrypt(str(cases)),
      str(cases.map(({ id, name, timeoutMs }) => ({ id, name, timeoutMs }))),
      id,
      owner,
      record.revision
    )
    check(result.length === 1, "写入冲突")
  }
  return updated
}
module.exports.saveUsage = saveUsage
module.exports.storeCaseEdits = storeCaseEdits

// 旧图像断言按单个分项核价，默认图片响应却总是返回同一组用量。
// 受控样本同时限定模型和专用提示词，不允许请求方传入任意响应或用量。
function imageMeterCases(entries) {
  const rules = new Map(),
    changes = []
  for (const r of entries)
    for (const orig of r.cases) {
      const v = orig.variables
      if (
        !["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"].includes(
          v.CASE_MODEL
        ) ||
        v.CASE_USAGE_VERSION ||
        v.CASE_BILLING_MODE !== "legacy" ||
        orig.scripts !== "inherit"
      )
        continue
      const [item, tier] = v.CASE_WORKER.split("｜")
      const o = structuredClone(orig),
        b = JSON.parse(o.overrides.body.text)
      check(
        (o.overrides.endpoint || r.request.endpoint) ===
          "<<TS_BASE>>/v1/images/generations" &&
          ["standard", "batch"].includes(tier) &&
          b.service_tier === tier &&
          b.prompt === "price audit",
        "图片计量入口变化"
      )
      check(
        ["text", "text-cache", "image", "image-cache", "output"].includes(item),
        "未知图像用量"
      )
      const image = item.startsWith("image"),
        cached = item.endsWith("cache")
      const input = item === "output" ? 0 : 100,
        output = item === "output" ? 20 : 0
      const usage = {
        input_tokens: input,
        output_tokens: output,
        total_tokens: input + output,
        input_tokens_details: {
          text_tokens: image ? 0 : input,
          image_tokens: image ? input : 0,
          cached_tokens: cached ? input : 0,
          cached_tokens_details: {
            image_tokens: cached && image ? input : 0,
            text_tokens: cached && !image ? input : 0,
          },
        },
        output_tokens_details: { image_tokens: output, text_tokens: 0 },
      }
      b.prompt = "TS_IMAGE_UNIT_1:" + item
      o.overrides.body.text = str(b)
      o.variables.CASE_USAGE_VERSION = "image-v1"
      rules.set(
        "lab-image-unit-" + v.CASE_MODEL.replaceAll(".", "-") + "-" + item,
        {
          model: v.CASE_MODEL,
          prompt: b.prompt,
          usage,
        }
      )
      changes.push({ r, orig, o, type: "image" })
    }
  return { rules, changes }
}
async function installImageRules(entries, query, engine, write) {
  const owner = "workbench-local-owner",
    { rules } = imageMeterCases(entries)
  const rows = await query(
    'select id,"ruleSet","configVersion" from "MockServer" where "creatorUid"=$1 and "deletedAt" is null and "isActive" and name=$2',
    owner,
    "天枢 · 上游接口"
  )
  check(rows.length === 1 && rules.size === 10, "图片规则数量")
  const s = rows[0],
    list = s.ruleSet.rules
  const template = list.find(
    (x) => x.path === "/v1/images/generations" && x.name.includes("可调用量")
  )
  check(
    template?.method === "POST" &&
      template.steps.length === 1 &&
      template.steps[0].body.includes("{{headers.x-price-usage}}"),
    "图片模板变化"
  )
  for (const [id, { model, prompt, usage }] of rules) {
    const item = structuredClone(template)
    Object.assign(item, {
      id,
      name: "图片生成 · " + model + " · " + prompt.split(":")[1],
      priority: 550,
      conditions: [
        { source: "body", key: "model", operator: "equals", value: model },
        { source: "body", key: "prompt", operator: "equals", value: prompt },
      ],
    })
    item.steps[0].template = false
    item.steps[0].body = template.steps[0].body.replace(
      "{{headers.x-price-usage}}",
      str(usage)
    )
    check(JSON.parse(item.steps[0].body).data[0].b64_json, "缺少合成图片")
    const old = list.find((x) => x.id === id)
    if (old?.priority === 480) old.priority = 550
    if (old)
      check(
        require("node:util").isDeepStrictEqual(old, item),
        "同名图片规则已修改"
      )
    else list.push(item)
  }
  engine.compileMock(engine.parseMockRules(list))
  if (write) {
    const updated = await query(
      'update "MockServer" set "ruleSet"=$1,"configVersion"=$2,"updatedOn"=now() where id=$3 and "creatorUid"=$4 and "configVersion"=$5 returning id',
      s.ruleSet,
      require("node:crypto").randomUUID(),
      s.id,
      owner,
      s.configVersion
    )
    check(updated.length === 1, "图片规则写入冲突")
  }
  return rules.size
}
module.exports.imageMeterCases = imageMeterCases
module.exports.installImageRules = installImageRules

// 核对已有请求的单位与汇率。按图片收费时，编辑产生的一张输出也需要计费。
function publishedUsage(entries, prices, picture) {
  const changes = []
  const operations = {
    text2video: "text_to_video",
    img2video: "image_to_video",
    reference2video: "reference_to_video",
    "start-end2video": "start_end_to_video",
  }
  for (const r of entries)
    for (const orig of r.cases) {
      const v = orig.variables
      if (
        v.CASE_BILLING_MODE !== "legacy" ||
        v.CASE_USAGE_VERSION ||
        orig.scripts !== "inherit"
      )
        continue
      const model = v.CASE_MODEL,
        expr = prices[model]
      if (!expr) continue
      const o = structuredClone(orig),
        url = o.overrides.endpoint || r.request.endpoint
      let body
      try {
        body = JSON.parse(o.overrides.body.text)
      } catch {
        continue
      }
      let cost
      if (
        ["vidu2.0", "viduq1", "viduq1-classic"].includes(model) &&
        url.startsWith("<<TS_BASE>>/ent/v2/")
      ) {
        const operation = operations[url.split("/").at(-1)]
        if (
          !operation ||
          !Number.isInteger(body.duration) ||
          typeof body.off_peak !== "boolean"
        )
          continue
        const condition = `u("duration") == ${body.duration} and u("off_peak") == ${body.off_peak} and u("operation") == "${operation}" and u("resolution") == "${body.resolution}"`
        const rows = expr
          .split("; ")
          .filter((l) => l.startsWith("let pc_g") && l.includes(condition))
        if (rows.length !== 1) continue
        const key = rows[0].split(" ")[1]
        const tariff = expr.split("== 1 ? ").at(-1)
        cost = Number(
          tariff.match(new RegExp("\\(" + key + " \\? ([0-9.]+) :"))?.[1]
        )
      } else if (url === "<<TS_BASE>>/v1/images/generations" && body.n === 1) {
        const rate = /^\[image\.(input|output) ([\d.]+) CNY image\]$/.exec(
          v.CASE_ASSERT
        )
        if (!rate) continue
        cost = Number(rate[2]) / 7
        if (
          ![...expr.matchAll(/\b0\.\d+/g)].some(
            (m) => Math.abs(Number(m[0]) - cost) < 1e-10
          )
        )
          continue
        if (model === "z-image-turbo") {
          if (!["0.1", "0.2"].includes(rate[2])) continue
          body.prompt_extend = rate[2] === "0.2"
          o.name += body.prompt_extend ? " · 提示词改写" : " · 原提示词"
        } else if (["qwen-image-3.0", "qwen-image-3.0-pro"].includes(model)) {
          const resolution =
            body.size === "1024*1024"
              ? "1k"
              : body.size === "2048*2048"
                ? "2k"
                : null
          if (
            !resolution ||
            !v.CASE_WORKER.endsWith("resolution=" + resolution)
          )
            continue
          if (rate[1] === "input") {
            if (!picture || Number(rate[2]) !== 0.02) continue
            const sibling = r.cases.find(
              (x) =>
                x.variables.CASE_MODEL === model &&
                x.variables.CASE_WORKER ===
                  v.CASE_WORKER.replace("image.input", "image.output")
            )
            const quoted = sibling?.variables.CASE_ASSERT.match(
              /^\[image\.output ([\d.]+) CNY image\]$/
            )
            if (!quoted) continue
            body.images = [picture]
            cost += Number(quoted[1]) / 7
            o.name += " · 一张输入及一张输出"
          }
        } else if (
          ![
            "wan2.6-image",
            "wan2.7-image",
            "wan2.7-image-pro",
            "wan2.6-t2i",
          ].includes(model)
        )
          continue
        o.overrides.body.text = str(body)
      } else continue
      if (!(cost > 0 && Number.isFinite(cost))) continue
      o.variables = {
        ...v,
        CASE_ORIGINAL_QUOTA: v.CASE_EXPECT_QUOTA,
        CASE_EXPECT_QUOTA: String(Math.round(cost * 500000)),
        CASE_USAGE_VERSION: "published-v1",
      }
      changes.push({ r, orig, o, type: "published" })
    }
  return changes
}
module.exports.publishedUsage = publishedUsage
