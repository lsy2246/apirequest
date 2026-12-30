// 测试服务器专用。启动前需从网关只读核实默认机器人确实指向代理的 tianshu-mock。
// 未确认版本、站点或配置被别人改动时停止试发，不能仅凭环境名判断机器人类型。
const use = require("node:module").createRequire(process.cwd() + "/lab.cjs")
const { Client } = use("pg")
const { decrypt, encrypt } = use("./dist/src/utils")
const { CaseSchema } = use("./dist/node_modules/@apirequest/data")
const client = new Client({ connectionString: process.env.DATABASE_URL })
const owner = "workbench-local-owner"
const str = JSON.stringify
const query = async (sql, ...params) => (await client.query(sql, params)).rows
const check = (v, label) => {
  if (!v) throw Error(label)
}
const fields = {
  ok: [200, "成功"],
  reject: [200, "拒绝"],
  sign: [200, "拒绝"],
  limit: [429, "失败"],
  error: [500, "失败"],
  invalid: [200, "拒绝"],
  timeout: [200, "延迟"],
}
const source = (f) => f.toString().slice(f.toString().indexOf("{") + 1, -1)
async function deliver() {
  const pat = hopp.env.get("TS_ADMIN_PAT")
  const api = "/api/option/feishu-alerts"
  const hook = "https://open.feishu.cn/open-apis/bot/v2/hook/tianshu-mock"
  // 在试发完成后再读取收件箱，避免发送期间新增的正文使快照失效。
  const inbox = () => db.table("lab_feishu_notices_2dfb8f59ff")
  const key = { kind: "mock-target", scope: "tianshu-feishu" }
  const known = JSON.parse(hopp.request.variables.get("lab_checked_target"))
  const initial = hopp.response.body.asJSON().data
  const base = hopp.env.get("TS_BASE").replace(/\/+$/, "")
  const ensure = (pass, msg) => {
    if (!pass) throw Error(msg)
  }
  ensure(
    hopp.env.active.get("TS_ENV") === "mock" && base === approvedBase && !!pat,
    "仅限已核实的测试环境"
  )
  ensure(
    initial?.config?.enabled &&
      initial.webhook_configured &&
      !initial.secret_configured &&
      !initial.config.webhook &&
      !initial.config.secret,
    "仅限已配置的无签名 Mock 机器人"
  )
  ensure(
    initial.config.target_version ===
      (known?.value?.targetVersion ?? approvedVersion),
    "机器人目标已变化，需重新核实 Mock 地址"
  )
  const call = async (path, method = "GET", body) => {
    const opts = {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + pat,
      },
      redirect: "error",
    }
    if (body) opts.body = JSON.stringify(body)
    const r = await hopp.fetch(base + path, opts)
    ensure(r.status === 200, "告警接口 HTTP " + r.status)
    return r.json()
  }
  async function switchTo(previous, suffix) {
    const config = { ...previous, webhook: hook + suffix, secret: "" }
    const result = await call(api, "PUT", { config })
    ensure(
      result.success &&
        result.data?.config?.revision === previous.revision + 1 &&
        result.data.config.target_version === previous.target_version + 1,
      "机器人配置发生冲突"
    )
    return result.data.config
  }
  // 只恢复本次写入的版本。冲突时保留其他操作者的设置，下一次运行重新核实。
  const original = initial.config
  let active = original
  if (route !== "ok") active = await switchTo(original, "-" + route)
  let sent, elapsed, started, restored
  try {
    const now = await call(api)
    ensure(
      now.success &&
        now.data.config.revision === active.revision &&
        now.data.config.target_version === active.target_version,
      "试发前配置已变化"
    )
    started = Date.now()
    sent = await call(api + "/test", "POST", {})
    elapsed = Date.now() - started
  } finally {
    if (route !== "ok") {
      restored = await switchTo(active, "")
    }
  }
  // 新版查询不再返回 recent。按路由、时间及试发正文排除同时发生的监控通知。
  if (route === "timeout" && elapsed < 16000)
    await new Promise((done) => setTimeout(done, 16000 - elapsed))
  if (restored) {
    const value = { targetVersion: restored.target_version }
    if (known) inbox().update(known.id, { value }, { ifVersion: known.version })
    else inbox().insert({ ...key, value })
  }
  const found = inbox()
    .find({
      where: {
        kind: "message",
        route: "/feishu/" + route,
        createdAt: { gte: new Date(started).toISOString() },
      },
      limit: 50,
    })
    .items.filter((r) => r.body?.content?.text?.includes("告警测试"))
  hopp.test("网关回执符合预期", () =>
    hopp.expect(sent.success).toBe(route === "ok")
  )
  hopp.test("试发仅投递一次并保存正文", () => hopp.expect(found.length).toBe(1))
  hopp.test("Mock 路由及响应匹配", () =>
    hopp
      .expect(
        found[0]?.status === expected[0] && found[0]?.result === expected[1]
      )
      .toBe(true)
  )
  if (route === "timeout")
    hopp.test("等待上游响应超时", () => hopp.expect(elapsed >= 9500).toBe(true))
}
// OpenAI 视频创建回执用 id。按目录和协议定位，原生 Vidu 接口仍然检查 task_id。
async function syncVideoReceipts(apply) {
  const rows = await query(
    `select r.id, r.request, m.title as model
     from "UserRequest" r
     join "UserCollection" f on f.id=r."collectionID"
     join "UserCollection" m on m.id=f."parentID"
     join "UserCollection" p on p.id=m."parentID"
     join "UserCollection" root on root.id=p."parentID"
     where r."userUid"=$1 and root.title='模型验证' and p.title='Vidu'
       and m.title in ('viduq2-pro','viduq2-turbo') and f.title='OpenAI · Videos'
       and r.title='提交视频'`,
    owner
  )
  check(
    rows.length === 2 && new Set(rows.map((r) => r.model)).size === 2,
    "视频接口范围变化"
  )
  const old =
    'hopp.test("返回视频任务 ID", () => hopp.expect(Boolean(hopp.response.body.asJSON().task_id)).toBe(true));'
  const next = `hopp.test("返回视频任务 ID", () => {
  const id = hopp.response.body.asJSON().id;
  hopp.expect(typeof id === "string" && id.trim().length > 0).toBe(true);
});`
  let changes = 0
  for (const { id, request } of rows) {
    check(
      request.method === "POST" && request.endpoint === "<<TS_BASE>>/v1/videos",
      "视频协议变化"
    )
    if (request.testScript.includes(next)) continue
    check(request.testScript.split(old).length === 2, "视频断言变化")
    request.testScript = request.testScript.replace(old, next)
    changes++
    if (apply) {
      const result = await query(
        'update "UserRequest" set request=$1,"updatedOn"=now() where id=$2 and "userUid"=$3 returning id',
        request,
        id,
        owner
      )
      check(result.length === 1, "视频接口已变化")
    }
  }
  console.log("视频创建回执", apply ? "写入" : "预检", changes)
}
async function sync() {
  const version = Number(
    process.argv.find((v) => v.startsWith("--verified-version="))?.split("=")[1]
  )
  const videoOnly = process.argv.includes("--video-only")
  if (!videoOnly)
    check(Number.isSafeInteger(version) && version > 0, "缺少已核实版本")
  const apply = process.argv.includes("--apply")
  await client.connect()
  await query(
    "begin isolation level repeatable read " + (apply ? "" : "read only")
  )
  const global = (
    await query(
      'select variables from "UserEnvironment" where "isGlobal"=true and "userUid"=$1',
      owner
    )
  )[0].variables.variables
  const site = global.find((x) => x.key === "TS_BASE")
  const base = new URL(site.currentValue || site.initialValue)
  check(
    base.hostname === new URL(process.env.VITE_BASE_URL).hostname &&
      base.port === "3000",
    "测试环境不匹配"
  )
  if (videoOnly) {
    await syncVideoReceipts(apply)
    await query(apply ? "commit" : "rollback")
    return
  }
  const entries = await query(
    'select r.id,r.title,r.request,x.value,x.revision from "UserRequest" r join "WorkbenchRequestCases" x on x."requestID"=r.id and x."ownerUid"=r."userUid" where r.title in (\'飞书试发\',\'告警筛选项\') and r."userUid"=$1',
    owner
  )
  check(entries.length === 2, "接口范围变化")
  for (const r of entries) {
    const cases = JSON.parse(decrypt(r.value))
    if (r.title === "告警筛选项") {
      check(
        r.request.endpoint.endsWith("/alert-center/options"),
        "筛选项地址变化"
      )
      const old = r.request.testScript
      r.request.testScript = old.replace(
        '["channels","models","groups","rules"].every(k=>k in d)',
        '["channels","models","reasons"].every(k=>Array.isArray(d[k]))'
      )
      check(r.request.testScript.includes('"reasons"'), "筛选项契约变化")
      if (apply && old !== r.request.testScript)
        await query(
          'update "UserRequest" set request=$1,"updatedOn"=now() where id=$2 and "userUid"=$3',
          r.request,
          r.id,
          owner
        )
      continue
    }
    const pre = cases[0].preRequestScript.split("\n// 核对机器人版本")[0]
    const touched = new Set()
    for (const o of cases) {
      const route =
        o.testScript.match(/const suffix="-(\w+)"/)?.[1] ||
        o.testScript.match(/const route="(\w+)"/)?.[1] ||
        (o.name.includes("管理员收到成功回执") ? "ok" : "")
      if (!route) continue
      check(Object.hasOwn(fields, route) && !touched.has(route), "试发场景变化")
      touched.add(route)
      // 主请求只读配置，先确认目标再由脚本发起一次试发，避免误投真实群。
      o.overrides.method = "GET"
      o.overrides.endpoint = "<<TS_BASE>>/api/option/feishu-alerts"
      o.overrides.body = { mode: "none", text: "", fields: [] }
      o.overrides.headers = []
      o.preRequestScript =
        pre +
        '\n// 核对机器人版本，避免在后置脚本里提前读取收件箱。\nconst known=db.table("lab_feishu_notices_2dfb8f59ff").findOne({kind:"mock-target",scope:"tianshu-feishu"});hopp.request.variables.set("lab_checked_target",JSON.stringify(known??null));'
      o.timeoutMs = Math.max(35000, o.timeoutMs)
      o.testScript =
        "const route=" +
        str(route) +
        ",expected=" +
        str(fields[route]) +
        ",approvedBase=" +
        str(base.origin) +
        ",approvedVersion=" +
        version +
        ";\n" +
        source(deliver)
      CaseSchema.parse(o)
    }
    check(touched.size === 7, "试发用例缺失")
    if (apply) {
      const summary = str(
        cases.map(({ id, name, timeoutMs }) => ({ id, name, timeoutMs }))
      )
      const changed = await query(
        'update "WorkbenchRequestCases" set value=$1,summary=$2,revision=revision+1,"updatedOn"=now() where "requestID"=$3 and "ownerUid"=$4 and revision=$5 returning revision',
        encrypt(str(cases)),
        summary,
        r.id,
        owner,
        r.revision
      )
      check(changed.length === 1, "试发版本冲突")
    }
    console.log(
      "已校验",
      touched.size,
      "条试发及筛选项",
      apply ? "写入" : "预检"
    )
  }
  await query(apply ? "commit" : "rollback")
}
sync()
  .catch(async (e) => {
    await query("rollback").catch(() => {})
    console.error(
      e.issues?.map((x) => x.path) || e.code || e.message.slice(0, 72)
    )
    process.exitCode = 1
  })
  .finally(() => client.end())
