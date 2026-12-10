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
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, payload: any) => {
    if (command === "workbench_mcp_reply")
      fixture.replies.get(payload.id)?.(payload)
    if (command === "workbench_mcp_access") {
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
    redact: (value: unknown) => value,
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
function call(name: string, args: Record<string, unknown>, tokenId = "scope-1") {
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
function propose(change: Record<string, unknown>, key = crypto.randomUUID()) {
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
    const key = crypto.randomUUID(),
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

  it("filters captured payloads out of record reads and refuses execution proposals", async () => {
    fixture.capture.mockResolvedValue({ id: "record-1", method: "GET", status: 200, requestBody: "private body", requestHeaders: [["Authorization", "secret"]], url: "https://example.com/?token=private" })
    const result = await call("workbench_get", { entity: "capture_record", id: "record-1", scope: "session-1" })
    expect(result).toMatchObject({ data: { id: "record-1", method: "GET", status: 200, session: "session-1" } })
    expect(JSON.stringify(result)).not.toMatch(/Authorization|private|secret/)
    await expect(propose({ entity: "capture_settings", id: "workspace", operation: "update", data: { recording: true } })).rejects.toThrow()
    expect(fixture.capture.mock.calls.filter(([path]) => path === "/record")).toHaveLength(0)
  })
});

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
