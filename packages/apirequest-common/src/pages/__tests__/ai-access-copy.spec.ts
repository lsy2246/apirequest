import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, reactive, type App } from "vue"
import AIAccess from "../ai-access.vue"
import type { AIAccessState, AIAccessPageData } from "~/helpers/workbench-page-data"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  yieldStream: vi.fn(),
  prepare: vi.fn(),
  write: vi.fn(),
  native: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  platform: { localDesktop: false },
  refresh: undefined as undefined | (() => Promise<void>),
  initialState: undefined as AIAccessPageData | undefined,
  options: undefined as { skipInitial?: boolean } | undefined,
  route: { path: "/ai-access", query: {} as Record<string, string> },
}))
vi.mock("~/platform", () => ({ platform: mocks.platform }))
vi.mock("~/services/workbench-realtime.service", () => ({ yieldBackendStream: mocks.yieldStream }))
vi.mock("vue-router", () => ({ useRoute: () => mocks.route }))
vi.mock("~/helpers/workbench-page-data", () => ({ takeWorkbenchPageData: () => mocks.initialState, loadAIAccessPageData: mocks.prepare }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string, values?: { page?: number }) => values?.page ? `${key} ${values.page}` : key }))
vi.mock("~/composables/toast", () => ({ useToast: () => mocks }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.native }))
vi.mock("~/helpers/workbench-mcp", () => ({ workbenchMcpAPI: mocks.api }))
vi.mock("~/composables/workbenchLive", () => ({
  provideWorkbenchLive: () => ({}),
  useWorkbenchLiveQuery: (_: unknown, load: () => Promise<void>, options: { skipInitial?: boolean }) => {
    mocks.refresh = load
    mocks.options = options
    return { invalidate: vi.fn() }
  },
}))

let app: App | undefined
let target: HTMLElement
const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard")
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.platform.localDesktop = false
  mocks.initialState = undefined
  mocks.prepare.mockResolvedValue(undefined)
  mocks.route = reactive({ path: "/ai-access", query: {} })
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: mocks.write },
  })
  let savedToken: NonNullable<AIAccessState["tokens"]>[number] | undefined
  let customPrompt = { enabled: false, text: "" }
  mocks.api.mockImplementation(async (path: string, body) => {
    if (path === "custom-prompt") {
      customPrompt = { ...body }
      return customPrompt
    }
    if (path === "tokens") {
      savedToken = { id: "test-token", name: body?.name, permissions: body?.permissions, copyable: true }
      return { token: savedToken }
    }
    if (path === "tokens/test-token/permissions" && savedToken) {
      savedToken = { ...savedToken, permissions: body.permissions }
      return { token: savedToken }
    }
    if (path === "tokens/test-token/copy")
      return {
        mcpServers: {
          apirequest: mocks.platform.localDesktop
            ? {
                url: "http://127.0.0.1:1234/mcp",
                headers: { Authorization: "Bearer test" },
              }
            : { url: "https://192.168.1.68:3300/mcp", headers: { Authorization: "Bearer test" } },
        },
      }
    if (path.startsWith("proposals?")) return { items: [], nextCursor: null }
    return {
      enabled: !!savedToken,
      tokens: savedToken ? [savedToken] : [],
      approvalRequired: true,
      customPrompt,
      pendingCount: 0,
      nextPendingExpiry: null,
      guide: { entities: ["collection", "mock", "mock_log"] },
    }
  })
})
afterEach(() => {
  app?.unmount()
  target?.remove()
  vi.useRealTimers()
  if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor)
  else Reflect.deleteProperty(navigator, "clipboard")
})

async function mount(enable = true, refresh = true) {
  target = document.createElement("div")
  document.body.appendChild(target)
  app = createApp(AIAccess)
  for (const name of ["HoppButtonPrimary", "HoppButtonSecondary"])
    app.component(
      name,
      defineComponent({
        props: ["label", "disabled", "loading"],
        setup: (props) => () =>
          h("button", { type: "button", disabled: props.disabled }, props.label),
      })
    )
  app.component("HoppSmartConfirmModal", { render: () => null })
  app.component("HoppSmartModal", defineComponent({
    setup: (_, { slots }) => () => h("div", [slots.body?.(), slots.footer?.()]),
  }))
  app.component("HoppSmartSpinner", { render: () => null })
  app.mount(target)
  if (refresh) await mocks.refresh!()
  await nextTick()
  if (enable) {
    await fillTokenForm()
    submitToken()
    await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.copy_json"))
  }
}
function button(label: string) {
  return Array.from(target.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label
  )!
}

async function fillTokenForm() {
  button("workbench_mcp.new_token").click()
  await nextTick()
  const name = target.querySelector<HTMLInputElement>("#mcp-token-form input")!
  name.value = "Workspace reader"
  name.dispatchEvent(new Event("input"))
  grant("collection", "read").click()
  await nextTick()
}
function grant(resource: string, capability: string) {
  return target.querySelector<HTMLInputElement>(`#grant-${resource}-${capability}`)!
}
function submitToken() {
  target.querySelector("#mcp-token-form")!.dispatchEvent(new Event("submit", { cancelable: true }))
}

it("creates one token with independently selected resource permissions", async () => {
  await mount(false)
  await fillTokenForm()
  grant("mock", "write").click()
  await nextTick()
  submitToken()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.copy_json"))
  expect(mocks.api).toHaveBeenCalledWith("tokens", {
    name: "Workspace reader",
    permissions: [{ resource: "collection", access: "read" }, { resource: "mock", access: "write" }],
  }, expect.any(AbortSignal))
})

it.each(["read", "write", "execute", "full"])("keeps bulk %s selections when filtering resource permissions", async (access) => {
  await mount(false)
  await fillTokenForm()
  button(`workbench_mcp.all_${access}`).click()
  await nextTick()
  const search = target.querySelector<HTMLInputElement>('#mcp-token-form input[type="search"]')!
  search.value = "mock"
  search.dispatchEvent(new Event("input"))
  await nextTick()
  expect(grant("collection", "read")).toBeNull()
  expect(grant("mock", "read").checked).toBe(true)
  expect(grant("mock_log", "read").checked).toBe(true)
  expect(grant("mock_log", "write")).toBeNull()
  expect(grant("mock_log", "execute")).toBeNull()
  submitToken()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.copy_json"))
  expect(mocks.api).toHaveBeenCalledWith("tokens", {
    name: "Workspace reader",
    permissions: [
      { resource: "collection", access: access === "full" || access === "write" ? "write" : "read" },
      { resource: "mock", access },
      { resource: "mock_log", access: "read" },
    ],
  }, expect.any(AbortSignal))
})

it("removes all writes when changing a token from full to read and execute", async () => {
  await mount()
  button("workbench_mcp.edit_permissions").click()
  await nextTick()
  button("workbench_mcp.all_full").click()
  await nextTick()
  expect(grant("mock", "write").checked).toBe(true)
  button("workbench_mcp.all_execute").click()
  await nextTick()
  expect(grant("mock", "read").checked).toBe(true)
  expect(grant("mock", "execute").checked).toBe(true)
  expect(target.querySelector('#mcp-token-form input[id$="-write"]:checked')).toBeNull()
  submitToken()
  await vi.waitFor(() => expect(target.querySelector("#mcp-token-form")).toBeNull())
  expect(mocks.api).toHaveBeenCalledWith("tokens/test-token/permissions", {
    permissions: [
      { resource: "collection", access: "read" },
      { resource: "mock", access: "execute" },
      { resource: "mock_log", access: "read" },
    ],
  }, expect.any(AbortSignal))
})

it("combines write and execute, and clears both when read is removed", async () => {
  await mount(false)
  await fillTokenForm()
  const mock = () => ["read", "write", "execute"].map((key) => grant("mock", key).checked)
  for (const [capability, expected] of [
    ["execute", [true, false, true]],
    ["write", [true, true, true]],
    ["execute", [true, true, false]],
    ["write", [true, false, false]],
    ["write", [true, true, false]],
    ["read", [false, false, false]],
    ["execute", [true, false, true]],
  ] as const) {
    grant("mock", capability).click()
    await nextTick()
    expect(mock()).toEqual(expected)
  }
  submitToken()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.copy_json"))
  expect(mocks.api).toHaveBeenCalledWith("tokens", {
    name: "Workspace reader",
    permissions: [{ resource: "collection", access: "read" }, { resource: "mock", access: "execute" }],
  }, expect.any(AbortSignal))
})

it("prefills current permissions and keeps edits separate until saved", async () => {
  await mount()
  const edit = () => button("workbench_mcp.edit_permissions").click()
  const selected = () => Array.from(
    target.querySelectorAll<HTMLInputElement>('#mcp-token-form input[id$="-read"]'),
    (item) => item.checked
  )
  edit()
  await nextTick()
  expect(selected()).toEqual([true, false, false])
  expect(button("action.save").disabled).toBe(true)
  button("workbench_mcp.clear_permissions").click()
  await nextTick()
  expect(button("action.save").disabled).toBe(true)
  button("action.cancel").click()
  await nextTick()
  edit()
  await nextTick()
  expect(selected()).toEqual([true, false, false])
  grant("collection", "write").click()
  await nextTick()
  expect(button("action.save").disabled).toBe(false)
  mocks.api.mockRejectedValueOnce(new Error("Save failed"))
  submitToken()
  await vi.waitFor(() => expect(target.textContent).toContain("Save failed"))
  expect(grant("collection", "write").checked).toBe(true)
  submitToken()
  await vi.waitFor(() => expect(target.querySelector("#mcp-token-form")).toBeNull())
  expect(mocks.api).toHaveBeenCalledWith("tokens/test-token/permissions", {
    permissions: [{ resource: "collection", access: "write" }],
  }, expect.any(AbortSignal))
  expect(mocks.api.mock.calls.filter(([path]) => path === "tokens")).toHaveLength(1)
  expect(target.querySelectorAll("li h3")).toHaveLength(1)
  expect(target.textContent).toContain("workbench_mcp.permission_write")
})

it("copies the connection JSON for an already saved token", async () => {
  mocks.initialState = {
    enabled: true, approvalRequired: true, pendingCount: 0, nextPendingExpiry: null,
    tokens: [{ id: "persisted", name: "Reusable", permissions: [], copyable: true }],
    guide: {},
  }
  await mount(false, false)
  const config = { mcpServers: { apirequest: { url: "http://127.0.0.1:3170/mcp", headers: { Authorization: "Bearer fixture" } } } }
  mocks.api.mockResolvedValueOnce(config)
  button("workbench_mcp.copy_json").click()
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledWith(JSON.stringify(config, null, 2)))
  expect(target.querySelector("pre")).toBeNull()
  expect(mocks.api).toHaveBeenCalledWith("tokens/persisted/copy", {}, expect.any(AbortSignal))
})

it("keeps other copy buttons available and preserves expanded permissions while copies queue", async () => {
  mocks.initialState = {
    enabled: true, approvalRequired: true, pendingCount: 0, nextPendingExpiry: null,
    tokens: [
      {
        id: "first", name: "First", copyable: true,
        permissions: [{ resource: "collection", access: "read" }, { resource: "mock", access: "write" }],
      },
      { id: "second", name: "Second", copyable: true, permissions: [{ resource: "documentation", access: "read" }] },
    ],
    guide: {},
  }
  let finish!: (value: unknown) => void
  const firstConfig = { mcpServers: { first: { url: "http://127.0.0.1:3170/mcp", headers: { Authorization: "Bearer first" } } } }
  const secondConfig = { mcpServers: { second: { url: "http://127.0.0.1:3170/mcp", headers: { Authorization: "Bearer second" } } } }
  mocks.api.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  mocks.api.mockResolvedValueOnce(secondConfig)
  await mount(false, false)
  const [first, second] = Array.from(target.querySelectorAll("button"))
    .filter((item) => item.textContent?.trim() === "workbench_mcp.copy_json")
  const permissions = target.querySelector<HTMLDetailsElement>("li details")!
  permissions.open = true
  first.click()
  await nextTick()
  expect(first.disabled).toBe(true)
  expect(second.disabled).toBe(false)
  expect(permissions.open).toBe(true)
  second.click()
  await nextTick()
  expect(mocks.api).toHaveBeenCalledTimes(1)
  finish(firstConfig)
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(2))
  expect(mocks.write.mock.calls).toEqual([
    [JSON.stringify(firstConfig, null, 2)],
    [JSON.stringify(secondConfig, null, 2)],
  ])
  expect(permissions.open).toBe(true)
})

it.each([false, true])("edits the prompt in its own tab and preserves disabled Markdown (desktop %s)", async (desktop) => {
  mocks.platform.localDesktop = desktop
  await mount(false)
  expect(target.querySelector("#mcp-prompt")).toBeNull()
  button("workbench_mcp.custom_prompt").click()
  await nextTick()
  expect(button("workbench_mcp.new_token")).toBeUndefined()
  expect(target.querySelector("#mcp-prompt-preview")).toBeNull()
  expect(target.querySelector("[aria-controls=mcp-prompt-preview]")).toBeNull()
  const input = target.querySelector<HTMLTextAreaElement>("#mcp-prompt")!
  const toggle = button("action.enable")
  const save = button("workbench_mcp.prompt_save")
  expect(save.disabled).toBe(true)
  const text = "## 示例\n  - 使用中文\n<img src=x>"
  input.value = text
  input.dispatchEvent(new Event("input"))
  toggle.click()
  await nextTick()
  expect(save.disabled).toBe(false)
  await mocks.refresh!()
  expect(input.value).toBe(text)
  save.click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.prompt_saved"))
  expect(mocks.api).toHaveBeenCalledWith("custom-prompt", { enabled: true, text }, expect.anything())
  toggle.click()
  await nextTick()
  save.click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.prompt_saved"))
  await mocks.refresh!()
  await nextTick()
  expect(input.value).toBe(text)
  expect(toggle.getAttribute("aria-checked")).toBe("false")
  expect(mocks.api).toHaveBeenCalledWith("custom-prompt", { enabled: false, text }, expect.anything())
  expect(mocks.api.mock.calls.some(([path]) => path.startsWith("proposals?"))).toBe(false)
})

it("opens a prepared prompt directly and retains unsaved edits across tabs", async () => {
  mocks.route.query = { tab: "prompt" }
  mocks.initialState = {
    enabled: false, approvalRequired: true, pendingCount: 0,
    nextPendingExpiry: null, guide: {}, customPrompt: { enabled: true, text: "saved" },
  }
  await mount(false, false)
  expect(mocks.options?.skipInitial).toBe(true)
  expect(mocks.api).not.toHaveBeenCalled()
  const input = target.querySelector<HTMLTextAreaElement>("#mcp-prompt")!
  expect(input.value).toBe("saved")
  input.value = "draft"
  input.dispatchEvent(new Event("input"))
  button("workbench_mcp.connection").click()
  await nextTick()
  expect(target.querySelector("#mcp-prompt")).toBeNull()
  button("workbench_mcp.custom_prompt").click()
  await nextTick()
  await mocks.refresh!()
  expect(target.querySelector<HTMLTextAreaElement>("#mcp-prompt")!.value).toBe("draft")
  expect(button("action.enable").getAttribute("aria-checked")).toBe("true")
})

it("yields a connection in the same click as the write, with no delay or duplicate", async () => {
  mocks.route.query = { tab: "prompt" }
  await mount(false)
  const input = target.querySelector<HTMLTextAreaElement>("#mcp-prompt")!
  input.value = "规范\n".repeat(100)
  input.dispatchEvent(new Event("input"))
  await nextTick()
  const resume = vi.fn()
  let finish!: () => void
  mocks.api.mockImplementationOnce((_path, body) => new Promise((resolve) => {
    finish = () => resolve(body)
  }))
  mocks.yieldStream.mockReturnValueOnce(resume)
  const save = button("workbench_mcp.prompt_save")
  save.click()
  expect(mocks.api.mock.calls.at(-1)?.[0]).toBe("custom-prompt")
  expect(mocks.yieldStream).toHaveBeenCalledOnce()
  expect(mocks.api.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.yieldStream.mock.invocationCallOrder[0])
  await nextTick()
  expect(input.readOnly).toBe(true)
  expect(input.disabled).toBe(false)
  expect(save.disabled).toBe(true)
  expect(resume).not.toHaveBeenCalled()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(resume).toHaveBeenCalledOnce()
  expect(target.textContent).toContain("workbench_mcp.prompt_saved")
  await vi.advanceTimersByTimeAsync(8000)
  expect(target.querySelector("[role=alert]")).toBeNull()
  expect(mocks.api.mock.calls.filter(([path]) => path === "custom-prompt")).toHaveLength(1)
})

it("keeps the draft on timeout and ignores a late result after retry", async () => {
  mocks.route.query = { tab: "prompt" }
  await mount(false)
  const input = target.querySelector<HTMLTextAreaElement>("#mcp-prompt")!
  const save = button("workbench_mcp.prompt_save")
  input.value = "draft"
  input.dispatchEvent(new Event("input"))
  button("action.enable").click()
  await nextTick()
  let finish!: () => void
  let signal!: AbortSignal
  const resume = vi.fn()
  mocks.yieldStream.mockReturnValueOnce(resume)
  mocks.api.mockImplementationOnce((_path, body, current) => {
    signal = current
    return new Promise((resolve) => { finish = () => resolve(body) })
  })
  save.click()
  await vi.advanceTimersByTimeAsync(8000)
  expect(signal.aborted).toBe(true)
  expect(resume).toHaveBeenCalledOnce()
  expect(target.textContent).toContain("workbench_mcp.prompt_save_timeout")
  expect(input.value).toBe("draft")
  expect(input.readOnly).toBe(false)
  expect(save.disabled).toBe(false)
  input.value = "revised"
  input.dispatchEvent(new Event("input"))
  save.click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.prompt_saved"))
  finish()
  await vi.advanceTimersByTimeAsync(8000)
  expect(input.value).toBe("revised")
  expect(button("action.enable").getAttribute("aria-checked")).toBe("true")
  expect(mocks.yieldStream).toHaveBeenCalledTimes(2)
  expect(target.querySelector("[role=alert]")).toBeNull()
})

it("only acknowledges a timed-out save when a fresh read matches the draft", async () => {
  mocks.route.query = { tab: "prompt" }
  await mount(false)
  const input = target.querySelector<HTMLTextAreaElement>("#mcp-prompt")!
  input.value = "draft"
  input.dispatchEvent(new Event("input"))
  await nextTick()
  mocks.api.mockImplementationOnce(() => new Promise(() => {}))
  button("workbench_mcp.prompt_save").click()
  await vi.advanceTimersByTimeAsync(8000)
  await mocks.refresh!()
  expect(target.textContent).toContain("workbench_mcp.prompt_save_timeout")
  expect(input.value).toBe("draft")
  mocks.api.mockResolvedValueOnce({
    customPrompt: { enabled: false, text: "draft" }, pendingCount: 0, nextPendingExpiry: null,
  })
  await mocks.refresh!()
  expect(target.querySelector("[role=alert]")).toBeNull()
  expect(target.textContent).toContain("workbench_mcp.prompt_saved")
  expect(button("workbench_mcp.prompt_save").disabled).toBe(true)
})

it("keeps an unsaved prompt on error and restores saved settings on cancel", async () => {
  mocks.route.query = { tab: "prompt" }
  await mount(false)
  const input = target.querySelector<HTMLTextAreaElement>("#mcp-prompt")!
  input.value = "draft"
  input.dispatchEvent(new Event("input"))
  await nextTick()
  mocks.api.mockRejectedValueOnce(new Error("Cannot save prompt"))
  button("workbench_mcp.prompt_save").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Cannot save prompt"))
  expect(input.value).toBe("draft")
  button("action.cancel").click()
  await nextTick()
  expect(input.value).toBe("")
  expect(target.textContent).not.toContain("Cannot save prompt")
})

it("opens MCP connection when the old saved configurations link is used", async () => {
  mocks.route.query = { tab: "configs" }
  await mount(false)
  const tabs = Array.from(target.querySelectorAll("nav button"), (tab) => tab.textContent?.trim())
  expect(tabs).toEqual(["workbench_mcp.connection", "workbench_mcp.custom_prompt", "workbench_mcp.pending_tab", "workbench_mcp.changes_tab"])
  expect(button("workbench_mcp.connection").getAttribute("aria-pressed")).toBe("true")
  expect(mocks.api.mock.calls.map(([path]) => path)).toEqual(["state"])
})

describe("AI connection state rendering", () => {
  const enabledState: AIAccessState = {
    enabled: true,
    approvalRequired: false,
    pendingCount: 0,
    nextPendingExpiry: null,
    guide: {},
  }

  it("renders the prepared status and controls together without an initial loading state", async () => {
    mocks.initialState = enabledState
    await mount(false, false)
    expect(target.textContent).toContain("workbench_mcp.enabled")
    expect(target.textContent).toContain("workbench_mcp.direct_notice")
    expect(target.textContent).not.toContain("state.loading")
    expect(button("workbench_mcp.new_token").disabled).toBe(false)
    expect(mocks.options?.skipInitial).toBe(true)
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("renders an empty prepared changes list without a second loading state", async () => {
    mocks.route.query = { tab: "changes" }
    mocks.initialState = { ...enabledState, proposals: { view: "changes", page: { items: [], nextCursor: null } } }
    await mount(false, false)
    expect(target.textContent).toContain("workbench_mcp.no_changes")
    expect(target.textContent).not.toContain("state.loading")
    expect(mocks.options?.skipInitial).toBe(true)
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("retains the status and control nodes while refreshing and applies the final state once", async () => {
    mocks.initialState = enabledState
    await mount(false, false)
    const newToken = button("workbench_mcp.new_token")
    let finish!: (state: AIAccessState) => void
    mocks.api.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const refreshing = mocks.refresh!()
    await nextTick()
    expect(button("workbench_mcp.new_token")).toBe(newToken)
    expect(target.textContent).not.toContain("state.loading")
    finish({ ...enabledState, enabled: false })
    await refreshing
    await nextTick()
    expect(target.textContent).toContain("workbench_mcp.disabled")
    expect(button("workbench_mcp.new_token")).toBe(newToken)
    expect(target.textContent).not.toContain("state.loading")
  })

  it("refreshes the approval state when the next pending proposal expires", async () => {
    mocks.initialState = { ...enabledState, nextPendingExpiry: Date.now() + 1000 }
    await mount(false, false)
    await vi.advanceTimersByTimeAsync(1100)
    expect(mocks.api.mock.calls.filter(([path]) => path === "state")).toEqual([["state", undefined, expect.any(AbortSignal)]])
    expect(target.textContent).toContain("workbench_mcp.disabled")
  })

  it("keeps the selected AI view when an inactive page sees another route's query", async () => {
    await mount(false)
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    mocks.route.path = "/documentation"
    mocks.route.query = { tab: "preview" }
    await nextTick()
    expect(button("workbench_mcp.changes_tab").getAttribute("aria-pressed")).toBe("true")
  })
})

describe("MCP connection copy", () => {
  it("waits for the web clipboard before showing success", async () => {
    let complete!: () => void
    mocks.write.mockReturnValueOnce(
      new Promise<void>((resolve) => (complete = resolve))
    )
    await mount()
    button("workbench_mcp.copy_json").click()
    await nextTick()
    expect(button("workbench_mcp.copy_json").disabled).toBe(true)
    expect(mocks.success).not.toHaveBeenCalled()
    complete()
    await vi.waitFor(() => expect(mocks.success).toHaveBeenCalledWith("state.copied_to_clipboard"))
    expect(mocks.write).toHaveBeenCalledWith(
      JSON.stringify({ mcpServers: { apirequest: { url: "https://192.168.1.68:3300/mcp", headers: { Authorization: "Bearer test" } } } }, null, 2)
    )
    expect(mocks.success).toHaveBeenCalledWith("state.copied_to_clipboard")
  })
  it("shows a failure when the native clipboard rejects the configuration", async () => {
    mocks.platform.localDesktop = true
    mocks.native.mockRejectedValueOnce(new Error("Clipboard unavailable"))
    await mount()
    button("workbench_mcp.copy_json").click()
    await vi.waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith("error.copy_failed")
    )
    expect(mocks.native).toHaveBeenCalledWith("workbench_copy_text", {
      text: expect.stringContaining('"Authorization"'),
    })
    expect(mocks.success).not.toHaveBeenCalled()
    expect(button("workbench_mcp.copy_json").disabled).toBe(false)
  })
})

describe("MCP access error recovery", () => {
  it("keeps the token form open after a creation failure and allows retry", async () => {
    await mount(false)
    await fillTokenForm()
    mocks.api.mockRejectedValueOnce(new Error("Access service unavailable"))
    submitToken()
    await vi.waitFor(() =>
      expect(target.textContent).toContain("Access service unavailable")
    )
    expect(button("workbench_mcp.create_token").disabled).toBe(false)
    submitToken()
    await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.copy_json"))
    expect(target.textContent).not.toContain("Access service unavailable")
  })
})

describe("AI Access proposal loading", () => {
  it("opens the connection first and fetches proposal summaries and details on demand", async () => {
    const initial = mocks.api.getMockImplementation()!
    const summary = {
      id: "past",
      status: "applied",
      change: { entity: "request", operation: "update", reason: "Past change" },
    }
    mocks.api.mockImplementation(async (path: string) => {
      if (path === "proposals?view=changes")
        return { items: [summary], nextCursor: null }
      if (path === "proposals/past")
        return { ...summary, after: { title: "Full history detail" } }
      return initial(path)
    })
    await mount(false)
    expect(mocks.api.mock.calls.map(([path]) => path)).toEqual(["state"])
    await vi.waitFor(() => expect(button("workbench_mcp.new_token").disabled).toBe(false))
    button("workbench_mcp.pending_tab").click()
    await vi.waitFor(() => expect(mocks.api.mock.calls.map(([path]) => path))
      .toContain("proposals?view=pending"))
    button("workbench_mcp.changes_tab").click()
    await vi.waitFor(() => expect(target.textContent).toContain("Past change"))
    expect(mocks.api.mock.calls.map(([path]) => path)).not.toContain(
      "proposals/past"
    )
    const details = target.querySelector<HTMLDetailsElement>(
      'details[name="workbench-proposal"]'
    )!
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    await vi.waitFor(() =>
      expect(target.textContent).toContain("Full history detail")
    )
  })
})

describe("AI tab switching", () => {
  it("keeps navigation between the title and every tab's content", async () => {
    await mount(false)
    for (const label of ["workbench_mcp.connection", "workbench_mcp.custom_prompt", "workbench_mcp.pending_tab", "workbench_mcp.changes_tab"]) {
      button(label).click()
      await nextTick()
      const header = target.querySelector("header")!
      const nav = target.querySelector("nav")!
      expect(header.nextElementSibling).toBe(nav)
      for (const section of Array.from(target.querySelectorAll("section")))
        if (section.parentElement === nav.parentElement)
          expect(nav.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it("retains an empty loaded tab while its new request is pending", async () => {
    await mount(false)
    button("workbench_mcp.pending_tab").click()
    await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.no_pending"))
    button("workbench_mcp.connection").click()
    await nextTick()
    mocks.api.mockImplementation((path: string) => path.startsWith("proposals?")
      ? new Promise(() => {}) : Promise.resolve({ enabled: false, pendingCount: 0 }))
    button("workbench_mcp.pending_tab").click()
    await nextTick()
    expect(target.textContent).toContain("workbench_mcp.no_pending")
    expect(target.querySelector(".workbench-state-loading")).toBeNull()
  })

  it("shares hover and rapid tab requests and keeps results in their own tab", async () => {
    await mount(false)
    let finishPending!: (value: unknown) => void
    let finishChanges!: (value: unknown) => void
    mocks.api.mockImplementation((path: string) => new Promise(resolve => {
      if (path === "proposals?view=pending") finishPending = resolve
      if (path === "proposals?view=changes") finishChanges = resolve
    }))
    button("workbench_mcp.pending_tab").dispatchEvent(new Event("pointerenter"))
    button("workbench_mcp.pending_tab").click()
    await nextTick()
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    button("workbench_mcp.pending_tab").click()
    await nextTick()
    expect(mocks.api.mock.calls.filter(([path]) => path === "proposals?view=pending")).toHaveLength(1)
    finishChanges({ items: [{ id: "change", status: "applied", change: { reason: "Completed change" } }], nextCursor: null })
    await nextTick()
    expect(target.textContent).not.toContain("Completed change")
    finishPending({ items: [{ id: "pending", status: "pending", change: { reason: "Waiting proposal" } }], nextCursor: null })
    await vi.waitFor(() => expect(target.textContent).toContain("Waiting proposal"))
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    expect(target.textContent).toContain("Completed change")
    expect(target.textContent).not.toContain("Waiting proposal")
    expect(target.querySelector(".workbench-state-loading")).toBeNull()
  })

  it("shows the shell during preparation and consumes the state and selected list once", async () => {
    mocks.route.query = { tab: "changes" }
    let finish!: (state: AIAccessPageData) => void
    mocks.prepare.mockReturnValue(new Promise(resolve => { finish = resolve }))
    await mount(false, false)
    const loading = mocks.refresh!()
    await nextTick()
    expect(target.querySelector("header")?.nextElementSibling?.tagName).toBe("NAV")
    button("workbench_mcp.connection").click()
    await nextTick()
    button("workbench_mcp.changes_tab").click()
    await nextTick()
    expect(mocks.api).not.toHaveBeenCalled()
    finish({ enabled: false, approvalRequired: true, pendingCount: 0, nextPendingExpiry: null, guide: {}, proposals: { view: "changes", page: { items: [], nextCursor: null } } })
    await loading
    await nextTick()
    expect(target.textContent).toContain("workbench_mcp.no_changes")
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("retries failed preparation through the panel retry action", async () => {
    mocks.prepare.mockRejectedValue(new Error("Connection unavailable"))
    await mount(false)
    expect(target.textContent).toContain("Connection unavailable")
    button("action.retry").click()
    await vi.waitFor(() => expect(button("workbench_mcp.new_token").disabled).toBe(false))
    expect(target.textContent).not.toContain("Connection unavailable")
  })

})

it("discards a pending-list response that predates an approval", async () => {
  const proposal = {
    id: "review",
    status: "pending" as const,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
    change: { entity: "request" as const, operation: "update" as const, reason: "Review this change" },
  }
  mocks.route.query = { tab: "pending" }
  mocks.initialState = {
    enabled: true, approvalRequired: true, pendingCount: 1,
    nextPendingExpiry: null, guide: {},
    proposals: { view: "pending", page: { items: [proposal], nextCursor: null } },
  }
  await mount(false, false)
  let finishOldList!: (page: unknown) => void
  mocks.api.mockReturnValueOnce(new Promise(resolve => { finishOldList = resolve }))
  const oldRead = mocks.refresh!()
  await nextTick()
  expect(mocks.api).toHaveBeenLastCalledWith("proposals?view=pending", undefined, expect.any(AbortSignal))
  const original = mocks.api.getMockImplementation()!
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "proposals/review") return { ...proposal, after: {} }
    if (path === "proposals/review/decision") return { ...proposal, status: "applied" }
    return original(path)
  })
  const details = target.querySelector<HTMLDetailsElement>('details[name="workbench-proposal"]')!
  details.open = true
  details.dispatchEvent(new Event("toggle"))
  await vi.waitFor(() => expect(button("workbench_mcp.approve")).toBeDefined())
  button("workbench_mcp.approve").click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.no_pending"))
  finishOldList({ items: [proposal], nextCursor: null })
  await oldRead
  await nextTick()
  expect(target.textContent).not.toContain("Review this change")
  expect(target.textContent).toContain("workbench_mcp.no_pending")
})

it("reads fresh data when a server update arrives during a tab-triggered request", async () => {
  await mount(false)
  let finish!: (page: unknown) => void
  mocks.api.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  button("workbench_mcp.changes_tab").click()
  await nextTick()
  expect(mocks.api).toHaveBeenLastCalledWith("proposals?view=changes", undefined, expect.any(AbortSignal))
  const liveRefresh = mocks.refresh!()
  mocks.api.mockResolvedValue({
    items: [{ id: "latest", status: "applied", change: { reason: "Latest server change" } }],
    nextCursor: null,
  })
  finish({ items: [], nextCursor: null })
  await liveRefresh
  await nextTick()
  expect(target.textContent).toContain("Latest server change")
  expect(mocks.api.mock.calls.filter(([path]) => path === "proposals?view=changes")).toHaveLength(2)
})

it("paginates changes without appending and refreshes the selected page", async () => {
  const row = (id: string) => ({ id, status: "applied", change: { reason: `Change ${id}` } })
  await mount(false)
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "proposals?view=changes") return { items: [row("one")], nextCursor: "cursor-2" }
    if (path === "proposals?view=changes&cursor=cursor-2") return { items: [row("two")], nextCursor: "cursor-3" }
    if (path === "proposals?view=changes&cursor=cursor-3") return { items: [row("three")], nextCursor: null }
    return { items: [], nextCursor: null }
  })
  button("workbench_mcp.changes_tab").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change one"))
  expect(button("workbench_mcp.load_more")).toBeUndefined()
  expect(button("workbench.previous_page").disabled).toBe(true)
  button("workbench.next_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change two"))
  expect(target.textContent).not.toContain("Change one")
  expect(target.textContent).toContain("workbench_mcp.page_number 2")
  button("workbench.next_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change three"))
  expect(button("workbench.next_page").disabled).toBe(true)
  button("workbench.previous_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("Change two"))
  await mocks.refresh!()
  expect(mocks.api).toHaveBeenLastCalledWith("proposals?view=changes&cursor=cursor-2", undefined, expect.any(AbortSignal))
  button("workbench_mcp.pending_tab").click()
  await nextTick()
  button("workbench_mcp.changes_tab").click()
  await nextTick()
  expect(target.textContent).toContain("workbench_mcp.page_number 2")
  expect(target.textContent).toContain("Change two")
})

it("keeps the current page visible while the next page is pending or fails", async () => {
  await mount(false)
  mocks.api.mockResolvedValue({ items: [{ id: "one", status: "applied", change: { reason: "First page" } }], nextCursor: "next" })
  button("workbench_mcp.changes_tab").click()
  await vi.waitFor(() => expect(target.textContent).toContain("First page"))
  let fail!: (error: Error) => void
  mocks.api.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
  button("workbench.next_page").click()
  await nextTick()
  expect(target.textContent).toContain("First page")
  expect(target.querySelector('.workbench-state-loading')).toBeNull()
  expect(button("workbench.next_page").disabled).toBe(true)
  fail(new Error("Page unavailable"))
  await vi.waitFor(() => expect(target.textContent).toContain("Page unavailable"))
  expect(target.textContent).toContain("First page")
  expect(target.textContent).toContain("workbench_mcp.page_number 1")
  expect(button("workbench.next_page").disabled).toBe(false)
  mocks.api.mockResolvedValueOnce({ items: [], nextCursor: null })
  button("workbench.next_page").click()
  await vi.waitFor(() => expect(target.textContent).toContain("workbench_mcp.page_number 2"))
  expect(button("workbench.next_page").disabled).toBe(true)
  expect(button("workbench.previous_page").disabled).toBe(false)
})

it("shows every batch member before a single decision and reports partial success", async () => {
  const leader = {
    id: "leader", batchSize: 2, status: "pending", createdAt: Date.now(),
    expiresAt: Date.now()+60000, change:{entity:"request",operation:"update",reason:"Second item"},
  }
  mocks.route.query = {tab:"pending"}
  mocks.initialState = {
    enabled: true, approvalRequired:true, pendingCount:1, nextPendingExpiry:null, guide:{},
    proposals:{view:"pending",page:{items:[leader],nextCursor:null}},
  }
  await mount(false,false)
  const original = mocks.api.getMockImplementation()!
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "proposals/leader") return {...leader,batch:[
      {...leader,id:"first",change:{entity:"request",operation:"delete",reason:"First item"}},
      leader,
    ]}
    if (path === "proposals/leader/decision") return {...leader,status:"applied",batch:[{status:"failed"},{status:"applied"}]}
    return original(path)
  })
  const details=target.querySelector<HTMLDetailsElement>('details[name="workbench-proposal"]')!
  details.open=true
  details.dispatchEvent(new Event("toggle"))
  await vi.waitFor(()=>expect(target.textContent).toContain("First item"))
  expect(target.textContent).toContain("Second item")
  expect(target.textContent).toContain("workbench_mcp.delete_notice")
  button("workbench_mcp.approve").click()
  await vi.waitFor(()=>expect(target.textContent).toContain("workbench_mcp.batch_result"))
  expect(mocks.api.mock.calls.filter(([path])=>path.endsWith("/decision"))).toHaveLength(1)
})
