// 在测试服务器 APIRequest backend 目录通过 node - 调用，默认只预检，--apply 原子更新。
// 不写天枢数据库。对共享环境只读或验证非法参数，实际状态修改另需隔离环境和专用目标。
const use = require("node:module").createRequire(process.cwd() + "/lab.cjs")
const { randomUUID } = require("node:crypto")
const { Client } = use("pg")
const { encrypt, decrypt } = use("./dist/src/utils")
const {
  CaseSchema,
  HoppRESTRequest,
  AutomationConfigSchema,
  tableCommand,
  buildCaseRequest,
} = use("./dist/node_modules/@apirequest/data")
const { parseMockRules, compileMock, normalizeIncoming, prepareMock } = use(
  "./dist/src/mock-server/mock-engine"
)
const { resolveMockAction, mockScriptPool } = use(
  "./dist/src/mock-server/mock-actions"
)
const client = new Client({ connectionString: process.env.DATABASE_URL })
const apply = process.argv.includes("--apply")
const owner = "workbench-local-owner",
  env = "reorg-env-mock-9aee6621322d40808a1b",
  planID = "94b8f722-c088-4cb7-8070-da1333699eb6"
const query = async (sql, ...params) => (await client.query(sql, params)).rows
const check = (ok, reason) => {
  if (!ok) throw Error("校验失败 " + reason)
}
const str = JSON.stringify,
  copy = structuredClone,
  bodyOf = (f) => f.toString().slice(f.toString().indexOf("{") + 1, -1)
const additions = [],
  changed = new Map(),
  tables = [],
  now = Date.now()
const taskFolder = "系统任务与探测",
  base = "<<TS_BASE>>"
const guard =
  'if(hopp.env.active.get("TS_ENV")!=="mock"||!hopp.env.get("TS_BASE")||!hopp.env.active.get("TS_ADMIN_PAT"))throw Error("仅限测试服务器 Mock 环境");\nhopp.request.setHeader("Authorization","Bearer "+hopp.env.active.get("TS_ADMIN_PAT"));\n'
const response =
  "const http=hopp.response.statusCode,j=hopp.response.body.asJSON(),d=j.data;\n"
const assert = (label, expression) =>
  "hopp.test(" +
  str(label) +
  ",()=>hopp.expect(Boolean(" +
  expression +
  ")).toBe(true));\n"
const ok = "http===200&&j.success===true"
const reject = "http===200&&j.success===false&&!!j.message"
const bad = "http===400&&j.success===false"
const params = (values) =>
  Object.entries(values).map(([key, value]) => ({
    key,
    value: String(value),
    remove: false,
  }))
const isolated =
  'hopp.env.active.get("TS_ALERT_ISOLATED")==="true"&&hopp.env.active.get("TS_ALERT_BASE")===hopp.env.get("TS_BASE")'
const testPrefix = "apr-alert-"
function table(code, name, folder, spec, rows = [], ttlHours = 0) {
  const state = {
    id: randomUUID(),
    meta: {},
    keys: [],
    rows: [],
    dirty: new Set(),
    files: [],
    changes: [],
  }
  const fields = Object.entries(spec).map(([name, type]) => ({ name, type }))
  tableCommand(
    state,
    { op: "create", meta: { code, name, folder, fields, ttlHours } },
    now,
    randomUUID
  )
  for (const data of rows)
    tableCommand(state, { op: "insert", data }, now, randomUUID)
  tables.push(state)
  return state
}
function controls() {
  // 明确区分虚拟 Key 序号与真实上游凭据。使用唯一批次隔离不同测试的计数。
  const rows = [
    ["key", "单 Key 停用", 401, 1, "invalid_api_key"],
    ["model", "单模型冷却", 404, 2, "model_not_found"],
    ["channel", "整渠道停用", 503, 2, "upstream_error"],
    ["route", "同模型无可用渠道", 503, 1, "service_unavailable"],
    ["async", "异步探测续查", 503, 2, "task_pending"],
    ["parallel", "并发探测", 503, 0, "upstream_error"],
    ["escalate", "告警升级与恢复", 429, 3, "rate_limit_exceeded"],
    ["terminal", "任务终态失败", 500, 1, "task_failed"],
  ].map(([scenario, name, status, failures, reason]) => ({
    scenario,
    name,
    status,
    failures,
    reason,
    delayMs: scenario === "parallel" ? 350 : 0,
    model: "qwen-turbo",
    channel: "406",
    slot: "1",
    traffic: false,
  }))
  table(
    "lab_alert_scenarios",
    "告警模拟条件",
    "渠道监控",
    {
      scenario: "text",
      name: "text",
      status: "integer",
      failures: "integer",
      reason: "text",
      delayMs: "integer",
      model: "text",
      channel: "text",
      slot: "text",
      traffic: "boolean",
    },
    rows
  )
  table(
    "lab_alert_observations",
    "告警模拟记录",
    "渠道监控",
    {
      batch: "text",
      scenario: "text",
      model: "text",
      channel: "text",
      slot: "text",
      attempt: "integer",
      status: "integer",
      phase: "text",
    },
    [],
    168
  )
}
// 运行在 Mock 沙箱。只处理带专用测试标记的对话，不影响探活、普通请求或价格样本。
function fault() {
  const [, scenario, batch, slot] = request.body.messages[0].content.split(":")
  const c = db.table("lab_alert_scenarios").findOne({ scenario })
  const channel = String(request.headers["x-mock-channel-id"] || ""),
    model = request.body.model
  if (
    !c ||
    !Number.isInteger(c.failures) ||
    c.failures < 0 ||
    c.failures > 50 ||
    c.status < 400 ||
    c.status > 599 ||
    !Number.isInteger(c.delayMs) ||
    c.delayMs < 0 ||
    c.delayMs > 10000
  )
    return { statusCode: 400, body: { error: { code: "invalid_scenario" } } }
  const records = db.table("lab_alert_observations")
  // 并发场景用调用方传入的序号决定结果，同时写同一张计数表会产生版本冲突。并发明细从 Mock 请求日志查看。
  const parallel = scenario === "parallel"
  const key = { scenario, batch, channel, model, slot },
    attempt = parallel ? Number(slot) : records.count(key) + 1
  const target =
    scenario === "route"
      ? model === c.model
      : scenario === "model"
        ? channel === c.channel && model === c.model
        : scenario === "key"
          ? channel === c.channel && slot === c.slot
          : channel === c.channel
  const fail = target && attempt <= c.failures
  const phase = !target
    ? "other"
    : fail
      ? attempt === 1
        ? "opened"
        : attempt === 2
          ? "escalated"
          : "repeated"
      : attempt === c.failures + 1 && c.failures
        ? "recovered"
        : "normal"
  const status = fail ? c.status : 200
  if (!parallel) records.insert({ ...key, attempt, status, phase })
  const headers = {
    "content-type": "application/json",
    "x-mock-phase": phase,
    "x-mock-attempt": String(attempt),
  }
  if (fail)
    return {
      headers,
      delayMs: c.delayMs,
      statusCode: status,
      body: {
        error: {
          message: "TS_LAB_" + c.reason,
          code: c.reason,
          type: c.reason,
        },
      },
    }
  return {
    headers,
    delayMs: c.delayMs,
    body: {
      id: "chatcmpl-lab-" + batch,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "OK" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    },
  }
}
function mockRules(rules) {
  const template = rules.find((r) => r.id === "ts-mon-v1-normal-chat")
  check(
    template && rules.every((r) => r.id !== "ts-lab-alert-input"),
    "规则标识"
  )
  const rule = copy(template)
  Object.assign(rule, {
    id: "ts-lab-alert-input",
    name: "告警与恢复 · 按批次模拟渠道、模型和 Key 故障",
    priority: 9890,
    conditions: [
      {
        source: "body",
        key: "messages.0.content",
        operator: "regex",
        value:
          "^TS_ALERT:(key|model|channel|route|parallel|escalate):[a-zA-Z0-9_-]{1,60}:[0-9]{1,4}$",
      },
      { source: "body", key: "stream", operator: "equals", value: "false" },
      {
        source: "body",
        key: "model",
        operator: "regex",
        value: "^[a-zA-Z0-9_.-]{1,96}$",
      },
    ],
  })
  Object.assign(rule.steps[0], {
    action: "script",
    delayMs: 0,
    body: "",
    template: false,
    script: { code: bodyOf(fault), timeoutMs: 2000 },
  })
  rules.push(rule)
  // 以实际视频协议提交并续查。失败仅作用于本次随机任务，后续新任务可正常完成。
  const video = rules.find(
    (r) => r.id === "canonical-02a39998750e92d6d1fd52841f7e2a"
  ).steps[0].script
  check(
    video.code.includes("vidulab_") && video.code.includes("waitPolls: 1"),
    "视频接入点"
  )
  video.code =
    'const labTag=String(request.body?.prompt||"").match(/^TS_ALERT:(async|terminal):[a-zA-Z0-9_-]{1,60}$/);\n' +
    'const labCfg=labTag?db.table("lab_alert_scenarios").findOne({scenario:labTag[1]}):null;\n' +
    video.code
      .replace(
        "waitPolls: 1",
        "waitPolls: labCfg?Math.min(10,Math.max(1,labCfg.failures)):1"
      )
      .replace(
        /control: request.headers\["x-lab-outcome"\] \|\| "auto"/,
        'control:labTag?.[1]==="terminal"?"fail_after_wait":request.headers["x-lab-outcome"]||"auto"'
      )
  check(video.code.includes("fail_after_wait"), "终态接入")
  const poll = rules.find((r) => r.id === "lab-viduq1-classic-read").steps[0]
    .script
  poll.code = poll.code.replace(
    /const status = /,
    'const status = row.control==="fail_after_wait"&&row.polls>=row.waitPolls?"failed":'
  )
  check(poll.code.includes("fail_after_wait"), "续查接入")
}
// 日常模拟不更改共享渠道的可用性。隔离验证可按场景开启，单批只选一组，保持提交有界。
async function trafficTrigger() {
  if (
    hopp.env.active.get("TS_ALERT_ISOLATED") !== "true" ||
    hopp.env.active.get("TS_ALERT_BASE") !== hopp.env.get("TS_BASE")
  )
    return
  const rows = db
    .table("lab_alert_scenarios")
    .find({ where: { traffic: true }, limit: 8 })
    .items.filter((r) => !["async", "terminal"].includes(r.scenario))
  if (!rows.length) return
  const c = rows[Math.floor(Math.random() * rows.length)]
  if (
    !["406", "407", "408"].includes(c.channel) ||
    !["qwen-turbo", "glm-4-air"].includes(c.model)
  )
    throw Error("只能使用隔离的模拟渠道")
  const key = hopp.env.active.get("TS_KEY")
  if (!key || hopp.env.active.get("TS_ENV") !== "mock")
    throw Error("缺少模拟环境")
  const send = async (slot) => {
    const token =
      "TS_ALERT:" +
      c.scenario +
      ":" +
      hopp.request.variables.get("batch") +
      ":" +
      slot
    const answer = await hopp.fetch(
      hopp.env.get("TS_BASE") + "/v1/chat/completions",
      {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + key + "-" + c.channel,
        },
        body: JSON.stringify({
          model: c.model,
          stream: false,
          messages: [{ role: "user", content: token }],
        }),
      }
    )
    await answer.text()
  }
  if (c.scenario === "parallel") await Promise.all([1, 2, 3].map(send))
  else for (let n = 0; n < Math.min(6, c.failures + 1); n++) await send(c.slot)
}
function videoTrigger() {
  if (
    hopp.env.active.get("TS_ALERT_ISOLATED") !== "true" ||
    hopp.env.active.get("TS_ALERT_BASE") !== hopp.env.get("TS_BASE")
  )
    return
  const rows = db
    .table("lab_alert_scenarios")
    .find({ where: { traffic: true }, limit: 8 })
    .items.filter((r) => ["async", "terminal"].includes(r.scenario))
  if (!rows.length) return
  const scenario = rows[Math.floor(Math.random() * rows.length)].scenario
  const source = db.table("lab_video_inputs").findOne({})
  if (source?.model !== "viduq1-classic") throw Error("缺少模拟视频配置")
  hopp.request.variables.set("labScenario", scenario)
  hopp.request.setBody({
    contentType: "application/json",
    body: JSON.stringify({
      model: source.model,
      size: source.size,
      seconds: 5,
      input_reference: source.input_reference,
      prompt:
        "TS_ALERT:" + scenario + ":" + hopp.request.variables.get("batch"),
    }),
  })
}

function safeCase(id, name, settings = {}) {
  const {
    pre = "",
    expr = ok,
    post = "",
    query: filter = {},
    method = "",
    endpoint = "",
    data,
    custom = true,
  } = settings
  return {
    id: testPrefix + id,
    name,
    environmentID: env,
    timeoutMs: 120000,
    variables: {},
    overrides: {
      method,
      endpoint,
      headers: [],
      params: params(filter),
      body:
        data === undefined
          ? { mode: "inherit", text: "", fields: [] }
          : { mode: "json", text: str(data), fields: [] },
    },
    scripts: custom ? "custom" : "inherit",
    preRequestScript: custom ? guard + pre : "",
    testScript: custom ? response + assert(name, expr) + post : "",
    assertions: [
      {
        id: testPrefix + id + "-http",
        target: "status",
        path: "",
        operator: expr.includes("labWrite") ? "lt" : "eq",
        expected: expr.includes("labWrite")
          ? "500"
          : expr.startsWith("http===400")
            ? "400"
            : expr.startsWith("http===404")
              ? "404"
              : "200",
      },
    ],
  }
}
function apiRequest(folder, title, method, url, cases, headers) {
  const id = randomUUID()
  const first = cases[0]
  const body =
    method === "GET"
      ? { contentType: null, body: null }
      : { contentType: "application/json", body: first.overrides.body.text }
  const request = {
    _ref_id: "req_" + Date.now().toString(36) + "_" + randomUUID(),
    name: title,
    method,
    endpoint: base + url,
    params: first.overrides.params.map((x) => ({
      key: x.key,
      value: x.value,
      active: true,
      description: "",
    })),
    headers: copy(headers),
    requestVariables: [],
    body,
    responses: {},
    preRequestScript: first.preRequestScript,
    testScript: first.testScript,
    description:
      "仅使用测试服务器 Mock 环境。共享环境验证读取和非法参数。隔离验证需显式设置独立的网关地址与测试目标。",
  }
  if (method !== "GET")
    request.headers.push({
      key: "Content-Type",
      value: "application/json",
      active: true,
      description: "",
    })
  for (const entry of cases)
    for (const p of request.params)
      if (!entry.overrides.params.some((x) => x.key === p.key))
        entry.overrides.params.push({ key: p.key, value: "", remove: true })
  additions.push({ id, collectionID: folder.id, title, request, cases })
}
function paired(id, name, fallback, expr, pre, pass, post = "") {
  // 无隔离标记时只发送不可产生业务变更的非法输入，不自动选择任何已有告警。
  return safeCase(id, name, {
    data: fallback,
    pre:
      "const isolated=" +
      isolated +
      ";\nif(isolated){\n" +
      pre +
      '\nhopp.request.variables.set("labWrite","yes");\n}',
    expr:
      'hopp.request.variables.get("labWrite")==="yes"?(' +
      pass +
      "):(" +
      expr +
      ")",
    post,
  })
}
const setBody =
  'hopp.request.setBody({contentType:"application/json",body:JSON.stringify(payload)});'
const auth =
  'const headers={Authorization:"Bearer "+hopp.env.active.get("TS_ADMIN_PAT"),"Content-Type":"application/json"};const root=hopp.env.get("TS_BASE");\n'
const getFixture =
  'const fixtures=JSON.parse(hopp.env.active.get("TS_ALERT_TARGETS")||"{}");\n'
function target(name, data) {
  return (
    getFixture +
    "const payload=fixtures[" +
    str(name) +
    "];if(!payload||!(" +
    data +
    '))throw Error("缺少隔离测试目标 ' +
    name +
    '");' +
    setBody
  )
}
function generate(folder, all) {
  const alerts = folder("告警与通知"),
    errors = folder("错误规则与冷却"),
    ops = folder(taskFolder)
  const add = (where, title, method, path, cases) =>
    apiRequest(
      where,
      title,
      method,
      path,
      cases,
      all("告警记录").request.headers
    )
  const center = "/api/option/alert-center/",
    health = "/api/channel/tianshu/reliability/"
  add(alerts, "告警主动复查", "POST", center + "probe", [
    safeCase("probe-invalid", "拒绝非故障编号", {
      data: { episode: "health:invalid" },
      expr: reject,
    }),
    paired(
      "probe-route",
      "路由复查 · 隔离目标或不存在的轮次",
      { episode: "0".repeat(32) },
      reject,
      target("route", "/^[0-9a-f]{32}$/.test(payload.episode)"),
      ok
    ),
  ])
  add(alerts, "告警批量处理", "POST", center + "handle", [
    safeCase("handle-empty", "拒绝空选择", {
      data: { episodes: [] },
      expr: reject,
    }),
    safeCase("handle-too-many", "拒绝超过 100 个编号", {
      data: { episodes: Array(101).fill("0".repeat(32)) },
      expr: reject,
    }),
    safeCase("handle-stale", "拒绝重复或过期的故障编号", {
      data: { episodes: Array(2).fill("0".repeat(32)) },
      expr: reject,
    }),
    paired(
      "handle-own",
      "批量处理 · 隔离样本或非法编号",
      { episodes: ["invalid"] },
      reject,
      target(
        "handle",
        "Array.isArray(payload.episodes)&&payload.episodes.length>0&&payload.episodes.length<=100&&payload.episodes.every(e=>/^[0-9a-f]{32}$/.test(e))"
      ),
      ok
    ),
  ])
  add(errors, "单项解除与恢复探测", "POST", health + "release", [
    safeCase("release-version", "拒绝无效版本", {
      data: { id: "disabled:406", version: -1, test: true },
      expr: bad,
    }),
    safeCase("release-mode", "停用渠道必须显式指定探测方式", {
      data: { id: "disabled:406", version: 1 },
      expr: bad,
    }),
    paired(
      "release-key",
      "同渠道多 Key 解除 · 隔离目标或不合法的序号",
      { id: "key:406:1", indices: [2], version: 1, test: false },
      bad,
      target(
        "keys",
        "/^key:40[678]:[0-9]+$/.test(payload.id)&&payload.test===false&&payload.version>0&&Array.isArray(payload.indices)"
      ),
      ok
    ),
    paired(
      "release-model",
      "模型冷却 · 隔离恢复探测或错误编号",
      { id: "invalid", version: 1, test: true },
      "http===400||http===404",
      target(
        "model",
        "/^[a-f0-9]{64}$/.test(payload.id)&&payload.test===true&&payload.version>=0"
      ),
      ok
    ),
    paired(
      "release-channel",
      "整渠道恢复 · 隔离复测或缺少版本",
      { id: "disabled:406", version: 0, test: true },
      bad,
      target(
        "channel",
        "/^disabled:40[678]$/.test(payload.id)&&payload.version>0&&payload.test===true"
      ),
      ok
    ),
  ])
  const sample = { id: "0".repeat(64), version: 0 }
  add(errors, "批量解除模型冷却", "POST", health + "release-batch", [
    safeCase("batch-empty", "拒绝空批次", { data: { states: [] }, expr: bad }),
    safeCase("batch-repeat", "拒绝重复目标", {
      data: { states: [sample, sample] },
      expr: bad,
    }),
    paired(
      "batch-targets",
      "批量解除 · 核对成功和版本变化数",
      { states: [{ id: "invalid", version: 0 }] },
      bad,
      target(
        "batch",
        "Array.isArray(payload.states)&&payload.states.length>0&&payload.states.every(t=>/^[0-9a-f]{64}$/.test(t.id)&&t.version>=0)"
      ) +
        'hopp.request.variables.set("labCount",String(payload.states.length));',
      ok +
        '&&d.failed===0&&d.released+d.changed===Number(hopp.request.variables.get("labCount"))'
    ),
  ])
  const policyPath = "/api/option/request_policy"
  const writePolicy =
    auth +
    'const res=await hopp.fetch(root+"' +
    policyPath +
    '",{headers});const old=(await res.json()).data?.options;const a="TianshuSyncProbeConcurrency",b="TianshuAsyncProbeConcurrency";if(!old||!(a in old)||!(b in old))throw Error("当前版本缺少同步或异步并发配置");hopp.request.variables.set("labPrevious",JSON.stringify({[a]:old[a],[b]:old[b]}));const payload={options:{[a]:"0",[b]:"5"}};' +
    setBody
  const restorePolicy =
    'if(hopp.request.variables.get("labWrite")==="yes"&&j.success){' +
    auth +
    'const options=JSON.parse(hopp.request.variables.get("labPrevious"));const r=await hopp.fetch(root+"' +
    policyPath +
    '",{method:"PATCH",headers,body:JSON.stringify({options})});const x=await r.json();' +
    assert(
      "恢复原始并发参数",
      "x.success&&Object.keys(options).every(k=>x.data.options[k]===options[k])"
    ) +
    "}"
  add(errors, "修改请求处理策略", "PATCH", policyPath, [
    safeCase("sync-invalid", "同步探测拒绝负数", {
      data: { options: { TianshuSyncProbeConcurrency: "-1" } },
      expr: bad,
    }),
    safeCase("async-invalid", "异步探测拒绝小数", {
      data: { options: { TianshuAsyncProbeConcurrency: "1.5" } },
      expr: bad,
    }),
    safeCase("probe-overflow", "拒绝超出精确表示范围的并发数", {
      data: { options: { TianshuSyncProbeConcurrency: "9007199254740992" } },
      expr: bad,
    }),
    paired(
      "concurrency",
      "并发数 · 隔离验证零值和默认值并恢复",
      { options: { TianshuSyncProbeConcurrency: "x" } },
      bad,
      writePolicy,
      ok +
        '&&d.options.TianshuSyncProbeConcurrency==="0"&&d.options.TianshuAsyncProbeConcurrency==="5"',
      restorePolicy
    ),
  ])
  add(
    ops,
    "获取渠道可探测接口",
    "GET",
    "/api/channel/test_interfaces/<<probeChannel>>",
    [406, 407, 408].map((n) =>
      safeCase("interfaces-" + n, "渠道 " + n + " 的模型与探测声明", {
        pre: 'hopp.request.variables.set("probeChannel","' + n + '");',
        expr:
          ok +
          "&&!!j.details&&Object.entries(d).length>0&&Object.entries(d).every(([k,v])=>Array.isArray(v)&&k in j.details)",
      })
    )
  )
  add(ops, "手动渠道探测", "GET", "/api/channel/test/<<probeTarget>>", [
    safeCase("test-invalid", "非法渠道不发起探测", {
      pre: 'hopp.request.variables.set("probeTarget","invalid");',
      expr: reject,
    }),
    safeCase("test-single", "手动探测 · 隔离渠道或无效参数", {
      query: { model: "qwen-turbo", stream: "false" },
      pre:
        "const armed=" +
        isolated +
        ';hopp.request.variables.set("probeTarget",armed?"406":"invalid");',
      expr:
        'hopp.request.variables.get("probeTarget")==="406"?(' +
        ok +
        "):(" +
        reject +
        ")",
    }),
  ])
  const types = [
    ["channel_test", "同步巡检"],
    ["tianshu_async_probe", "异步探测"],
    ["async_task_poll", "任务轮询"],
    ["task_callback", "回调投递"],
  ]
  add(ops, "系统任务列表", "GET", "/api/system-task/list", [
    ...types.map(([type, label]) =>
      safeCase("list-" + type, label + " · 类型过滤及分页", {
        query: { type, offset: 0, limit: 10 },
        expr:
          ok +
          "&&Array.isArray(d)&&j.total>=d.length&&d.length<=10&&d.every(x=>x.type===" +
          str(type) +
          "&&x.task_id)",
      })
    ),
    safeCase("invalid-scope", "拒绝无效任务范围", {
      query: { scope: "invalid" },
      expr: bad,
    }),
  ])
  add(ops, "当前系统任务", "GET", "/api/system-task/current", [
    ...types.map(([type, label]) =>
      safeCase("now-" + type, label + " · 运行中或空闲", {
        query: { type },
        expr:
          ok +
          "&&(d===null||d.type===" +
          str(type) +
          '&&["running","pending"].includes(d.status))',
      })
    ),
    safeCase("now-empty", "拒绝缺少任务类型", { expr: reject }),
  ])
  add(ops, "系统任务详情", "GET", "/api/system-task/<<labTaskId>>", [
    safeCase("task-id", "列表与详情编号一致", {
      pre:
        auth +
        'const list=await hopp.fetch(root+"/api/system-task/list?limit=1",{headers});const data=await list.json();const id=data.data?.[0]?.task_id;if(!data.success||!id)throw Error("没有可核对的系统任务");hopp.request.variables.set("labTaskId",encodeURIComponent(id));',
      expr:
        ok +
        '&&encodeURIComponent(d.task_id)===hopp.request.variables.get("labTaskId")&&!!d.type&&!!d.status',
    }),
    safeCase("task-missing", "不存在的任务返回 404", {
      pre: 'hopp.request.variables.set("labTaskId","apr-missing-"+Date.now());',
      expr: "http===404&&j.success===false",
    }),
  ])
}

function strengthen(get) {
  const edit = (name) => {
    const t = get(name)
    changed.set(t.id, t)
    return t
  }
  const feishu = edit("飞书配置")
  const old = feishu.cases.find((o) => o.name === "禁止修改站点标识")
  check(old, "旧站点用例")
  // 旧配置已取消独立的站点名称、环境和管理地址。拒绝用例不带机器人地址。
  const readConfig =
    auth +
    'const result=await hopp.fetch(root+"/api/option/feishu-alerts",{headers});const cfg=(await result.json()).data?.config;if(!Number.isInteger(cfg?.revision))throw Error("读取配置失败");'
  const overLength =
    readConfig +
    'const payload={config:{...cfg,site_id:"测".repeat(65)}};' +
    setBody
  const updated = safeCase("site-limit", "站点标识超过 64 字符被拒绝", {
    method: "PUT",
    pre: overLength,
    expr: reject,
  })
  Object.assign(old, { ...updated, id: old.id, assertions: old.assertions })
  for (const o of feishu.cases) {
    if (o.name === "拒绝外部 Webhook")
      o.preRequestScript =
        guard +
        readConfig +
        'const payload={config:{...cfg,webhook:"https://example.invalid/invalid"}};' +
        setBody
    if (o.name === "拒绝过期版本覆盖") {
      o.preRequestScript =
        guard +
        readConfig +
        "const payload={config:{...cfg,revision:cfg.revision+1}};" +
        setBody
    }
  }
  for (const [key, title, site] of [
    ["rename", "中文、空格与符号改名", "验收 / 模拟 " + now],
    ["clear", "清空站点标识", ""],
  ]) {
    const pre =
      readConfig +
      "const armed=" +
      isolated +
      ';if(armed&&cfg.enabled)throw Error("改名仅使用已关闭真实投递的隔离测试站点");const value=armed?' +
      str(site) +
      ':"测".repeat(65);hopp.request.variables.set("labOriginal",cfg.site_id);hopp.request.variables.set("labName",value);const payload={config:{...cfg,site_id:value}};' +
      setBody
    const post =
      "if(j.success&&(" +
      isolated +
      ")){" +
      auth +
      'const previous=hopp.request.variables.get("labOriginal");const rollback=await hopp.fetch(root+"/api/option/feishu-alerts",{method:"PUT",headers,body:JSON.stringify({config:{...d.config,site_id:previous}})});const restored=await rollback.json();' +
      assert(
        "回读原站点标识",
        "restored.success&&restored.data.config.site_id===previous"
      ) +
      "}"
    feishu.cases.push(
      safeCase("site-" + key, title + " · 隔离回读恢复或长度限制", {
        method: "PUT",
        pre,
        expr:
          "(" +
          isolated +
          ")?(" +
          ok +
          '&&d.config.site_id===hopp.request.variables.get("labName")):(' +
          reject +
          ")",
        post,
      })
    )
  }
  const alert = edit("告警记录")
  for (const [id, name, filter, expr] of [
    [
      "disabled",
      "停用中的告警",
      { status: "disabled" },
      "d.rows.every(x=>!!d.health[x.episode])",
    ],
    [
      "filter",
      "按渠道、模型、时间组合筛选",
      {
        channel: 406,
        model: "qwen-turbo",
        start: 1,
        sort: "probe_asc",
        size: 10,
      },
      'd.rows.length<=10&&d.rows.every(x=>x.channel_id===406&&x.model==="qwen-turbo")',
    ],
    [
      "search",
      "关键词与探测时间倒序",
      { q: "qwen", sort: "probe_desc", size: 5 },
      "d.rows.length<=5",
    ],
    [
      "page",
      "第二页与边界",
      { page: 2, size: 5 },
      "d.rows.length<=5&&d.total>=d.rows.length",
    ],
    ["time", "拒绝反向日期区间", { start: 3, end: 2 }, ""],
    ["size", "拒绝超出分页上限", { size: 101 }, ""],
  ])
    alert.cases.push(
      safeCase(id, name, {
        query: filter,
        expr: expr ? ok + "&&Array.isArray(d.rows)&&d.health&&" + expr : reject,
      })
    )
  const detail = edit("告警详情与通知投递")
  detail.request.testScript +=
    "\nif(j.success){\n" +
    assert(
      "核对探测次数、事件顺序和投递次数",
      "d.alert.probe_count>=0&&(d.events||[]).every((e,i,a)=>!i||a[i-1].id>e.id)&&(d.deliveries||[]).every(x=>x.attempts>=0)"
    ) +
    "}"
  detail.cases.push(
    safeCase("cursor", "拒绝无效历史游标", {
      pre: detail.request.preRequestScript,
      query: { before: -1 },
      expr: reject,
    })
  )
  const reliability = edit("渠道冷却与规则命中")
  reliability.cases.push(
    safeCase("health-state", "渠道、模型、Key 的独立复查状态", {
      expr:
        ok +
        '&&Array.isArray(d.states)&&d.states.every(x=>typeof x.probe_blocked==="boolean"&&(!x.probe_disabled_key||x.id.startsWith("key:"))&&(!x.auto_probe||["scheduled","running","pending","disabled","unavailable"].includes(x.auto_probe.status)))',
    })
  )
  const policy = edit("请求策略与规则顺序")
  policy.cases.push(
    safeCase("probe-fields", "同步和异步探测并发配置可分别读取", {
      expr:
        ok +
        '&&["TianshuSyncProbeConcurrency","TianshuAsyncProbeConcurrency"].every(k=>/^[0-9]+$/.test(d.options[k])&&Number.isSafeInteger(Number(d.options[k])))',
    })
  )
  const perf = edit("渠道与模型性能")
  perf.request.testScript +=
    "\n" +
    assert(
      "每分钟缓存命中、读取数不超过对应总量；无样本的历史行允许缺项",
      "(s.Rows||[]).every(x=>{const c=x.Metrics.Cache;return !c||[c.Requests,c.Hits,c.InputTokens,c.ReadTokens].every(v=>Number.isFinite(v)&&v>=0)&&c.Hits<=c.Requests&&c.ReadTokens<=c.InputTokens})"
    )
  const cache = edit("缓存命中率与读写用量")
  for (const [id, name, model] of [
    ["responses", "Responses 对应模型", "gpt-6.2-sol"],
    ["gemini", "Gemini 文字模型", "gemini-3.8-flash"],
  ]) {
    const o = safeCase("cache-" + id, name + " · 复核两项命中率", {
      query: { model },
      custom: false,
    })
    cache.cases.push(o)
  }
  const weights = edit("调权记录")
  const detailCase = weights.cases.find((o) => o.name === "调权批次明细")
  const mark = "} finally {"
  check(detailCase.testScript.includes(mark), "调权明细")
  detailCase.testScript = detailCase.testScript.replace(
    mark,
    assert(
      "降权和升权均落到目标值，样本不足保持原权重",
      '(d.rows||[]).every(r=>r.Reason==="applied"?r.Actual===r.Target&&r.Before!==r.Actual:r.Reason==="insufficient"||r.Reason==="unchanged"?r.Before===r.Actual:true)'
    ) + mark
  )
  const traffic = edit("普通对话与快速响应")
  traffic.request.testScript += "\nawait (" + trafficTrigger.toString() + ")();"
  const video = edit("视频任务提交")
  video.request.preRequestScript += "\n(" + videoTrigger.toString() + ")();"
  check(
    video.request.testScript.includes('!shouldPoll || outcome === "成功"'),
    "轮询结果断言"
  )
  video.request.testScript = video.request.testScript.replace(
    '!shouldPoll || outcome === "成功"',
    'hopp.request.variables.get("labScenario")==="terminal"?outcome==="任务失败":!shouldPoll || outcome === "成功"'
  )
}
async function verify(rules, requests) {
  const plan = compileMock(parseMockRules(rules))
  const states = new Map(tables.map((s) => [s.meta.code, copy(s)]))
  for (const t of await query(
    'select code,meta from "DataTable" where owner=$1 and code=$2',
    owner,
    "lab_video_jobs"
  ))
    states.set(t.code, {
      meta: t.meta,
      files: [],
      rows: [],
      changes: [],
      dirty: new Set(),
      keys: [],
    })
  const run = async (method, path, body, channel = "406") => {
    const req = normalizeIncoming({
      method,
      path,
      body,
      headers: { "x-mock-channel-id": channel },
    })
    const selected = prepareMock(plan, req).select({ hits: {}, states: {} })
    check(
      selected?.step.action === "script",
      "未选中预期脚本 " + selected?.rule?.id
    )
    return resolveMockAction(
      selected.step,
      req,
      selected.params,
      async (c) =>
        tableCommand(
          states.get(c.table),
          c,
          Date.now(),
          randomUUID,
          "mock:verify"
        ),
      ""
    )
  }
  function submit(
    s,
    batch = "trial",
    slot = "1",
    model = "qwen-turbo",
    channel = "406"
  ) {
    return run(
      "POST",
      "/v1/chat/completions",
      {
        model,
        stream: false,
        messages: [
          { role: "user", content: "TS_ALERT:" + s + ":" + batch + ":" + slot },
        ],
      },
      channel
    )
  }
  for (const c of tables[0].rows) {
    const s = c.scenario
    if (s === "async" || s === "terminal") {
      const id = JSON.parse(
        (
          await run("POST", "/ent/v2/img2video", {
            model: "viduq1-classic",
            prompt: "TS_ALERT:" + s + ":trial",
          })
        ).body
      ).task_id
      for (let i = 0; i <= c.failures; i++) {
        const r = JSON.parse(
          (await run("GET", "/ent/v2/tasks/" + id + "/creations")).body
        )
        check(
          r.state ===
            (i < c.failures
              ? "processing"
              : s === "async"
                ? "success"
                : "failed"),
          "任务续查 " + s
        )
      }
      continue
    }
    for (let i = 0; i <= c.failures; i++) {
      const r = await submit(s)
      check(r.statusCode === (i < c.failures ? c.status : 200), s + " 序列")
      if (s === "escalate")
        check(
          r.headers["x-mock-phase"] ===
            ["opened", "escalated", "repeated", "recovered"][i],
          "告警升级"
        )
    }
  }
  check((await submit("key", "other", "2")).statusCode === 200, "其他 Key")
  check(
    (await submit("model", "other", "1", "glm-4-air")).statusCode === 200,
    "其他模型"
  )
  check(
    (await submit("channel", "other", "1", "glm-4-air")).statusCode === 503,
    "全渠道"
  )
  check(
    (await submit("route", "other", "1", "qwen-turbo", "407")).statusCode ===
      503,
    "其他渠道仍失败"
  )
  const concurrent = await Promise.all(
    ["a", "b", "c"].map((id) => submit("parallel", id))
  )
  check(
    concurrent.every((x) => x.statusCode === 200 && x.delayMs === 350),
    "并发响应"
  )
  const Async = Object.getPrototypeOf(async function () {}).constructor
  for (const r of requests) {
    check(HoppRESTRequest.safeParse(r.request).success, "请求格式 " + r.title)
    check(CaseSchema.array().safeParse(r.cases).success, "用例格式 " + r.title)
    for (const e of r.cases) {
      const req = buildCaseRequest(r.request, e)
      for (const src of [req.preRequestScript, req.testScript])
        new Async("hopp", "db", src)
    }
  }
}

// 只执行本文件生成的脚本，用合成响应覆盖隔离分支。不给脚本提供真实网络地址或凭证。
async function checkIsolation() {
  const Async = Object.getPrototypeOf(async function () {}).constructor
  const cases = additions
    .flatMap((r) => r.cases)
    .filter((x) => x.preRequestScript.includes("TS_ALERT_ISOLATED"))
  const targets = {
    route: { episode: "a".repeat(32) },
    handle: { episodes: ["b".repeat(32)] },
    keys: { id: "key:406:0", indices: [0, 1], version: 1, test: false },
    model: { id: "f".repeat(64), version: 2, test: true },
    channel: { id: "disabled:407", version: 1, test: true },
    batch: { states: [{ id: "a".repeat(64), version: 1 }] },
  }
  const options = {
    TianshuSyncProbeConcurrency: "3",
    TianshuAsyncProbeConcurrency: "2",
  }
  const values = {
    TS_ENV: "mock",
    TS_ADMIN_PAT: "fixture",
    TS_BASE: "https://example.invalid",
    TS_ALERT_BASE: "https://example.invalid",
    TS_ALERT_TARGETS: str(targets),
    TS_ALERT_ISOLATED: "true",
  }
  const get = (k) => values[k]
  for (const entry of cases) {
    let sent,
      restored = false,
      verified = false
    const vars = new Map()
    const hopp = {
      request: {
        variables: vars,
        setHeader() {},
        setBody(b) {
          sent = JSON.parse(b.body)
        },
      },
      env: { active: { get }, get },
      test: (title, cb) => cb(),
      expect: (value) => ({
        toBe: (expected) => {
          check(value === expected, entry.id)
          verified = true
        },
      }),
      fetch: async (url, init) => {
        check(url === values.TS_BASE + "/api/option/request_policy", "策略地址")
        if (init.method === "PATCH")
          restored = str(JSON.parse(init.body).options) === str(options)
        return { json: async () => ({ success: true, data: { options } }) }
      },
    }
    await new Async("hopp", entry.preRequestScript)(hopp)
    check(sent || vars.get("probeTarget") === "406", "隔离请求 " + entry.id)
    const data = sent?.options
      ? sent
      : sent?.states
        ? { failed: 0, released: 1, changed: 0 }
        : null
    hopp.response = {
      statusCode: 200,
      body: { asJSON: () => ({ success: true, data }) },
    }
    await new Async("hopp", entry.testScript)(hopp)
    check(verified && (!sent?.options || restored), "隔离断言和恢复")
  }
  check(cases.length === 8, "隔离操作数量 " + cases.length)
}

async function main() {
  await client.connect()
  try {
    await query(
      "begin isolation level repeatable read " +
        (apply ? "read write" : "read only")
    )
    const [cfg] = await query(
      'select value,revision from "WorkbenchConfig" where kind=$1 and id=$2 and "ownerUid"=$3',
      "automation",
      planID,
      owner
    )
    const plan = JSON.parse(decrypt(cfg.value))
    check(
      plan.name === "系统功能验证" && plan.environmentID === env,
      "系统计划及环境"
    )
    const [server] = await query(
      'select id,"configVersion","ruleSet" from "MockServer" where "creatorUid"=$1 and name=$2 and "deletedAt" is null',
      owner,
      "天枢 · 上游接口"
    )
    const rules = server.ruleSet.rules
    const folders = await query(
      'select title,id,"parentID",type,"orderIndex" from "UserCollection" where "userUid"=$1',
      owner
    )
    const folder = (title) => {
      const matches = folders.filter((x) => x.title === title)
      check(matches.length === 1, "目录 " + title)
      return matches[0]
    }
    const old = await query(
      'select code from "DataTable" where owner=$1 and code in ($2,$3)',
      owner,
      "lab_alert_scenarios",
      "lab_alert_observations"
    )
    if (old.length) {
      check(
        old.length === 2 &&
          rules.some((r) => r.id === "ts-lab-alert-input") &&
          plan.config.selectedCaseIDs.includes("apr-alert-list-channel_test"),
        "已更新状态"
      )
      console.log("已完成，保留后续编辑")
      return
    }
    check(!folders.some((f) => f.title === taskFolder), "同名任务目录")
    const ops = {
      id: randomUUID(),
      title: taskFolder,
      parentID: plan.collectionID,
      type: folder("告警与通知").type,
      orderIndex:
        1 +
        Math.max(
          ...folders
            .filter((f) => f.parentID === plan.collectionID)
            .map((f) => f.orderIndex)
        ),
    }
    folders.push(ops)
    const titles = [
      "告警记录",
      "告警详情与通知投递",
      "飞书配置",
      "渠道冷却与规则命中",
      "请求策略与规则顺序",
      "渠道与模型性能",
      "缓存命中率与读写用量",
      "调权记录",
      "普通对话与快速响应",
      "视频任务提交",
    ]
    const source = await query(
      'select r.id,r.title,r.request,r."collectionID",c.value,c.revision from "UserRequest" r join "WorkbenchRequestCases" c on r.id=c."requestID" and r."userUid"=c."ownerUid" where r."userUid"=$1 and r.title=any($2::text[])',
      owner,
      titles
    )
    for (const r of source) {
      r.cases = JSON.parse(decrypt(r.value))
      r.original = str(r.cases)
      r.oldRequest = str(r.request)
    }
    const get = (title) => {
      const hit = source.filter(
        (r) =>
          r.title === title &&
          (plan.config.selectedRequestIDs.includes(r.id) ||
            r.collectionID === folder("网关流量模拟").id)
      )
      check(hit.length === 1, "请求 " + title)
      return hit[0]
    }
    controls()
    mockRules(rules)
    generate(folder, get)
    strengthen(get)
    await checkIsolation()
    const all = [...additions, ...changed.values()]
    const paths = await query(
      "select request->>'method' as method,request->>'endpoint' as endpoint from \"UserRequest\" where \"userUid\"=$1",
      owner
    )
    for (const r of additions) {
      check(
        !paths.some(
          (p) =>
            p.method === r.request.method && p.endpoint === r.request.endpoint
        ),
        "重复请求 " + r.title
      )
      plan.config.selectedRequestIDs.push(r.id)
      plan.config.followSelection.requestIDs.push(r.id)
    }
    plan.config.followSelection.folderIDs.push(ops.id)
    for (const r of all)
      for (const o of r.cases)
        if (
          o.id.startsWith(testPrefix) &&
          !plan.config.selectedCaseIDs.includes(o.id)
        )
          plan.config.selectedCaseIDs.push(o.id)
    check(AutomationConfigSchema.safeParse(plan.config).success, "计划格式")
    await verify(rules, all)
    console.log(
      str({
        added: additions.length,
        edited: changed.size,
        cases: plan.config.selectedCaseIDs.length,
        requests: plan.config.selectedRequestIDs.length,
        scenarios: tables[0].rows.length,
      })
    )
    if (!apply) return
    await query(
      'insert into "UserCollection"(id,"userUid","parentID",title,type,"orderIndex","updatedOn")values($1,$2,$3,$4,$5,$6,now())',
      ops.id,
      owner,
      ops.parentID,
      ops.title,
      ops.type,
      ops.orderIndex
    )
    for (const t of tables) {
      await query(
        'insert into "DataTable"(id,owner,code,meta) values($1,$2,$3,$4)',
        t.id,
        owner,
        t.meta.code,
        t.meta
      )
      for (const r of t.rows)
        await query(
          'insert into "DataRow"("tableId",id,value) values($1,$2,$3)',
          t.id,
          r.id,
          r
        )
      for (const h of t.changes)
        await query(
          'insert into "DataChange"("tableId","changeId","rowId",value) values($1,$2,$3,$4)',
          t.id,
          h.id,
          h.rowId,
          h
        )
    }
    for (const r of all) {
      const summary = str(
        r.cases.map(({ id, name, timeoutMs }) => ({ id, name, timeoutMs }))
      )
      if (!r.original) {
        await query(
          'insert into "UserRequest"(id,"userUid","collectionID",title,type,"orderIndex",request,"updatedOn") select $1,$2,$3,$4,\'REST\',coalesce(max("orderIndex"),0)+1,$5,now() from "UserRequest" where "collectionID"=$3',
          r.id,
          owner,
          r.collectionID,
          r.title,
          r.request
        )
        await query(
          'insert into "WorkbenchRequestCases"("requestID","ownerUid",value,summary,"updatedOn") values($1,$2,$3,$4,now())',
          r.id,
          owner,
          encrypt(str(r.cases)),
          summary
        )
      } else {
        if (r.oldRequest !== str(r.request))
          await query(
            'update "UserRequest" set request=$1,"updatedOn"=now() where id=$2 and "userUid"=$3',
            r.request,
            r.id,
            owner
          )
        if (r.original !== str(r.cases)) {
          const result = await query(
            'update "WorkbenchRequestCases" set value=$1,summary=$2,revision=revision+1,"updatedOn"=now() where "requestID"=$3 and "ownerUid"=$4 and revision=$5 returning "requestID"',
            encrypt(str(r.cases)),
            summary,
            r.id,
            owner,
            r.revision
          )
          check(result.length === 1, "用例冲突")
        }
      }
    }
    const a = await query(
      'update "WorkbenchConfig" set value=$1,revision=revision+1,"updatedOn"=now() where id=$2 and revision=$3 and "ownerUid"=$4 returning id',
      encrypt(str(plan)),
      planID,
      cfg.revision,
      owner
    )
    const b = await query(
      'update "MockServer" set "ruleSet"=$1,"configVersion"=$2,"updatedOn"=now() where id=$3 and "configVersion"=$4 returning id',
      server.ruleSet,
      randomUUID(),
      server.id,
      server.configVersion
    )
    check(a.length === 1 && b.length === 1, "并发更新")
    await query("commit")
    console.log("已更新测试工作区")
  } finally {
    await query("rollback").catch(() => {})
    await client.end()
    await mockScriptPool.close()
  }
}
main().catch((e) => {
  console.error(
    e.message?.startsWith("校验失败") ? e.message : e.code || e.name,
    String(e.stack)
      .split("\n")
      .filter((l) => l.includes("[stdin]"))
      .slice(0, 3)
  )
  process.exitCode = 1
})
