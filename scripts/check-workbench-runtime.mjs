// Check the built worker in a separate process, without a database or a saved plan.
import assert from "node:assert/strict"
import { once } from "node:events"
import { existsSync, realpathSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"


if (!process.argv[2]) throw new Error("Usage: node check-workbench-runtime.mjs <built-backend>")
const dist = join(realpathSync(process.argv[2]), "dist")
const entry = join(dist, "src/workbench-mcp/automation.worker.js")
const app = createRequire(join(dist, "src/main.js"))
const automation = createRequire(entry)
const script = createRequire(join(dist, "src/workbench-mcp/script-execution.worker.js"))
const data = app.resolve("@apirequest/data")
const runner = automation.resolve("@apirequest/runner")
const fromRunner = createRequire(runner)
const sandbox = fromRunner.resolve("@apirequest/js-sandbox/node")
console.log({ data, runner, runnerData: fromRunner.resolve("@apirequest/data"), sandbox })
assert.equal(script.resolve("@apirequest/runner"), runner)
assert.equal(fromRunner.resolve("@apirequest/data"), data, "Worker and backend resolve different data packages")
const scope = join(dist, "node_modules/@apirequest")
if (existsSync(scope)) {
  for (const [name, file] of Object.entries({ data, runner, "js-sandbox": sandbox }))
    assert.equal(dirname(dirname(realpathSync(file))), join(scope, name), name + " is outside this release")
}
// The backend requires CJS, but the runner imports ESM. Verify the actual
// re-export, not just the version label or a hypothetical require() lookup.
const esm = await import(pathToFileURL(join(dirname(data), "apirequest-data.js")))
assert.equal(automation("@apirequest/runner").setRunnerCapacity, esm.setWorkbenchCapacity)
const { getDefaultRESTRequest, newRequestCase, capacityDefaults, getAutomationConfig } = app("@apirequest/data")
let requests = 0
const server = createServer((_req, res) => {
  requests++
  res.writeHead(200, { "content-type": "text/event-stream" })
  res.write('id: 1\nevent: token\ndata: {"text":')
  res.end('"你好"}\n\ndata: [DONE]\n\n')
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
const { WorkerPool } = app("./capacity/worker-pool.js")
const pool = new WorkerPool(entry, { execArgv: [] })
try {
  const endpoint = `http://127.0.0.1:${server.address().port}/events`
  const request = { ...getDefaultRESTRequest(), id: "source", name: "本地事件流", endpoint }
  const entryCase = newRequestCase()
  entryCase.name = "校验事件顺序和结束标记"
  entryCase.assertions = [
    ["length", "2"], ["[0].event", "token"], ["[0].json.text", "你好"], ["[1].data", "[DONE]"],
    ["[1].event", "token"], // Deliberately wrong: the second event has the default type.
  ].map(([path, expected]) => ({ id: path, target: "sse", path, operator: "eq", expected }))
  const config = getAutomationConfig({ requestCases: { source: [entryCase] }, executeScripts: false })
  const run = () => pool.run({
    capacity: capacityDefaults,
    collection: { id: "root", name: "本地校验", folders: [], requests: [request] },
    envs: { selected: [], global: [] },
    config,
  }, AbortSignal.timeout(15_000), (port) => {
    port.on("message", ({ progress }) => {
      if (progress) port.postMessage({ action: "ack" })
    })
  })
  await run()
  const result = await run()
  assert.equal(requests, 2)
  assert.equal(result.summary.completed, 1)
  assert.equal(result.automation.passedTests, 4)
  assert.equal(result.automation.failedTests, 1)
  assert.deepEqual(
    result.steps[0].assertions.filter((test) => test.failed).map((test) => test.descriptor),
    ["sse [1].event eq"]
  )
  console.log("Worker SSE check passed: four matches and one intentional mismatch")
} finally {
  await pool.close()
  server.close()
  server.closeAllConnections()
}
