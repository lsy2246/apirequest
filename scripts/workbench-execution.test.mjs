import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { createRequire } from "node:module"
import { setTimeout as wait } from "node:timers/promises"

const require = createRequire(new URL("../packages/apirequest-backend/package.json", import.meta.url))
require("reflect-metadata")
const { WorkbenchExecutor } = require("./dist/src/workbench-mcp/workbench-executor")
const {
  readWorkbenchChunk,
  capacityDefaults,
  getDefaultRESTRequest,
  parseWorkbenchAction,
  actionToolInput,
} = require("@apirequest/data")
const config = { get: (key) => (key.startsWith("VITE_") ? "http://127.0.0.1:8000" : undefined) }
const executor = new WorkbenchExecutor(null, null, null, null, null, null, config, null, null, null, {
  current: { ...capacityDefaults, relayBodyMiB: 1 },
})
const api = (input, uid = "owner") => {
  const { call, target } = parseWorkbenchAction(input, [{ resource: "request", access: "execute" }], "web")
  return executor.execute(uid, call, target === "session")
}
const task = async (taskId) => {
  for (let i = 0; i < 300; i++) {
    const job = await api(actionToolInput("workbench_task", { taskId }))
    if (job.status !== "running") return job
    await wait(40)
  }
  throw Error("Request never completed")
}
test("executes raw requests through the production worker, preserves secrets and can abort a live connection", async (t) => {
  const server = createServer((req, res) => {
    if (req.url === "/large") return res.end(Buffer.alloc(1024 * 1024 + 1, 65))
    if (req.url === "/slow") return
    res.setHeader("X-Auth", req.headers.authorization || "missing")
    res.end(Buffer.from([0, 255, 1, 128]))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const run = (path, testScript = "", envs) =>
    api({
      action: "request.run",
      params: {
        draft: {
          ...getDefaultRESTRequest(),
          endpoint: "http://127.0.0.1:" + server.address().port + path,
          headers: [
            {
              key: "Authorization",
              active: true,
              value: envs ? "Bearer <<login>>" : "Bearer <<access>>",
              description: "",
            },
          ],
          testScript,
          preRequestScript: 'console.log("visible-log")',
        },
        envs: envs ?? {
          global: [],
          selected: [{ key: "access", secret: true, currentValue: "raw-secret", initialValue: "other" }],
        },
      },
    })
  const { taskId } = await run("/", "hopp.env.set('login','background-only')")
  const job = await task(taskId)
  assert.equal(job.status, "completed", JSON.stringify(job))
  assert.equal(job.result.status, 200)
  assert.equal(job.result.envs.selected.find((v) => v.key === "login")?.currentValue, "background-only")
  assert.equal(job.result.headers.find((h) => h.key === "x-auth").value, "Bearer raw-secret")
  assert.equal(job.result.body, "AP8BgA==")
  assert.match(JSON.stringify(job.result.consoleEntries), /visible-log/)
  await assert.rejects(api(actionToolInput("workbench_task", { taskId }), "another"), /Unknown/)
  const chained = await task((await run("/", "", job.result.envs)).taskId)
  assert.equal(chained.status, "completed")
  assert.equal(chained.result.headers.find((h) => h.key === "x-auth").value, "Bearer background-only")
  const large = await task((await run("/large")).taskId)
  assert.equal(large.status, "completed")
  assert.equal(Buffer.from(large.result.body, "base64").length, 1024 * 1024 + 1)
  const broken = await run("/", 'throw new Error("post-script-failure")')
  const failed = await task(broken.taskId)
  assert.equal(failed.status, "failed")
  assert.match(failed.result.tests.left, /post-script-failure/)
  assert.equal(failed.result.body, "AP8BgA==")
  const incoming = once(server, "request", { signal: AbortSignal.timeout(12000) })
  const slow = await run("/slow")
  const [req] = await incoming
  const closed = once(req.socket, "close", { signal: AbortSignal.timeout(4000) })
  const cancel = await api(actionToolInput("workbench_cancel", { taskId: slow.taskId }))
  assert.equal(cancel.status, "cancelled")
  await closed
  assert.equal((await task(slow.taskId)).status, "cancelled")
})

test("reads arbitrary JSON including binary content and Unicode by revision", async () => {
  const value = { secret: "🔒原文", binary: "AP8BgA==".repeat(1024) }
  const read = async () => value
  let offset = 0,
    revision,
    all = ""
  do {
    const part = await readWorkbenchChunk({ chunk: { offset, limit: 211, revision } }, read)
    revision = part.revision
    offset = part.nextOffset
    all += part.json
  } while (offset !== null)
  assert.deepEqual(JSON.parse(all), value)
  value.secret = "changed"
  await assert.rejects(readWorkbenchChunk({ chunk: { offset: 211, limit: 211, revision } }, read), /changed/)
})

test("a saved load plan freezes the owned request, collection headers and environment through the worker", async () => {
  const plan = { name: "Checkout", requestID: "order", environmentID: "staging",
    config: { mode: "requests", concurrency: 1, requests: 2, durationSeconds: 1, timeoutMs: 500 } }
  const rows = {
    load_test: { saved: plan },
    request: { order: { type: "REST", collectionID: "folder", request: {
      ...getDefaultRESTRequest(), endpoint: "http://127.0.0.1:3188/<<path>>",
      preRequestScript: 'throw Error("load plans never run scripts")',
    } } },
    environment: { staging: { variables: [{ key: "path", secret: false, initialValue: "old", currentValue: "orders" }] } },
    collection: { folder: { data: { headers: [{ active: true, key: "X-Plan", value: "test", description: "" }] } } },
  }
  const domain = { async get(kind, id, uid) {
    assert.equal(uid, "owner")
    if (!rows[kind]?.[id]) throw Error("not found")
    return rows[kind][id]
  } }
  let started
  const load = { start: async (uid, params) => { started = params; return { id: "load:" + params.id } } }
  const service = new WorkbenchExecutor(null, load, null, null, null, null, config, null, null, null,
    { current: capacityDefaults }, null, null, domain, { userEnvironment: { findFirst: async () => null } })
  const grants = ["request", "collection", "load_test", "environment"].map(resource => ({ resource, access: "full" }))
  const input = { action: "load_test.run", params: { planId: "saved" } }
  const { call } = parseWorkbenchAction(input, grants, "web")
  assert.throws(() => parseWorkbenchAction(input, grants.slice(1), "web"), /unauthorized/)
  const receipt = await service.execute("owner", call, false)
  assert.match(receipt.taskId, /^load:/)
  assert.equal(started.name, plan.name)
  assert.deepEqual(started.config, plan.config)
  assert.equal(started.request.url, "http://127.0.0.1:3188/orders")
  assert.equal(new Headers(started.request.headers).get("x-plan"), "test")
  delete rows.environment.staging
  await assert.rejects(service.execute("owner", call, false), /not found/)
})

test("mock assertions page through full request logs, observe late writes and require both grants", async () => {
  const rows = Array.from({ length: 55 }, (_, i) => ({
    id: String(i), requestMethod: "POST", requestPath: "/callback",
    requestHeaders: { "x-batch-id": "a", "x-mode": "json" }, requestQuery: { id: "7" },
    mockMatch: { ruleID: "rule", taskId: "job" }, requestBody: JSON.stringify({ nested: { ok: i === 54, extra: 42 } }),
  }))
  const mock = { fullLogs: async (id, uid, skip, take) => {
    assert.equal(id, "mock")
    assert.equal(uid, "owner")
    return rows.slice(skip, skip + take)
  } }
  const service = new WorkbenchExecutor(null, null, null, null, null, null, config, mock)
  const grants = ["mock", "mock_log"].map(resource => ({ resource, access: "read" }))
  const params = { id: "mock", count: 1, ruleId: "rule", taskId: "job", batchId: "a", method: "post", path: "/callback",
    headers: { "X-Mode": "json" }, query: { id: "7" }, body: { nested: { ok: true } }, waitMs: 0 }
  const check = (patch) => service.execute("owner", parseWorkbenchAction({ action: "mock.assert", params: { ...params, ...patch } }, grants, "web").call, false)
  assert.throws(() => parseWorkbenchAction({ action: "mock.assert", params }, grants.slice(0, 1), "desktop"), /unauthorized/)
  assert.deepEqual(await check({}), { passed: true, actual: 1, expected: 1, sample: ["54"] })
  assert.equal((await check({ batchId: "b", count: 0 })).passed, true)
  assert.equal((await check({ body: { nested: { ok: false } } })).actual, 54)
  setTimeout(() => rows.unshift({ ...rows[54], id: "late", requestHeaders: { "x-batch-id": "b", "x-mode": "json" } }), 10)
  assert.equal((await check({ batchId: "b", count: 0, waitMs: 120 })).passed, false)
})

test("report comparison pairs reordered cases and the export strips recovery data and environment values", async () => {
  const step = (caseID, passed) => ({ name: caseID, sourceRequest: { id: "request", caseID }, passed })
  const make = (id, steps) => ({ id, steps, summary: { failed: 1, completed: steps.length, elapsedMs: 35 },
    recovery: { key: "private" }, envDiff: { currentValue: "secret" } })
  const reports = { a: make("a", [step("x",true),step("y",false),step("z",true)]),
    b: make("b", [step("y",true),step("x",false),step("new",true)]) }
  const service = new WorkbenchExecutor({ mcpReports: async (uid, offset, limit, id) => {
    assert.equal(uid, "owner")
    return { items: reports[id] ? [reports[id]] : [] }
  } })
  const run = (verb, params) => service.execute("owner", parseWorkbenchAction({
    action: "automation_report." + verb, params,
  }, [{ resource: "automation_report", access: "read" }], "web").call, false)
  const diff = await run("compare", { baseId: "a", id: "b" })
  assert.deepEqual(diff.changes.map(s => s.kind), ["regressed", "fixed", "removed", "added"])
  const file = await run("export", { id: "b" })
  assert.equal(JSON.parse(file.json).steps.length, 3)
  assert.doesNotMatch(file.json, /private|secret/)
  assert.equal(reports.b.envDiff.currentValue, "secret")
  await assert.rejects(run("export", { id: "absent" }), /not found/)
})
