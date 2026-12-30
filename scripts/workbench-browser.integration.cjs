// Run only with the isolated Web build and loopback fixtures.
if (process.env.MCP_TEST_BACKEND !== "http://127.0.0.1:3171")
  throw Error("Set MCP_TEST_BACKEND to the isolated local backend on port 3171")
const { chromium } = require("playwright")
const assert = require("node:assert/strict")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const url = "http://127.0.0.1:3171/v1/workbench-mcp/"
let server, tokenId, browser, policy, sequence = 0
async function api(path, body) {
  const response = await fetch(url + path, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: "http://127.0.0.1:3000",
      "Content-Type": "application/json",
      "X-Workbench-Local": "1",
    },
    body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw Error(path + " " + response.status + " " + JSON.stringify(result))
  return result
}
async function tool(name, args) {
  const batch = !["workbench_state", "workbench_actions", "workbench_help"].includes(name)
  const response = await fetch(server.url, {
    method: "POST", redirect: "error",
    headers: { ...server.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++sequence, method: "tools/call", params: { name, arguments: batch ? {items:[args]} : args } }),
  })
  if (!response.ok) throw Error(name + " HTTP " + response.status)
  const { result, error } = await response.json()
  if (error || result.isError) throw Error(error?.message ?? result.content[0].text)
  const data = JSON.parse(result.content[0].text)
  if (!batch) return data
  const [item] = data.results
  if (!item.success) throw Error(item.error)
  return item.data
}
const run = async (action, params = {}) => {
  const response = await tool("workbench_execute", { action, params })
  if (response.status === "failed" || response.status === "pending")
    throw Error(action + " " + response.status + " " + response.error)
  return response.status === "applied" ? response.result : response
}
const poll = async (fn) => {
  for (let i = 0; i < 100; i++) {
    const r = await fn()
    if (r) return r
    await sleep(100)
  }
  throw Error("timeout")
}
;(async () => {
  policy = (await api("state")).approvalRequired
  const grant = await api("tokens", {
    name: "isolated-browser",
    permissions: ["request", "workspace", "environment", "websocket", "collection", "preferences"].map(
      (resource) => ({ resource, access: "full" })
    ),
  })
  tokenId = grant.token.id
  server = grant.mcpServers.apirequest
  assert.equal(server.url, process.env.MCP_TEST_BACKEND + "/mcp")
  await api("approval-policy", { required: false })
  browser = await chromium.launch({ channel: "chrome", headless: true })
  const page = await browser.newPage({ serviceWorkers: "block" })
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url())
    return ["127.0.0.1", "localhost", ""].includes(u.hostname) ? route.continue() : route.abort()
  })
  page.on("pageerror", (e) => console.error("page error", e.message))
  page.on("response", (r) => {
    if (r.status() >= 400) console.log(r.status(), r.url().split("?")[0])
  })
  await page.goto("http://127.0.0.1:3000/", { waitUntil: "domcontentloaded" })
  const info = await poll(() =>
    tool("workbench_state", {}).catch((e) => {
      if (!String(e).includes("not connected")) throw e
    })
  )
  console.log("state", info.tabs.length)
  const opened = await run("tab.open")
  const updated = await run("tab.update", {
    tabId: opened.tabId,
    revision: opened.revision,
    data: { name: "MCP-local-current", endpoint: "http://127.0.0.1:3188/api/echo" },
  })
  assert.equal(updated.request.name, "MCP-local-current")
  await page.getByText("MCP-local-current", { exact: true }).first().waitFor({ timeout: 6000 })
  const completed = async ({ taskId }) => {
    const task = await poll(async () => {
      const job = await tool("workbench_task", { taskId })
      return job.status !== "running" && job
    })
    assert.equal(task.status, "completed", task.error)
    return task.result
  }
  const execute = async () => (await completed(await run("request.send"))).response
  assert.equal(JSON.parse((await execute()).body.text).path, "/api/echo")
  assert.equal((await run("tab.get")).tabId, opened.tabId)
  const ws = await run("websocket.connect", { url: "ws://127.0.0.1:3188" })
  await poll(async () => (await run("websocket.messages", { id: ws.id })).status === "CONNECTED")
  await run("websocket.send", { id: ws.id, message: "round-trip" })
  await poll(async () =>
    (await run("websocket.messages", { id: ws.id })).events.some(
      (e) => e.type === "MESSAGE_RECEIVED" && e.message.includes("round-trip")
    )
  )
  await run("websocket.disconnect", { id: ws.id })
  console.log("websocket echo passed")
  const gql = await run("tab.open", { protocol: "graphql" })
  await run("tab.update", {
    revision: gql.revision,
    data: { url: "http://127.0.0.1:3188/graphql", query: "{hello}", variables: "{}" },
  })
  const schema = await run("graphql.schema")
  assert.match(schema.schema, /hello/)
  const reply = await execute()
  assert.match(JSON.stringify(reply), /GraphQL 本地验证成功/)
  assert.match(JSON.stringify(await run("response.get")), /GraphQL 本地验证成功/)
  console.log("GraphQL schema and response passed")
  const background = async (draft, envs) => completed(await run("request.run", { draft, envs }))
  const login = await background(
    {
      ...updated.request,
      endpoint: "http://127.0.0.1:3188/login",
      testScript: "hopp.env.set('localLogin',hopp.response.body.asJSON().token)",
    },
    { global: [], selected: [] }
  )
  assert.equal(login.envs.selected.find((v) => v.key === "localLogin")?.currentValue, "fixture-token")
  const next = await background(
    {
      ...updated.request,
      endpoint: "http://127.0.0.1:3188/authorized",
      headers: [{ key: "Authorization", value: "Bearer <<localLogin>>", description: "", active: true }],
    },
    login.envs
  )
  assert.equal(JSON.parse(Buffer.from(next.body, "base64").toString()).authorized, true)
  assert.equal((await run("tab.get")).tabId, gql.tabId)
  assert.doesNotMatch(JSON.stringify(await run("environment.current")), /fixture-token/)
  console.log("login, isolated script variable and authenticated HTTP passed")
  await run("tab.select", { tabId: opened.tabId })
  const base64 = Buffer.alloc(150000, 0xff).toString("base64")
  const body = {
    contentType: "application/octet-stream",
    body: { name: "test.bin", type: "application/octet-stream", base64 },
  }
  await run("tab.update", { revision: (await run("tab.get")).revision, data: { body } })
  let json = "",
    offset = 0,
    revision
  do {
    const chunk = await tool("workbench_execute", {
      action: "tab.get",
      params: {},
      chunk: { offset, limit: 48000, revision },
    })
    json += chunk.json
    revision = chunk.revision
    offset = chunk.nextOffset
  } while (offset !== null)
  assert.equal(JSON.parse(json).request.body.body.base64, base64)
  console.log("file and chunked read passed")
})()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    await browser?.close()
    if (tokenId) {
      try {
        await api("approval-policy", { required: policy })
      } finally {
        await api("tokens/" + tokenId + "/delete", {})
      }
    }
  })
