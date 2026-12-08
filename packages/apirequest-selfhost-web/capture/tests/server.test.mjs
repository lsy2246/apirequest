import { test } from "node:test"
import assert from "node:assert/strict"
import { createCaptureAccess } from "../../capture-dist/server.mjs"

const origin = "https://capture.example.test"
const access = createCaptureAccess(origin)
function check({ method = "GET", address = "127.0.0.1", headers = {} } = {}) {
  const response = {
    status: 0,
    writeHead(status) { this.status = status },
    end() {},
  }
  const allowed = access({
    method,
    headers: { host: "capture.example.test", "x-workbench-capture": "1", ...headers },
    socket: { remoteAddress: address },
  }, response)
  return { allowed, status: response.status }
}

test("allows loopback reads and same-origin writes without a cookie", () => {
  assert.deepEqual(check(), { allowed: true, status: 0 })
  assert.deepEqual(check({ method: "POST", headers: { origin } }), { allowed: true, status: 0 })
})

test("rejects nonlocal connections, wrong hosts, and missing or foreign origins on writes", () => {
  for (const input of [
    { address: "192.0.2.1" },
    { headers: { host: "other.example.test" } },
    { headers: { "x-workbench-capture": undefined } },
    { headers: { origin: "https://other.example.test" } },
    { method: "POST" },
    { method: "POST", headers: { origin: "https://other.example.test" } },
  ]) assert.deepEqual(check(input), { allowed: false, status: 403 })
})

test("requires HTTPS for a nonlocal management origin", () => {
  assert.throws(() => createCaptureAccess("http://capture.example.test"))
})
