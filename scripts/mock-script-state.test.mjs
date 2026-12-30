import test, { after } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(
  new URL("../packages/apirequest-backend/package.json", import.meta.url)
)
require("reflect-metadata")
const {
  mockScriptPool,
  resolveMockAction,
} = require("./dist/src/mock-server/mock-actions")
const {
  normalizeIncoming,
  parseMockRules,
} = require("./dist/src/mock-server/mock-engine")
const { MockRuleService } = require("./dist/src/mock-server/mock-rule.service")
after(() => mockScriptPool.close())

const workbenchConfig={findUnique:async()=>null}
const request = normalizeIncoming({
  method: "POST",
  path: "/resources",
  body: {},
})
function script(code) {
  return parseMockRules([
    {
      id: "script-state",
      name: "模拟资源",
      method: "POST",
      path: "/resources",
      enabled: true,
      conditions: [],
      exhausted: "repeat_last",
      steps: [
        {
          action: "script",
          times: 1,
          delayMs: 0,
          headers: {},
          script: {
            code,
            timeoutMs: 1000,
          },
        },
      ],
    },
  ])[0].steps[0]
}

import { tableCommand } from "../packages/apirequest-data/src/tables/engine.js"
import { randomUUID } from "node:crypto"
import { plan } from "./migrate-mock-tables.mjs"

function setup(fields, options = {}) {
  const state = {
    meta: {},
    rows: [],
    changes: [],
    files: [],
    keys: [],
    dirty: new Set(),
  }
  function run(cmd, now = Date.now()) {
    return tableCommand(state, structuredClone(cmd), now, randomUUID)
  }
  run({
    op: "create",
    meta: { name: "测试", code: "videos", fields, history: true, ...options },
  })
  return { state, run }
}
test("任务异步状态、终态、幂等、过期和版本冲突", async () => {
  const { run } = setup([{ name: "state", type: "text", default: "queued" }], {
    ttlHours: 1,
  })
  const create = { op: "insert", data: {}, idempotencyKey: "once" }
  const row = run(create, 100)
  assert.equal(run(create, 200).id, row.id)
  const cmd={op:"update",id:row.id,ifVersion:1,data:{state:"running"}}
  assert.equal(run({op:"findOne"},2000).state,"queued")
  assert.equal(run(cmd,3100).state,"running")
  assert.throws(()=>run(cmd,20000),/版本冲突/)
  assert.equal(run({...cmd,ifVersion:2,data:{state:"succeeded"}},20000).state,"succeeded")
  assert.equal(run({ op: "get", id: row.id }, 3600100), null)
  assert.equal(run({ op: "expire" }, 3600100), 1)
})
test("超过一百次仍可分页读取并恢复完整变更，旧开关不再控制快照",()=>{
  const {run,state}=setup([{name:"name",type:"text"},{name:"assets",type:"file",required:true}],{history:false})
  state.files.push({id:"a"},{id:"b"})
  assert.throws(()=>run({op:"insert",data:{assets:[]}}))
  const row=run({op:"insert",data:{name:"start",assets:"a"}})
  for(let i=1;i<=115;i++)run({op:"update",id:row.id,ifVersion:i,data:{name:String(i),assets:"b"}})
  const history=run({op:"history"})
  assert.equal(history.length,116)
  const page=run({op:"history",offset:114,limit:25})
  assert.equal(page.length,2)
  assert.equal(page[0].before.name,"start")
  assert.deepEqual(page[0].before.assets,"a")
  const restored=run({op:"restore",change:page[0].id,ifVersion:116})
  assert.deepEqual(restored.assets,"a")
  Object.assign(state.meta,{version:1,id:"docs"})
  run({op:"clear",ifVersion:1,id:"docs"})
  const latest=run({op:"history",limit:1})[0]
  assert.equal(latest.action,"clear")
  assert.equal(latest.before.name,"start")
  assert.equal(run({op:"restore",change:latest.id,ifVersion:0}).version,119)
})
test("文件字段只接受单个 ID，记录数不受目录分页影响",()=>{
  const {run,state}=setup([{name:"asset",type:"file"}])
  state.files.push({id:"a"},{id:"b"})
  run({op:"insert",data:{asset:"a"}})
  assert.throws(()=>run({op:"insert",data:{asset:["a","b"]}}),/引用错误/)
  for(let i=0;i<20;i++)run({op:"insertMany",items:Array.from({length:500},()=>({}))})
  assert.equal(run({op:"count"}),10001)
  assert.equal(run({op:"find",offset:10000}).items.length,1)
})
test("现有表超过 16 MiB 和 256 个文件后仍可上传、提交",async()=>{
  const {TableSession}=require("./dist/src/data-tables/service")
  const head={id:"t",version:1,meta:{code:"assets",fields:[{name:"content",type:"text"}]},rows:Array.from({length:300},(_,i)=>({value:{id:String(i),content:"a".repeat(60000)}})),files:Array.from({length:256},(_,i)=>({id:"f"+i,created:new Date()})),changes:[],keys:[]}
  let wrote=0
  const db={workbenchConfig,dataTable:{findUnique:async()=>head},$transaction:async cb=>cb({$queryRaw:async()=>[{version:1}],dataTable:{update:async()=>{}},dataFile:{createMany:async({data})=>{wrote+=data.length}}})}
  const session=new TableSession(db,"owner","owner")
  await session.run({table:"assets",op:"upload",name:"new.txt",mime:"text/plain",base64:"YQ=="})
  await session.commit()
  assert.equal(wrote,1)
})
test("历史恢复为新版本，唯一键、文件和字段校验", () => {
  const { run, state } = setup([
    { name: "number", type: "integer", unique: true },
    { name: "file", type: "file" },
  ])
  const r = run({ op: "insert", data: { number: 3 } })
  assert.throws(() => run({ op: "insert", data: { number: 3 } }), /唯一键/)
  assert.throws(() => run({ op: "insert", data: { file: "missing" } }), /引用/)
  assert.throws(() => run({ op: "insert", data: { version: 1 } }), /系统列/)
  run({ op: "increment", id: r.id, field: "number", by: 7 })
  const restored = run({
    op: "restore",
    change: state.changes[0].id,
    ifVersion: 2,
  })
  assert.equal(restored.number, 3)
  assert.equal(restored.version, 3)
})
test("真实 QuickJS 创建和查询，预览禁写，异常和无效响应不提交", async () => {
  const { run } = setup([{ name: "state", type: "text", default: "queued" }])
  const step = script('return {body: await db.table("videos").insert({})}')
  await assert.rejects(resolveMockAction(step, request, {}), /预览/)
  const r = JSON.parse(
    (await resolveMockAction(step, request, {}, async (c) => run(c))).body
  )
  assert.equal(r.state, "queued")
  const query = script(
    'const v=await db.table("videos").get(request.params.id);return v?{body:v}:{statusCode:404}'
  )
  assert.equal(
    JSON.parse(
      (
        await resolveMockAction(query, request, { id: r.id }, async (c) =>
          run(c)
        )
      ).body
    ).id,
    r.id
  )
  assert.equal(
    (
      await resolveMockAction(query, request, { id: "missing" }, async (c) =>
        run(c)
      )
    ).statusCode,
    404
  )
  const head = {
    id: "table",
    version: 1,
    meta: { code: "videos", fields: [] },
    rows: [],
    keys: [],
    changes: [],
    files: [],
  }
  let commits = 0
  const svc = new MockRuleService({
    workbenchConfig, $queryRaw:async()=>[{total:0,item:null}],
    dataTable: { findUnique: async () => structuredClone(head) },
    $transaction() {
      commits++
    },
  })
  for (const code of [
    'throw Error("failed")',
    "return {statusCode:777}",
    "return {delayMs:-1}",
    "return new Promise(()=>{})",
  ]) {
    await assert.rejects(
      svc.runTableScript(
        "s",
        "owner",
        {
          version: "v",
          rule: { id: "r" },
          hitKey: "r",
          step: script('await db.table("videos").insert({});' + code),
          params: {},
        },
        request
      )
    )
  }
  assert.equal(commits, 0)
})
test("旧规则迁移保留作用域，未知命名空间拒绝转换", () => {
  const server = {
    id: "s",
    name: "服务",
    ruleSet: {
      revision: 3,
      rules: [
        {
          id: "r",
          steps: [
            script(
              "// @mock-state group\nconst s=request.state;return {state:s}"
            ),
          ],
        },
      ],
    },
  }
  const old = [{ key: "@shared:group|batch", state: '{"n":7}' }]
  const p = plan(server, old)
  assert.equal(p.tables[0].rows[0].scope, "batch")
  assert.equal(p.tables[0].rows[0].value.n, 7)
  assert.equal(p.config.revision, 4)
  const bad=structuredClone(server)
  bad.ruleSet.rules[0].steps[0].script.code="// @mock-state invalid.name\nreturn {}"
  assert.throws(()=>plan(bad), /规则 r/)
  assert.throws(() => plan(server, [{ key: "other", state: "{}" }]), /未归属/)
})
test("流量模拟脚本按渠道推进故障并区分缓存命中、局部写入和过期", async () => {
  const { readFileSync } = await import("node:fs")
  function fixture(name) {
    const code = readFileSync(
      new URL("./fixtures/" + name + ".mock.cjs", import.meta.url),
      "utf8"
    )
    const step = script(code)
    const { run } = setup([
      { name: "scope", type: "text" },
      { name: "kind", type: "text" },
      { name: "value", type: "json" },
    ])
    return (channel, content) =>
      resolveMockAction(
        step,
        {
          ...request,
          headers: { "x-mock-channel-id": channel },
          body: { model: "qwen-turbo", messages: [{ content }] },
        },
        {},
        async (c) => run(c)
      )
  }
  const phases = fixture("channel-phases")
  for (const [status, phase] of [
    [200, "fast"],
    [200, "slow"],
    [503, "busy"],
    [200, "recover"],
    [200, "normal"],
    [200, "normal"],
  ]) {
    const r = await phases("406", "ts-drill-perf-1000")
    assert.equal(r.statusCode, status)
    assert.equal(r.headers["x-mock-phase"], phase)
  }
  assert.equal((await phases("407", "ts-drill-perf-1000")).delayMs, 100)
  const cache = fixture("cache-lifecycle")
  for (const [channel, suffix, offset, expected] of [
    ["a", "a", 0, 0],
    ["a", "a", 0, 1024],
    ["a", "b", 0, 768],
    ["b", "b", 0, 0],
    ["a", "b", 1801, 0],
  ]) {
    const r = await cache(
      channel === "a" ? "406" : "407",
      "TS_LAB:batch:" + suffix + ":" + offset
    )
    const d = JSON.parse(r.body).usage.prompt_tokens_details
    assert.equal(d.cached_tokens, expected)
    assert.equal(d.cache_write_tokens, 1024 - expected)
  }
})

test("调整规则名称保留脚本进度，改变脚本仍清除进度", async () => {
  const original = {
    id: "rename-progress",
    name: "原名称",
    method: "POST",
    path: "/state",
    enabled: true,
    conditions: [],
    exhausted: "repeat_last",
    steps: [script("return {body:1}")],
  }
  const tx = {
    $queryRaw: async () => [{ ruleSet: { revision: 1, rules: [original] } }],
    mockRuntime: {
      findMany: async () => [
        { key: original.id, kind: "hit", hits: 3n, state: '{"count":3}' },
      ],
    },
    $executeRaw: async () => 0,
    mockServer: { update: async () => ({ id: "server" }) },
  }
  const service = new MockRuleService({ $transaction: (fn) => fn(tx) })
  const renamed = { ...original, name: "新名称" }
  const saved = await service.save("server", "owner", {
    revision: 1,
    rules: [renamed],
  })
  assert.equal(saved.hits[original.id], 3)
  const changed = await service.save("server", "owner", {
    revision: 1,
    rules: [{ ...renamed, steps: [script("return {body:2}")] }],
  })
  assert.equal(changed.hits[original.id], undefined)
})
test("预先冻结压测正文，分片不重叠，顺序循环", () => {
  const { freezeLoadBodies } = require("@apirequest/data")
  const bodies = ["1", "2", "3", "4"]
  const one = freezeLoadBodies({ bodies, mode: "partition", part: 1, parts: 2 })
  const two = freezeLoadBodies({ bodies, mode: "partition", part: 2, parts: 2 })
  bodies[0] = "changed"
  assert.deepEqual([one(), one(), one()], ["1", "3", "1"])
  assert.deepEqual([two(), two()], ["2", "4"])
})
test("目录保留空节点，移动子树时禁止循环和覆盖",()=>{
 const state={tables:[{code:"t",folder:"天枢/视频"}],folders:["收件箱"]}
 const cmd=(from,to)=>tableCommand(state,{op:"folder",from,to},0,randomUUID)
 assert.deepEqual(tableCommand(state,{op:"catalog"},0,randomUUID).folders,["收件箱","天枢","天枢/视频"])
 assert.deepEqual(cmd("天枢","上游").moved,[{code:"t",folder:"上游/视频"}])
 assert.throws(()=>cmd("天枢","天枢/视频/内层"))
 assert.throws(()=>cmd("天枢","收件箱"))
 assert.throws(()=>cmd("天枢/视频",""))
 assert.deepEqual(cmd("收件箱","").folders,["天枢","天枢/视频"])
 assert.ok(cmd("","天枢/新目录").folders.includes("天枢/新目录"))
})
test("读取表不改任务状态，清空需要表版本",()=>{
 const {run,state}=setup([{name:"state",type:"text",default:"queued"}],{task:true})
 run({op:"insert",data:{}},1000)
 assert.equal(run({op:"findOne"},19000).state,"queued")
 assert.equal(state.changes.length,1)
 Object.assign(state.meta,{id:"t",version:2})
 assert.throws(()=>run({op:"clear",id:"t",ifVersion:1}),/版本冲突/)
 assert.equal(run({op:"clear",id:"t",ifVersion:2}),1)
 assert.equal(run({op:"count"}),0)
})
test("引用按请求复用同一行，支持筛选、环境变量和顺序循环",async()=>{
 const {resolveDataVariables,encodeDataWhere}=require("@apirequest/data")
 const {run}=setup([{name:"name",type:"text"},{name:"num",type:"integer"}])
 run({op:"insert",data:{name:"天枢",num:1}},10)
 run({op:"insert",data:{name:"司辰",num:2}},20)
 const input={endpoint:"<<db.videos.random.name>>/<<db.videos.random.num>>",headers:[{value:"<<alias>>"}],body:{body:"<<db.videos.next.num>>"}}
 const alias="<<db.videos."+encodeDataWhere("name","司辰")+".num>>"
 const call=()=>resolveDataVariables(input,[{key:"alias",currentValue:alias}],async c=>run(c))
 for(const num of ["1","2","1"]){
   const vars=Object.fromEntries((await call()).map(v=>[v.key,v.currentValue]))
   assert.equal(vars.alias,"2")
   assert.equal(vars["db.videos.next.num"],num)
   assert.equal(vars["db.videos.random.num"],vars["db.videos.random.name"]==="天枢"?"1":"2")
 }
 await assert.rejects(resolveDataVariables({endpoint:"<<db.videos.first.unknown>>"},[],async c=>run(c)))
})
test("接口前后置沙盒只能由执行器提交，脚本异常时丢弃数据", async () => {
  const { getDefaultRESTRequest } = require("@apirequest/data")
  const {
    executeScriptInWorker,
    scriptPool,
  } = require("./dist/src/workbench-mcp/script-execution")
  const seen = []
  try {
    for (const stage of ["before", "after", "before"]) {
      const throws = seen.length === 4
      const result = await executeScriptInWorker(
        {
          stage,
          request: getDefaultRESTRequest(),
          envs: { global: [], selected: [] },
          cookies: null,
          response: {
            body: "{}",
            headers: [],
            status: 200,
            statusText: "OK",
            responseTime: 1,
          },
          script:
            'const r=await db.table("videos").get("r");if(r.id!=="hello")throw Error("missing");' +
            (throws ? 'throw Error("abort")' : ""),
        },
        AbortSignal.timeout(10000),
        1,
        async (c) => {
          seen.push(c)
          return { id: "hello" }
        }
      )
      assert.equal(result._tag, throws ? "Left" : "Right")
    }
    assert.deepEqual(
      seen.filter((c) => !c.raw).map((c) => c.finish),
      [true, true, false]
    )
  } finally {
    scriptPool.close()
  }
})
test("表的工作区边界、并发版本和跨表回滚", async () => {
  const { TableSession } = require("./dist/src/data-tables/service")
  const head = {
    id: "t",
    version: 1,
    meta: {
      code: "videos",
      fields: [],
    },
    rows: [],
    keys: [],
    changes: [],
    files: [],
  }
  const db = {
    workbenchConfig, $queryRaw:async()=>[{total:0,item:null}],
    dataTable: { findUnique: async () => structuredClone(head) },
    $transaction: async (fn) =>
      fn({ $queryRaw: async () => [{ version: head.version }] }),
  }
  for(const caller of ["mock:s:other","request:workspace","request:automation","mcp"]){
    const session=new TableSession(db,"user",caller)
    assert.equal((await session.run({table:"videos",op:"find"})).total,0)
    await assert.rejects(session.run({table:"videos",op:"clear"}))
  }
  const missing=new TableSession({workbenchConfig,dataTable:{findUnique:async args=>{assert.equal(args.where.owner_code.owner,"other");return null}}},"other","request:workspace")
  await assert.rejects(missing.run({table:"videos",op:"find"}),/未授权/)
  const writer = new TableSession(db, "user", "mock:s:r")
  await writer.run({ table: "videos", op: "insert", data: {} })
  head.version++
  await assert.rejects(writer.commit(), /版本冲突/)
  const failed = new TableSession(db, "user", "mock:s:r")
  await failed.run({ table: "videos", op: "insert", data: {} })
  await assert.rejects(failed.run({ table: "other", op: "schema" }))
  await assert.rejects(failed.commit(), /撤销/)
})
test("文件随工作区共享，脚本可引用本次暂存的上传，不允许跨表读取",async()=>{
  const {TableSession}=require("./dist/src/data-tables/service")
  const table={id:"t",version:1,meta:{code:"assets",fields:[{name:"asset",type:"file"}]},rows:[],keys:[],changes:[],files:[]}
  const db={workbenchConfig,$queryRaw:async()=>[],dataTable:{findUnique:async()=>structuredClone(table)},dataFile:{findUnique:async()=>null}}
  const step=script('const files=db.file("assets");const f=await files.upload({name:"example.txt",mime:"text/plain",base64:"b2s="});const row=await db.table("assets").insert({asset:f.id});return {body:await files.get(row.asset)}')
  const call=()=>{
    const session=new TableSession(db,"user","mock:s:r")
    return resolveMockAction(step,request,{},c=>session.run(c))
  }
  assert.equal(JSON.parse((await call()).body).base64,"b2s=")
  const other=new TableSession(db,"user","mock:s:r")
  await assert.rejects(other.run({table:"assets",op:"download",id:"other-file"}),/Not Found/)
})

test("大表结构、长保留期、大批量和实际 UTF-8 字节限制", () => {
  const fields = Array.from({length:65}, (_,i)=>({name:"f"+i,type:"text"}))
  const state={meta:{},rows:[],keys:[],changes:[],dirty:new Set(),recordMiB:1}
  const run=c=>tableCommand(state,c,Date.now(),randomUUID)
  run({op:"create",meta:{fields,code:"large",name:"测试表",ttlHours:100000}})
  assert.equal(run({op:"insertMany",items:Array.from({length:501},()=>({}))}).length,501)
  run({op:"insert",data:{f0:"字".repeat(70000)}})
  assert.throws(()=>run({op:"insert",data:{f0:"字".repeat(360000)}}),/单条记录/)
  const catalog={tables:[],folders:Array.from({length:1000},(_,i)=>"f"+i)}
  assert.equal(tableCommand(catalog,{op:"folder",to:"更多"},0,randomUUID).folders.length,1001)
})

test("脚本可操作九张表并上传十一个文件，累计额度和调用次数仍生效",async()=>{
  const {TableSession}=require("./dist/src/data-tables/service")
  const db={workbenchConfig:{findUnique:async()=>({value:JSON.stringify({scriptCalls:12,scriptUploadMiB:1})})},
    dataTable:{findUnique:async({where:{owner_code:{code}}})=>({id:code,meta:{code,fields:[]},keys:[],changes:[]})}}
  const session=()=>new TableSession(db,"user","mock:verify")
  const a=session(),b=session()
  const file=(table,size)=>({op:"upload",name:"a",mime:"",base64:Buffer.alloc(size).toString("base64"),table})
  for(let i=0;i<9;i++)await a.run(file("t"+i,1))
  for(let i=0;i<11;i++)await b.run(file("t",1))
  await b.run(file("t",1))
  await assert.rejects(b.run(file("t",1)),/调用限制/)
  await a.run(file("t",700000))
  await assert.rejects(a.run(file("t",500000)),/累计上传/)
  await assert.rejects(a.commit(),/撤销/)
})

test("大文件在 Mock 沙盒往返超过旧通信缓冲区",async()=>{
  const {TableSession}=require("./dist/src/data-tables/service")
  const db={workbenchConfig,dataTable:{findUnique:async()=>({id:"t",meta:{code:"assets",fields:[]},keys:[],changes:[]})}}
  const s=new TableSession(db,"user","mock:test")
  const step=script('const f=db.file("assets");const x=f.upload({name:"f",mime:"",base64:"YWFh".repeat(280000)}); return {body:String(f.get(x.id).base64.length)}')
  assert.equal((await resolveMockAction(step,request,{},c=>s.run(c))).body,"1120000")
})

test("两端 MCP 数据表权限、依赖检查和精确小数边界",()=>{
 const {tableDependencies,decimalKey,workbenchActions,parseWorkbenchAction}=require("@apirequest/data")
 for(const platform of ["web","desktop"]){
  const read=[{resource:"tables",access:"read"}]
  assert.deepEqual(workbenchActions(read,platform).filter(x=>x.resource==="tables").map(x=>x.action),["tables.query"])
  assert.throws(()=>parseWorkbenchAction({action:"tables.mutate",params:{table:"t",op:"delete",data:{}}},read,platform))
  assert.throws(()=>parseWorkbenchAction({action:"tables.query",params:{table:"t",op:"clear"}},read,platform))
 }
 const [plan]=tableDependencies([{kind:"mock",dependencies:[],data:{steps:[{code:"db.table('videos'); db.file(\"images\")"}],body:"<<db.invoices.first.price>>"}}])
 assert.deepEqual(plan.dependencies,["table:videos","table:images","table:invoices"])
 const sorted=["-100","-10","-1.21","-1.2","-0.01","0","0.01","1","1.1","2","10","9007199254740993"]
 assert.deepEqual(sorted.map(decimalKey),sorted.map(decimalKey).sort())
 assert.equal(decimalKey("-0.000"),decimalKey("0"))
 assert.equal(decimalKey("1.10"),decimalKey("1.1"))
})
test("压测正文先按全部分片的 UTF-8 字节校验",()=>{
 const {freezeLoadBodies}=require("@apirequest/data")
 const body=JSON.stringify("中".repeat(200000))
 assert.throws(()=>freezeLoadBodies({bodies:[body,body],mode:"partition",parts:2,part:1}),/合计/)
})
