// 仅用于已启用“网关流量模拟”的测试工作区。在 backend 目录下读取本文件，默认只读校验。
// 天枢负责向上游轮询及结算。客户端只查询自己刚刚收到的天枢任务编号，绝不重发创建请求。
const { randomUUID } = require("node:crypto")
const use = require("node:module").createRequire(process.cwd() + "/lab.cjs")
const { Client } = use("pg")
const { encrypt, decrypt } = use("./dist/src/utils")
const { tableCommand, CaseSchema, HoppRESTRequest, AutomationConfigSchema } =
  use("./dist/node_modules/@apirequest/data")
const { parseMockRules, compileMock, prepareMock, normalizeIncoming } = use(
  "./dist/src/mock-server/mock-engine"
)
const { resolveMockAction, mockScriptPool } = use(
  "./dist/src/mock-server/mock-actions"
)
const owner = "workbench-local-owner",
  str = JSON.stringify,
  apply = process.argv.includes("--apply")
const check = (ok, msg) => {
  if (!ok) throw Error("轮询校验失败 " + msg)
}
const client = new Client({ connectionString: process.env.DATABASE_URL })
const query = async (sql, ...params) => (await client.query(sql, params)).rows
const bodyOf = (fn) => fn.toString().slice(fn.toString().indexOf("{") + 1, -1)
const policy = "lab_poll_policy",
  history = "lab_client_polls"
const now = Date.now()
function createTable(code, name, folder, spec, ttlHours = 0) {
  const t = {
    id: randomUUID(),
    meta: {},
    files: [],
    keys: [],
    rows: [],
    changes: [],
    dirty: new Set(),
  }
  const fields = Object.entries(spec).map(([name, type]) => ({
    name,
    type,
    required: true,
  }))
  tableCommand(
    t,
    { op: "create", meta: { name, code, folder, fields, ttlHours } },
    now,
    randomUUID
  )
  return t
}
async function saveTable(t) {
  await query(
    'insert into "DataTable" (id,owner,code,meta) values ($1,$2,$3,$4)',
    t.id,
    owner,
    t.meta.code,
    t.meta
  )
  for (const r of t.rows)
    await query(
      'insert into "DataRow" ("tableId",id,value) values ($1,$2,$3)',
      t.id,
      r.id,
      r
    )
  for (const h of t.changes)
    await query(
      'insert into "DataChange" ("tableId","changeId","rowId",value) values ($1,$2,$3,$4)',
      t.id,
      h.id,
      h.rowId,
      h
    )
}
function submit() {
  const externalId =
    "vidulab_" +
    Date.now().toString(36) +
    "_" +
    Math.random().toString(36).slice(2, 12)
  db.table("lab_video_jobs").insert({
    scope: db.scope(),
    externalId,
    provider: "viduq1-classic",
    status: "queued",
    control: request.headers["x-lab-outcome"] || "auto",
    waitPolls: 1,
    polls: 0,
  })
  return { headers, body: { task_id: externalId, state: "created" } }
}
function lookup() {
  const externalId = request.path.split("/").at(-2)
  const jobs = db.table("lab_video_jobs")
  const row = jobs.findOne({
    externalId,
    provider: "viduq1-classic",
    scope: db.scope(),
  })
  if (!row)
    return { headers, statusCode: 404, body: { message: "Task not found" } }
  const status = ["failed", "cancelled", "running", "succeeded"].includes(
    row.control
  )
    ? row.control
    : row.polls < row.waitPolls
      ? "running"
      : "succeeded"
  jobs.update(
    row.id,
    { polls: row.polls + 1, status },
    { ifVersion: row.version }
  )
  if (status === "succeeded")
    return { headers, body: { ...result, task_id: externalId } }
  const failed = status !== "running"
  return {
    headers,
    body: {
      task_id: externalId,
      state: failed ? "failed" : "processing",
      ...(failed ? { err_code: status, message: status } : {}),
    },
  }
}
function script(r, src) {
  const step = r.steps[0]
  step.script = {
    code: "const headers=" + str(step.headers) + ";\n" + src,
    timeoutMs: 1500,
  }
  step.action = "script"
  step.body = ""
  step.template = false
}
function updateMock(rules) {
  const create = rules.find(
    (r) => r.id === "canonical-02a39998750e92d6d1fd52841f7e2a"
  )
  const old = rules.find((r) => r.id === "3c2aca26-bf88-4588-a15d-09909ff27b7b")
  check(
    create?.steps[0].body.includes("catalog_f5d10b2e091d") && old?.enabled,
    "视频旧规则"
  )
  script(create, bodyOf(submit))
  const read = structuredClone(old)
  read.id = "lab-viduq1-classic-read"
  read.name = "Vidu · viduq1-classic · 查询独立视频任务"
  read.path = "^/(vidu/|)ent/v2/tasks/vidulab_[a-z0-9]+_[a-z0-9]+/creations$"
  read.priority = 900
  script(
    read,
    "const result=" +
      str(JSON.parse(old.steps[0].body)) +
      ";\n" +
      bodyOf(lookup)
  )
  rules.push(read)
  // 只让流量模拟的异步图片多经历一次处理中，其他模型验证保留原进度。
  const ali = rules.find((r) => r.id === "qa-model-ali-images").steps[0].script
  check(/waitPolls:\s*0/.test(ali.code), "图片旧规则")
  ali.code = ali.code.replace(
    /waitPolls:\s*0/,
    'waitPolls: request.body?.input?.messages?.[0]?.content?.[0]?.text?.startsWith?.("测试流量，") ? 1 : 0'
  )
}
async function clientPoll() {
  const key = hopp.env.active.get("TS_KEY")
  const base = String(hopp.env.get("TS_BASE") || "").replace(/\/+$/, "")
  if (hopp.env.active.get("TS_ENV") !== "mock" || !key || !base)
    throw Error("仅限测试服务器 Mock 分组")
  const isVideo = kind === "视频"
  const getID = (o) => (isVideo ? o?.id : o?.output?.task_id)
  const getStatus = (o) =>
    String(isVideo ? o?.status : o?.output?.task_status).toLowerCase()
  const created = hopp.response.body.asJSON()
  const taskId = getID(created)
  if (
    hopp.response.statusCode !== 200 ||
    typeof taskId !== "string" ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(taskId)
  )
    throw Error("创建未返回有效任务编号，已停止查询")
  const rule = db.table("lab_poll_policy").findOne({ kind })
  if (
    !rule ||
    ![rule.percent, rule.intervalSeconds, rule.maxAttempts].every(
      Number.isSafeInteger
    ) ||
    rule.percent < 0 ||
    rule.percent > 100 ||
    rule.intervalSeconds < 1 ||
    rule.intervalSeconds > 60 ||
    rule.maxAttempts < 1 ||
    rule.maxAttempts > 60
  )
    throw Error("请检查轮询设置")
  const start = Date.now(),
    trace = []
  let status = getStatus(created),
    matched = true,
    outcome = "跳过"
  const shouldPoll = rule.enabled && Math.random() * 100 < rule.percent
  if (shouldPoll) {
    outcome = "超时"
    const url =
      base +
      (isVideo ? "/v1/videos/" : "/api/v1/tasks/") +
      encodeURIComponent(taskId)
    for (let i = 0; i < rule.maxAttempts; i++) {
      // 首次立即查，后续按间隔等待，给断言和运行报告预留时间。
      if (i) {
        if (Date.now() - start + rule.intervalSeconds * 1000 > 110000) break
        await new Promise((resolve) =>
          setTimeout(resolve, rule.intervalSeconds * 1000)
        )
      }
      if (Date.now() - start > 110000) break
      try {
        const res = await hopp.fetch(url, {
          method: "GET",
          headers: { Authorization: "Bearer " + key },
          redirect: "error",
        })
        if (res.status !== 200) {
          trace.push({ http: res.status, elapsedMs: Date.now() - start })
          if (res.status === 429 || res.status >= 500) continue
          outcome = "查询被拒绝"
          break
        }
        const job = await res.json()
        matched = getID(job) === taskId
        status = getStatus(job)
        trace.push({ http: 200, status, elapsedMs: Date.now() - start })
        if (!matched) {
          outcome = "任务编号不一致"
          break
        }
        if (
          [
            "failed",
            "failure",
            "canceled",
            "cancelled",
            "expired",
            "unknown",
          ].includes(status)
        ) {
          outcome = "任务失败"
          break
        }
        if (["completed", "succeeded", "success"].includes(status)) {
          const output = job.output || {}
          const ready = isVideo
            ? Number(job.progress) === 100
            : !!(
                output.results?.some((x) => x.url) ||
                output.choices?.some((x) =>
                  x.message?.content?.some((y) => y.image)
                )
              )
          outcome = ready ? "成功" : "结果不完整"
          break
        }
        if (
          ![
            "created",
            "queued",
            "pending",
            "processing",
            "running",
            "in_progress",
            "submitted",
          ].includes(status)
        ) {
          outcome = "未知状态"
          break
        }
      } catch {
        trace.push({ http: 0, elapsedMs: Date.now() - start })
      }
    }
  }
  db.table("lab_client_polls").insert({
    kind,
    taskId,
    status,
    outcome,
    attempts: trace.length,
    elapsedMs: Date.now() - start,
    trace,
  })
  hopp.test(kind + "任务编号一致", () => hopp.expect(matched).toBe(true))
  hopp.test(kind + "轮询 · " + outcome + " · " + trace.length + " 次", () =>
    hopp.expect(!shouldPoll || outcome === "成功").toBe(true)
  )
}
function post(kind) {
  return "const kind=" + str(kind) + ";\n" + bodyOf(clientPoll)
}

async function verify(rules, policies, log) {
  const plan = compileMock(parseMockRules(rules))
  const states = { lab_poll_policy: policies, lab_client_polls: log }
  const rows = await query(
    'select code,meta from "DataTable" where owner=$1 and code in ($2,$3)',
    owner,
    "lab_video_jobs",
    "lab_image_jobs"
  )
  for (const r of rows)
    states[r.code] = {
      meta: r.meta,
      rows: [],
      files: [],
      keys: [],
      changes: [],
      dirty: new Set(),
    }
  const call = (c) =>
    tableCommand(states[c.table], c, Date.now(), randomUUID, "mock:check")
  const execute = async (method, path, body) => {
    const req = normalizeIncoming({ method, path, body, headers: {} })
    const sel = prepareMock(plan, req).select({ hits: {}, states: {} })
    check(sel?.step.action === "script", "规则匹配 " + sel?.rule.id)
    const result = await resolveMockAction(
      sel.step,
      req,
      sel.params,
      async (c) => call(c),
      ""
    )
    return JSON.parse(result.body)
  }
  const loadVideo = () =>
    execute("POST", "/ent/v2/img2video", { model: "viduq1-classic" })
  const first = await loadVideo(),
    second = await loadVideo()
  check(first.task_id !== second.task_id, "视频编号")
  for (const state of ["processing", "success"]) {
    const r = await execute(
      "GET",
      "/ent/v2/tasks/" + first.task_id + "/creations"
    )
    check(r.state === state && r.task_id === first.task_id, "视频状态")
  }
  const image = await execute(
    "POST",
    "/api/v1/services/aigc/image-generation/generation",
    imageBody
  )
  for (const state of ["RUNNING", "SUCCEEDED"]) {
    const r = await execute("GET", "/api/v1/tasks/" + image.output.task_id)
    check(r.output.task_status === state, "图片状态")
  }
  // 仅执行本文件生成的后置脚本，用合成响应验证终态停止、跳过、失败和重试上限。
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  for (const kind of ["视频", "图片"]) {
    const video = kind === "视频"
    const reply = (status) =>
      video
        ? { id: "task_1", status, progress: 100 }
        : {
            output: {
              task_id: "task_1",
              task_status: status,
              results: [{ url: "example" }],
            },
          }
    for (const [expected, percent, sequence] of [
      ["成功", 100, ["running", "succeeded"]],
      ["跳过", 0, []],
      ["任务失败", 100, ["failed"]],
      ["超时", 100, ["queued", "queued"]],
    ]) {
      let calls = 0,
        record
      const get = (k) =>
        k === "TS_ENV"
          ? "mock"
          : k === "TS_BASE"
            ? "https://example.invalid"
            : "demo"
      const hopp = {
        env: { active: { get }, get },
        response: { body: { asJSON: () => reply("queued") }, statusCode: 200 },
        fetch: async (url, init) => {
          check(init.method === "GET" && url.endsWith("/task_1"), "查询地址")
          return { status: 200, json: async () => reply(sequence[calls++]) }
        },
        test: (label, cb) => cb(),
        expect: (v) => ({ toBe: () => v }),
      }
      const db = {
        table: (name) => ({
          findOne: () => ({
            enabled: true,
            percent,
            intervalSeconds: 1,
            maxAttempts: 2,
          }),
          insert: (data) => {
            record = data
          },
        }),
      }
      await new AsyncFunction("hopp", "db", "setTimeout", post(kind))(
        hopp,
        db,
        (resolve) => resolve()
      )
      check(
        calls === sequence.length && record.outcome === expected,
        "客户端 " + kind + expected
      )
    }
  }
}
const imageBody = {
  model: "wan2.6-t2i",
  input: {
    messages: [
      {
        role: "user",
        content: [{ text: "测试流量，白底蓝色纸船，柔和阴影。" }],
      },
    ],
  },
  parameters: { n: 1 },
}
async function main() {
  await client.connect()
  try {
    await query(
      "begin isolation level repeatable read " +
        (apply ? "read write" : "read only")
    )
    const [server] = await query(
      'select id,"configVersion","ruleSet" from "MockServer" where "creatorUid"=$1 and name=$2 and "deletedAt" is null',
      owner,
      "天枢 · 上游接口"
    )
    const [cfg] = await query(
      'select id,value,revision from "WorkbenchConfig" where "ownerUid"=$1 and kind=$2 and id=$3',
      owner,
      "automation",
      "92fb946e-8373-4e44-aff5-ef10752db6c1"
    )
    const plan = JSON.parse(decrypt(cfg.value))
    check(plan.name === "网关流量模拟" && plan.config.executeScripts, "计划")
    const caseId = "traffic29-async-image"
    const added = await query(
      'select code from "DataTable" where owner=$1 and code in ($2,$3)',
      owner,
      policy,
      history
    )
    if (added.length) {
      check(
        added.length === 2 &&
          plan.config.selectedCaseIDs.includes(caseId) &&
          server.ruleSet.rules.some((r) => r.id === "lab-viduq1-classic-read"),
        "已有轮询配置"
      )
      console.log("轮询已接入，保留现有配置")
      return
    }
    const [v] = await query(
      'select r.id,r.request,r."collectionID",c.value from "UserRequest" r join "WorkbenchRequestCases" c on r.id=c."requestID" where r."userUid"=$1 and r."collectionID"=$2 and r.title=$3',
      owner,
      plan.collectionID,
      "视频任务提交"
    )
    check(
      v &&
        !v.request.testScript &&
        v.request.preRequestScript.includes("TS_ENV") &&
        plan.config.selectedRequestIDs.includes(v.id),
      "原视频提交"
    )
    const [entry] = JSON.parse(decrypt(v.value))
    check(
      entry.scripts === "inherit" &&
        entry.environmentID === plan.environmentID &&
        entry.timeoutMs >= 150000,
      "Mock 环境与超时"
    )
    const name = "异步图片提交与查询",
      id = randomUUID()
    const image = {
      ...structuredClone(v.request),
      _ref_id: "req_" + Date.now().toString(36) + "_" + randomUUID(),
      name,
      endpoint: "<<TS_BASE>>/api/v1/services/aigc/image-generation/generation",
      body: {
        contentType: "application/json",
        body: JSON.stringify(imageBody, null, 2),
      },
      testScript: post("图片"),
    }
    image.headers.push({
      key: "X-DashScope-Async",
      value: "enable",
      active: true,
      description: "",
    })
    v.request.testScript = post("视频")
    for (const r of [image, v.request]) {
      r.description =
        "仅限测试 Mock。查询比例和间隔见「测试参数 / 任务轮询设置」，结果见「异步任务 / 客户端轮询记录」。"
      check(HoppRESTRequest.safeParse(r).success, "接口格式")
    }
    const entries = CaseSchema.array().parse([
      {
        ...entry,
        name,
        id: caseId,
        assertions: entry.assertions.map((item, i) => ({
          ...item,
          id: caseId + "-" + i,
        })),
      },
    ])
    plan.config.selectedRequestIDs.push(id)
    plan.config.followSelection.requestIDs.push(id)
    plan.config.selectedCaseIDs.push(caseId)
    check(AutomationConfigSchema.safeParse(plan.config).success, "计划格式")
    const policies = createTable(policy, "任务轮询设置", "测试参数", {
      kind: "text",
      enabled: "boolean",
      percent: "integer",
      intervalSeconds: "integer",
      maxAttempts: "integer",
    })
    for (const kind of ["视频", "图片"])
      tableCommand(
        policies,
        {
          op: "insert",
          data: {
            kind,
            enabled: true,
            percent: 100,
            intervalSeconds: 5,
            maxAttempts: 21,
          },
        },
        now,
        randomUUID
      )
    const log = createTable(
      history,
      "客户端轮询记录",
      "异步任务",
      {
        kind: "text",
        taskId: "text",
        status: "text",
        outcome: "text",
        attempts: "integer",
        elapsedMs: "integer",
        trace: "json",
      },
      168
    )
    updateMock(server.ruleSet.rules)
    await verify(server.ruleSet.rules, policies, log)
    console.log("双向轮询脚本验证通过", plan.config.selectedCaseIDs.length)
    if (!apply) return
    await saveTable(policies)
    await saveTable(log)
    await query(
      'update "UserRequest" set request=$1,"updatedOn"=now() where id=$2 and "userUid"=$3',
      v.request,
      v.id,
      owner
    )
    await query(
      'insert into "UserRequest"(id,"userUid","collectionID",title,request,type,"orderIndex","updatedOn") select $1,$2,$3,$4,$5,\'REST\',max("orderIndex")+1,now() from "UserRequest" where "collectionID"=$3',
      id,
      owner,
      v.collectionID,
      name,
      image
    )
    await query(
      'insert into "WorkbenchRequestCases" ("requestID","ownerUid",value,summary,"updatedOn") values($1,$2,$3,$4,now())',
      id,
      owner,
      encrypt(str(entries)),
      str(entries.map(({ id, name, timeoutMs }) => ({ id, name, timeoutMs })))
    )
    const saved = await query(
      'update "WorkbenchConfig" set value=$1,revision=revision+1,"updatedOn"=now() where id=$2 and "ownerUid"=$3 and revision=$4 returning id',
      encrypt(str(plan)),
      cfg.id,
      owner,
      cfg.revision
    )
    const changed = await query(
      'update "MockServer" set "ruleSet"=$1,"configVersion"=$2,"updatedOn"=now() where id=$3 and "configVersion"=$4 returning id',
      server.ruleSet,
      randomUUID(),
      server.id,
      server.configVersion
    )
    check(saved.length === 1 && changed.length === 1, "并发修改")
    await query("commit")
    console.log("已更新轮询配置")
  } finally {
    await query("rollback").catch(() => {})
    await client.end()
    await mockScriptPool.close()
  }
}
main().catch((e) => {
  console.error(
    e.message?.startsWith("轮询校验失败") ? e.message : e.code || e.name,
    String(e.stack)
      .split("\n")
      .filter((l) => l.includes("[stdin]"))
      .slice(0, 3)
  )
  process.exitCode = 1
})
