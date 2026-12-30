import { isBatchTool } from "@apirequest/data"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const fixture = vi.hoisted(() => ({
  storage: new Map<string, unknown>(),
  records: new Map<string, Record<string, unknown>>(),
  tokens: [] as { id: string; name: string; permissions: { resource: string; access: string }[] }[],
  replies: new Map<string, (value: unknown) => void>(),
  listener: undefined as
    | undefined
    | ((event: {
        payload: { id: string; name: string; args: Record<string, unknown>; tokenId?: string }
      }) => void),
  apply: vi.fn(),
  mockRuleAPI: vi.fn(),
  capture: vi.fn(),
  notification: vi.fn(),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, payload: any) => {
    if (command === "workbench_store" && payload.action.key === "publication-revision.test")
      return [{ kind: "request", id: "one", name: "查询订单", fields: { 请求: "GET /orders" } }]
    if (command === "workbench_documentation_url")
      return `http://127.0.0.1:4321/docs/${payload.id}`
    if (command === "workbench_notification")
      return fixture.notification(payload)
    if (command === "workbench_mcp_reply")
      fixture.replies.get(payload.id)?.(payload)
    if (command === "workbench_mcp_access") {
      if (payload?.update) {
        const token = fixture.tokens.find(({ id }) => id === payload.update.id)
        if (!token) throw new Error("Token not found")
        token.permissions = payload.update.permissions
        return { token: structuredClone(token) }
      }
      if (payload?.delete) fixture.tokens = fixture.tokens.filter(({ id }) => id !== payload.delete)
      return { enabled: fixture.tokens.length > 0, tokens: structuredClone(fixture.tokens) }
    }
  }),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name, callback) => {
    fixture.listener = callback
    return () => {}
  }),
}))
vi.mock("~/services/workbench-realtime.service", () => ({
  notifyWorkbenchChange: vi.fn(),
}))
vi.mock("../mockServer/rules", () => ({ mockRuleAPI: fixture.mockRuleAPI }))
vi.mock("../workbench-capture", () => ({ captureWorkbenchAPI: fixture.capture }))
vi.mock("../native-workbench-history", () => ({ nativeHistory: vi.fn() }))
vi.mock("~/composables/workbenchReports", () => ({ useWorkbenchReports: vi.fn() }))
vi.mock("~/composables/workbenchRequestCases", () => ({ useWorkbenchRequestCases: vi.fn() }))
vi.mock("~/newstore/settings", () => ({ bulkApplySettings: vi.fn(), settingsStore: { value: {} } }))
vi.mock("../native-workbench-config", async () => {
  const { z } = await import("zod")
  return {
    domains: z.enum([
      "collection",
      "request",
      "environment",
      "documentation",
      "mock",
      "automation",
      "load_test",
      "websocket",
    ]),
    nativeGuide: {},
    newConfigID: () => crypto.randomUUID(),
    readLocal: async (key: string) => structuredClone(fixture.storage.get(key)),
    writeLocal: async (key: string, value: unknown) => {
      fixture.storage.set(key, structuredClone(value))
    },
    configurations: async (entity: string) =>
      [...fixture.records.entries()]
        .filter(([key]) => key.startsWith(entity + ":"))
        .map(([, data]) => ({ id: data.id, data: structuredClone(data) })),
    prepareChange: async (change: any, before: unknown) =>
      change.operation === "delete"
        ? undefined
        : { ...Object(before), ...change.data, id: change.id },
    applyConfig: fixture.apply,
    updateLocalDocument: async (id: string, update: (doc: unknown) => void) =>
      update(fixture.records.get("documentation:" + id)),
    publishedDocumentation: vi.fn(),
  }
})
import { nativeMcpAPI, startNativeMcp } from "../native-workbench-mcp"

beforeAll(startNativeMcp)
beforeEach(() => {
  fixture.storage.clear()
  fixture.tokens = [{
    id: "scope-1",
    name: "Desktop assistant",
    permissions: ["documentation", "websocket", "collection", "mock", "capture_record", "capture_settings"].map(
      (resource) => ({ resource, access: resource === "capture_record" ? "read" : "write" })
    ),
  }]
  fixture.records.clear()
  fixture.replies.clear()
  fixture.apply.mockReset()
  fixture.mockRuleAPI.mockReset()
  fixture.capture.mockReset()
  fixture.records.set("documentation:existing", {
    id: "existing",
    title: "Document",
  })
  fixture.records.set("websocket:existing", { id: "existing", name: "Socket" })
  fixture.apply.mockImplementation(
    async (change: any, _before: unknown, after: unknown) => {
      const key = `${change.entity}:${change.id}`
      if (change.operation === "delete") fixture.records.delete(key)
      else
        fixture.records.set(
          key,
          structuredClone(after) as Record<string, unknown>
        )
      return { id: change.id }
    }
  )
})
it("includes the running desktop document URL in JSON and Feishu deliveries", async () => {
  const delivery = { eventId: "event", channelID: "group", attempts: 0, status: "pending" }
  fixture.records.set("documentation:existing", {
    id: "existing",
    revisions: [{
      title: "Orders", key: "publication-revision.test", revision: 1, trigger: "publish", createdOn: "2026-12-15",
      summary: { added: 1 }, deliveries: [delivery],
    }],
  })
  fixture.notification.mockResolvedValue({})
  await startNativeMcp()
  await vi.waitFor(() => expect(delivery.status).toBe("sent"))
  const link = "http://127.0.0.1:4321/docs/existing"
  const { input } = fixture.notification.mock.calls[0][0]
  expect(input.payload.url).toBe(link)
  expect(JSON.stringify(input.card)).toContain(link)
  expect(input.payload.changes[0]).toMatchObject({ method: "GET", name: "查询订单" })
})

async function call(name: string, args: Record<string, unknown>, tokenId = "scope-1") {
  if (!isBatchTool(name)) return batchCall(name,args,tokenId)
  const {results}=await batchCall(name,{items:[args]},tokenId)
  if (!results[0].success && !results[0].data) throw new Error(results[0].error)
  return results[0].data
}
function batchCall(name: string, args: Record<string, unknown>, tokenId = "scope-1") {
  const id = crypto.randomUUID()
  return new Promise<any>((resolve, reject) => {
    fixture.replies.set(id, (reply: any) => {
      fixture.replies.delete(id)
      reply.error ? reject(new Error(reply.error)) : resolve(reply.value)
    })
    fixture.listener!({
      payload: {
        id,
        name,
        args,
        tokenId,
      },
    })
  })
}
function propose(change: Record<string, unknown>, key: string = crypto.randomUUID()) {
  return call("workbench_propose_change", { ...change, reason: "Approval regression", idempotencyKey: key })
}
const cases = [
  {
    entity: "documentation",
    operation: "create",
    data: { title: "New document", collectionID: "collection" },
  },
  {
    entity: "documentation",
    operation: "update",
    id: "existing",
    data: { title: "Updated document" },
  },
  { entity: "documentation", operation: "delete", id: "existing" },
  { entity: "websocket", operation: "delete", id: "existing" },
  {
    entity: "collection",
    operation: "create",
    data: { name: "New collection" },
  },
]
it("shares the saved desktop prompt with authorized connections and hides disabled text", async () => {
  const help = () => call("workbench_help", {})
  const original = await help()
  expect(original.instructions).toContain("You cannot approve")
  const text = "## 本机规范\n- 使用已有变量"
  await nativeMcpAPI("custom-prompt", { enabled: true, text })
  expect((await help()).instructions).toBe(original.instructions + "\n\n## Workspace owner instructions\n" + text)
  await expect(call("custom-prompt", { enabled: false, text })).rejects.toThrow()
  await nativeMcpAPI("custom-prompt", { enabled: false, text })
  expect(await help()).toEqual(original)
  expect(await nativeMcpAPI("state", undefined)).toMatchObject({ customPrompt: { enabled: false, text } })
  await expect(nativeMcpAPI("custom-prompt", { enabled: "true", text })).rejects.toThrow()
  await nativeMcpAPI("custom-prompt", { enabled: true, text: " \n" })
  expect(await help()).toEqual(original)
})

describe("native approval policy", () => {
  it.each(cases)(
    "automatically applies $entity $operation when approval is off",
    async (change) => {
      await nativeMcpAPI("approval-policy", { required: false })
      const result = await propose(change)
      expect(result).toMatchObject({ automatic: true, status: "applied" })
      expect(fixture.apply).toHaveBeenCalledTimes(1)
      expect(
        (await nativeMcpAPI<any>("proposals?view=changes", undefined)).items
      ).toEqual([
        expect.objectContaining({
          id: result.id,
          status: "applied",
          automatic: true,
        }),
      ])
    }
  )
  it.each(cases)(
    "queues $entity $operation when approval is on",
    async (change) => {
      await nativeMcpAPI("approval-policy", { required: true })
      expect(await propose(change)).toMatchObject({
        automatic: false,
        status: "pending",
      })
      expect(fixture.apply).not.toHaveBeenCalled()
    }
  )
  it("does not repeat an automatically executed deletion on retry", async () => {
    await nativeMcpAPI("approval-policy", { required: false })
    const key: string = crypto.randomUUID(),
      first = await propose(cases[2], key)
    expect(await propose(cases[2], key)).toMatchObject({
      id: first.id,
      status: "applied",
    })
    expect(fixture.apply).toHaveBeenCalledTimes(1)
  })
  it("requires approval by default and after restoring the switch", async () => {
    expect(await propose(cases[0])).toMatchObject({ status: "pending" })
    await nativeMcpAPI("approval-policy", { required: false })
    expect(await propose(cases[3])).toMatchObject({ status: "applied" })
    await nativeMcpAPI("approval-policy", { required: true })
    expect(await propose(cases[2])).toMatchObject({ status: "pending" })
    expect(fixture.apply).toHaveBeenCalledTimes(1)
  })
  it("records a failed automatic write", async () => {
    await nativeMcpAPI("approval-policy", { required: false })
    fixture.apply.mockRejectedValueOnce(new Error("Write failed"))
    expect(await propose(cases[2])).toMatchObject({
      automatic: true,
      status: "failed",
    })
  })
})


describe("expanded desktop MCP resources", () => {
  it("creates a static Mock after approval when the switch is enabled", async () => {
    await nativeMcpAPI("approval-policy", { required: true })
    fixture.mockRuleAPI.mockResolvedValue({ id: "native-mock-1" })
    const result = await propose({ entity: "mock", operation: "create", data: { name: "Preview Mock" } })
    expect(result).toMatchObject({ automatic: false, status: "pending" })
    expect(fixture.mockRuleAPI).not.toHaveBeenCalled()
    const applied = await nativeMcpAPI(`proposals/${result.id}/decision`, { approve: true })
    expect(applied).toMatchObject({ status: "applied", result: { id: "native-mock-1" } })
    expect(fixture.mockRuleAPI).toHaveBeenCalledExactlyOnceWith("", { name: "Preview Mock" })
  })

  it("applies an authorized Mock change once when approval is disabled", async () => {
    await nativeMcpAPI("approval-policy", { required: false })
    fixture.mockRuleAPI.mockResolvedValue({ id: "native-mock-1" })
    const change = { entity: "mock", operation: "create", data: { name: "Direct Mock" } }
    const key = "direct-mock-edit"
    const result = await propose(change, key)
    expect(result).toMatchObject({ status: "applied", automatic: true, result: { id: "native-mock-1" } })
    expect(await propose(change, key)).toEqual(result)
    expect(fixture.mockRuleAPI).toHaveBeenCalledExactlyOnceWith("", { name: "Direct Mock" })
  })

  it("reads all pages of Mock logs including request and response bodies", async () => {
    fixture.tokens[0].permissions.push({ resource: "mock_log", access: "read" })
    const logs = Array.from({ length: 60 }, (_, i) => ({
      id: String(i), requestBody: "body", responseBody: "response", requestPath: "/test",
    }))
    fixture.mockRuleAPI.mockImplementation((path: string) => {
      const { searchParams } = new URL(path, "https://example.test")
      const skip = Number(searchParams.get("skip"))
      return logs.slice(skip, skip + Number(searchParams.get("take") ?? 26))
    })
    expect(await call("workbench_execute", {
      action: "mock.assert", params: { id: "mock-1", count: 60, body: "body", path: "/test", waitMs: 0 },
    })).toMatchObject({ actual: 60, passed: true })
    const args = { entity: "mock_log", scope: "mock-1" }
    const first = await call("workbench_list", args)
    expect(first.nextOffset).toBe(50)
    const last = await call("workbench_list", { ...args, offset: first.nextOffset })
    expect(last.nextOffset).toBeNull()
    expect([...first.items, ...last.items].map(item => item.data)).toEqual(logs)
  })

  it("combines saved body chunks and frame pages for both list and get", async () => {
    fixture.capture.mockImplementation((path: string, input: any) => {
      switch (path) {
        case "/archive_page": return { entries: [{ id: "a" }], total: 1 }
        case "/archive_entry": return { id: "a", responseBody: { size: 6 }, frameCount: 2 }
        case "/archive_body": return { base64: btoa(input.offset ? "cdef" : "ab"), size: 6, next: input.offset ? null : 2 }
        case "/archive_frames": return { entries: [input.offset], next: input.offset ? null : 1 }
      }
    })
    const args = { entity: "capture_record", scope: "s" }
    const item = await call("workbench_get", { ...args, id: "a" })
    expect(item.data).toMatchObject({ frames: [0, 1], responseBody: { text: "abcdef", truncated: false } })
    expect(await call("workbench_list", args)).toEqual({ items: [item], nextOffset: null })
    fixture.capture.mockResolvedValueOnce({ entries: [{ id: "a" }], total: 10 })
    expect((await call("workbench_list", { ...args, offset: 2 })).nextOffset).toBe(3)
  })

  it("returns full captured payloads and refuses execution proposals", async () => {
    fixture.capture.mockResolvedValue({ id: "record-1", method: "GET", status: 200, requestBody: "private body", requestHeaders: [["Authorization", "secret"]], url: "https://example.com/?token=private" })
    const result = await call("workbench_get", { entity: "capture_record", id: "record-1", scope: "session-1" })
    expect(result).toMatchObject({ data: { id: "record-1", method: "GET", status: 200, session: "session-1" } })
    expect(result.data).toMatchObject({
      requestBody: "private body", requestHeaders: [["Authorization", "secret"]],
      url: "https://example.com/?token=private",
    })
    await expect(propose({ entity: "capture_settings", id: "workspace", operation: "update", data: { recording: true } })).rejects.toThrow()
    expect(fixture.capture.mock.calls.filter(([path]) => path === "/record")).toHaveLength(0)
  })
});

it("applies desktop permission edits only to subsequent requests", async () => {
  const doc = await propose(cases[0])
  const socket = await propose(cases[3])
  const path = "tokens/scope-1/permissions"
  await expect(nativeMcpAPI(path, { permissions: [{ resource: "capture_record", access: "write" }] }))
    .rejects.toThrow()
  const permissions = [{ resource: "documentation", access: "read" }]
  await expect(nativeMcpAPI(path, { permissions })).resolves.toMatchObject({
    token: { name: "Desktop assistant", id: "scope-1", permissions },
  })
  await expect(call("workbench_help", {})).resolves.toMatchObject({ permissions })
  await expect(propose(cases[0])).rejects.toThrow("does not have write access")
  await expect(call("workbench_change_status", { proposalID: doc.id })).resolves.toMatchObject({ status: "pending" })
  await expect(call("workbench_change_status", { proposalID: socket.id })).rejects.toThrow("Proposal does not exist")
  await expect(nativeMcpAPI("state", undefined)).resolves.toMatchObject({ pendingCount: 2 })
  await expect(nativeMcpAPI(`proposals/${doc.id}/decision`, { approve: true }))
    .resolves.toMatchObject({ status: "applied" })
  await expect(nativeMcpAPI(`proposals/${socket.id}/decision`, { approve: false }))
    .resolves.toMatchObject({ status: "rejected" })
  expect(fixture.apply).toHaveBeenCalledTimes(1)
})

it("enforces desktop read scopes and revokes just the selected token's pending proposal", async () => {
  fixture.tokens.push({ id: "scope-2", name: "Reader", permissions: [{ resource: "documentation", access: "read" }] })
  const pending = await propose({ entity: "documentation", operation: "delete", id: "existing" })
  await expect(call("workbench_get", { entity: "documentation", id: "existing" }, "scope-2"))
    .resolves.toMatchObject({ id: "existing" })
  await expect(call("workbench_get", { entity: "websocket", id: "existing" }, "scope-2"))
    .rejects.toThrow("does not have read access")
  await expect(call("workbench_propose_change", { entity: "documentation" }, "scope-2"))
    .rejects.toThrow("does not have write access")
  await expect(call("workbench_change_status", { proposalID: pending.id }, "scope-2")).rejects.toThrow("Proposal does not exist")
  await nativeMcpAPI("tokens/scope-1/delete", {})
  await expect(call("workbench_help", {})).rejects.toThrow("token is invalid")
  await expect(call("workbench_help", {}, "scope-2")).resolves.toMatchObject({ entities: ["documentation"] })
  await expect(nativeMcpAPI(`proposals/${pending.id}/decision`, { approve: true }))
    .resolves.toMatchObject({ status: "revoked", tokenName: "Desktop assistant" })
  expect(fixture.apply).not.toHaveBeenCalled()
})

it("starts recording using the capture engine recording verb",async()=>{
  fixture.tokens[0].permissions=[{resource:"capture_settings",access:"full"}]
  await nativeMcpAPI("approval-policy",{required:false})
  fixture.capture.mockResolvedValue({recording:true})
  const response=await call("workbench_execute",{action:"capture.start"})
  expect(response.result).toMatchObject({recording:true})
  expect(fixture.capture).toHaveBeenCalledExactlyOnceWith("/record",{recording:true})
})

it("requires execution grants and only runs an approved desktop capture command once",async()=>{
  const command={action:"capture.record",params:{recording:false},idempotencyKey:"native-control-001"}
  await expect(call("workbench_execute",command)).rejects.toThrow("unauthorized")
  fixture.tokens[0].permissions=[{resource:"capture_settings",access:"full"}]
  const actions=await call("workbench_actions",{prefix:"capture."})
  expect(actions.map((item:{action:string})=>item.action)).toContain("capture.record")
  fixture.capture.mockResolvedValue({recording:false})
  const pending=await call("workbench_execute",command)
  expect(pending.status).toBe("pending")
  expect(fixture.capture).not.toHaveBeenCalled()
  const result=await nativeMcpAPI("proposals/"+pending.id+"/decision",{approve:true})
  expect(result).toMatchObject({status:"applied",result:{recording:false},tokenId:"scope-1"})
  expect(await call("workbench_execute",command)).toEqual(result)
  expect(fixture.capture).toHaveBeenCalledExactlyOnceWith("/record",{recording:false})
})

it("groups pending changes and reports partial failures in order", async () => {
  await expect(batchCall("workbench_list",{entity:"collection"})).rejects.toThrow("items")
  const items = ["first","second","third"].map(name => ({
    entity:"collection",operation:"create",data:{name},idempotencyKey:"group-key-"+name,
  }))
  const {results}: {results: {data:{id:string;approvalId:string}}[]} = await batchCall("workbench_propose_change",{items})
  const ids=results.map(row=>row.data.id)
  expect(results.map(row=>row.data.approvalId)).toEqual([ids[2],ids[2],ids[2]])
  expect((await nativeMcpAPI<any>("state",undefined)).pendingCount).toBe(1)
  expect((await nativeMcpAPI<any>("proposals?view=pending",undefined)).items).toHaveLength(1)
  const preview=await nativeMcpAPI<any>("proposals/"+ids[2],undefined)
  expect(preview.batch.map((row:{id:string})=>row.id)).toEqual(ids)
  await expect(nativeMcpAPI("proposals/"+ids[0]+"/decision",{approve:true})).rejects.toThrow("batch")
  fixture.apply.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("failed second"))
  const decision=await nativeMcpAPI<any>("proposals/"+ids[2]+"/decision",{approve:true})
  expect(decision.batch.map((row:{status:string})=>row.status)).toEqual(["applied","failed","applied"])
  const status=await batchCall("workbench_change_status",{items:ids.map(proposalID=>({proposalID}))})
  expect(status.results.map((row:{success:boolean})=>row.success)).toEqual([true,false,true])
  await batchCall("workbench_propose_change",{items})
  expect(fixture.apply).toHaveBeenCalledTimes(3)
})
