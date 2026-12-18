import { describe, it, expect, vi } from "vitest"
import { Container } from "dioc"
import { webcrypto } from "node:crypto"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { bindWorkspaceCommand, parseWorkbenchAction } from "@apirequest/data"
import { executeSessionAction } from "../workbench-session"

vi.mock("~/services/persistence", () => ({ PersistenceService: class {}, STORE_KEYS: {} }))
vi.mock("~/modules/dioc", () => ({ getService: () => current }))
vi.mock("~/services/gql-tab-connection.service", () => ({ GQLTabConnectionService: class {} }))
vi.mock("~/services/initialization.service", () => ({ InitializationService: class {} }))
vi.mock("~/services/cookie-jar.service", () => ({ CookieJarService: class {} }))
vi.mock("~/newstore/collections", () => ({}))
vi.mock("~/newstore/environments", () => ({
  getCurrentEnvironment: () => ({ id: "mine" }),
  getLocalIndexByEnvironmentID: () => 0,
}))
vi.mock("../remote-collections", () => ({}))
vi.mock("../workbench-session-connection", () => ({ sessionId: "session", workbenchRouter: null }))
vi.mock("../realtime/backend-socket", () => ({ createExecutionSocket: vi.fn() }))
vi.mock("../RequestRunner", () => ({
  emptyInitialEnvironmentState: () => ({}),
  captureInitialEnvironmentState: (id: string) => ({
    initialEnvID: id,
    initialEnvs: { selected: [], global: [], temp: [] },
  }),
  runRESTRequest: async (doc: any, { scope }: any) => {
    doc.response = {
      type: "success",
      body: new Uint8Array([65, 66, 67]).buffer,
      headers: [{ key: "Set-Cookie", value: "raw-cookie" }],
    }
    scope?.onUpdate({ global: [], selected: [{ key: "token", currentValue: "raw-login", secret: true }] })
  },
}))
vi.stubGlobal("crypto", webcrypto)
const current = new WorkspaceTabsService(new Container())
const permissions = ["workspace", "request", "environment"].map((resource) => ({
  resource,
  access: "full" as const,
}))
const call = (action: string, params: Record<string, unknown> = {}) =>
  parseWorkbenchAction({ action, params }, permissions, "web").call
const run = (action: string, params: Record<string, unknown> = {}) =>
  executeSessionAction(call(action, params)) as Promise<any>

describe("workbench sessions with real tab stores", () => {
  it("edits the actual draft, selects the opened tab and prevents stale writes", async () => {
    const mine = await run("tab.get")
    const opened = await run("tab.open")
    const data = {
      endpoint: "https://example.invalid",
      headers: [{ key: "Authorization", value: "Bearer raw", description: "", active: true }],
    }
    const changed = await run("tab.update", { revision: opened.revision, data })
    expect(changed.request.headers).toEqual(data.headers)
    expect(changed.dirty).toBe(true)
    expect(current.getActiveTab()?.id).toBe(opened.tabId)
    expect(await run("tab.get", { tabId: mine.tabId })).toEqual(mine)
    await expect(run("tab.update", { revision: opened.revision, data })).rejects.toThrow(/changed/)
    await expect(run("tab.close")).rejects.toThrow(/Unsaved/)
    expect((await run("tab.undo")).revision).toBe(opened.revision)
    expect((await run("tab.redo")).revision).toBe(changed.revision)
    const receipt = await run("request.send")
    const job = await vi.waitFor(async () => {
      const result = await run("request.status", { taskId: receipt.taskId })
      expect(result.status).toBe("completed")
      return result
    })
    expect(job).toMatchObject({
      status: "completed",
      result: { response: { body: { base64: "QUJD", text: "ABC" }, headers: [{ value: "raw-cookie" }] } },
    })
    expect(current.getActiveTab()?.id).toBe(opened.tabId)
  })

  it("keeps background variables and documents out of the active editor", async () => {
    const desktop = (action: string, params: Record<string, unknown>) =>
      executeSessionAction(
        parseWorkbenchAction({ action, params }, permissions, "desktop").call
      ) as Promise<any>
    const active = await run("tab.get")
    const count = current.getTabs().length
    const { taskId } = await desktop("request.run", {
      draft: { endpoint: "https://example.invalid" },
      envs: { global: [], selected: [] },
    })
    await vi.waitFor(async () => {
      const job = await desktop("request.run_status", { taskId })
      expect(job.status).toBe("completed")
      expect(job.result.envs.selected[0].currentValue).toBe("raw-login")
    })
    expect((await run("environment.current")).selected).toEqual([])
    expect(current.getTabs().length).toBe(count)
    expect(await run("tab.get")).toEqual(active)
  })

  it("rejects obsolete workspace commands instead of redirecting them to the editor", () => {
    expect(() => call("workspace.switch")).toThrow()
    expect(() => parseWorkbenchAction({ action: "tab.open", workspace: "ai" }, permissions, "web")).toThrow()
  })

  it("round trips file and form-data bytes without a lossy JSON conversion", async () => {
    const initial = await run("tab.open")
    const file = { name: "bytes.bin", type: "application/octet-stream", base64: "AP8BgA==" }
    const first = await run("tab.update", {
      revision: initial.revision,
      data: { body: { contentType: file.type, body: file } },
    })
    expect(first.request.body.body).toMatchObject(file)
    const second = await run("tab.update", {
      revision: first.revision,
      data: {
        body: {
          contentType: "multipart/form-data",
          body: [{ key: "upload", active: true, isFile: true, value: [file] }],
        },
      },
    })
    expect(second.request.body.body[0].value[0]).toMatchObject(file)
    expect((await run("tab.get")).revision).toBe(second.revision)
  })

  it("pins current-tab approvals before a tab switch and detects intervening edits", async () => {
    await run("tab.open")
    const { bound, before } = await bindWorkspaceCommand(
      call("request.send"),
      "session",
      executeSessionAction
    )
    const other = await run("tab.open")
    expect(bound.params.tabId).not.toBe(other.tabId)
    expect(bound.params.tabId).toEqual(before?.tabId)
    await run("tab.update", { ...bound.params, data: { endpoint: "https://example.invalid/changed" } })
    await expect(executeSessionAction(bound)).rejects.toThrow(/Draft changed/)
    expect((await run("tab.get")).tabId).toBe(other.tabId)
    await expect(executeSessionAction({ ...bound, sessionId: "another" })).rejects.toThrow(/session changed/)
  })
})
