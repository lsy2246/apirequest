import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, h, type App } from "vue"
import ResultDialog from "../ResultDialog.vue"

const mocks = vi.hoisted(() => ({ api: vi.fn(), fetch: vi.fn(), copy: vi.fn() }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/clipboard", () => ({ useClipboard: () => ({ copy: mocks.copy, copying: false }) }))
vi.mock("~/helpers/native-workbench-history", () => ({
  downloadNativeHistory: vi.fn(),
}))
vi.mock("~/helpers/workbench-history-results", () => ({
  historyResultAPI: mocks.api,
  historyResultURL: (path: string) => `asset://localhost/${path}`,
  formatBytes: (size: string) => `${size} B`,
  pendingHistoryResults: new Map(),
}))

const savedResponse = {
  state: "saved",
  kind: "json",
  size: "17",
  previewLimitKiB: 256,
  metadata: {
    statusCode: 422,
    statusText: "Unprocessable Entity",
    contentType: "application/json",
    headers: [],
  },
  attachments: [],
  canAttach: false,
}
let app: App | undefined
let target: HTMLDivElement
function mount() {
  target = document.createElement("div")
  document.body.append(target)
  app = createApp(ResultDialog, { historyId: "saved-result", method: "POST", endpoint: "https://example.test/demo" })
  app.component("HoppSmartSpinner", { render: () => h("span") })
  app.component("HoppButtonSecondary", {
    props: ["label", "title"],
    setup: (props: { label?: string; title?: string }) =>
      () => h("button", props.label ?? props.title),
  })
  app.mount(target)
  return target
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) { this.open = true },
  })
  vi.stubGlobal("fetch", mocks.fetch)
  Object.assign(window, { __APIREQUEST_NATIVE__: false })
  mocks.api.mockResolvedValue(savedResponse)
  mocks.fetch.mockImplementation(async (_, options: RequestInit) => {
    // The native asset protocol allows reading files but does not return
    // Access-Control-Allow-Credentials, so WebViews reject this combination.
    if (window.__APIREQUEST_NATIVE__ && options.credentials === "include")
      throw new TypeError("Load failed")
    return {
      ok: true,
      text: async () => '{"message":"你好"}',
    }
  })
})
afterEach(() => {
  app?.unmount()
  target?.remove()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal")
  Reflect.deleteProperty(window, "__APIREQUEST_NATIVE__")
})

describe("history response preview", () => {
  it("reads native response files without credentials", async () => {
    Object.assign(window, { __APIREQUEST_NATIVE__: true })
    const target = mount()
    await vi.waitFor(() =>
      expect(target.querySelector("pre")?.textContent).toBe(
        '{\n  "message": "你好"\n}\n'
      )
    )
    expect(target.textContent).not.toContain("存入数据表")
    expect(target.querySelector('[role="alert"]')).toBeNull()
    expect(mocks.fetch).toHaveBeenCalledWith(
      "asset://localhost/saved-result/body",
      expect.objectContaining({ credentials: "omit" })
    )
  })

  it("loads the web response endpoint without session credentials", async () => {
    const target = mount()
    await vi.waitFor(() => expect(target.querySelector("pre")).not.toBeNull())
    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ credentials: "omit" })
    )
  })

  it("shows and copies the entire formatted body without an original-text switch", async () => {
    const target = mount()
    await vi.waitFor(() => expect(target.querySelector("pre")).not.toBeNull())
    const button = (label: string) => [...target.querySelectorAll("button")]
      .find((item) => item.textContent?.trim() === label)!
    expect(target.querySelector("dialog")?.open).toBe(true)
    expect(target.querySelector("header")?.textContent).toContain("https://example.test/demo")
    expect(target.querySelector('[role="tablist"]')).toBeNull()
    expect(button("response.raw")).toBeUndefined()
    expect(target.querySelector("pre")?.textContent).toBe('{\n  "message": "你好"\n}\n')
    button("history_results.copy_body").click()
    expect(mocks.copy).toHaveBeenCalledWith('{\n  "message": "你好"\n}\n')

    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it("does not fetch a body that exceeds the configured preview limit", async () => {
    mocks.api.mockResolvedValueOnce({ ...savedResponse, size: "1025", previewLimitKiB: 1 })
    const target = mount()
    await vi.waitFor(() => expect(target.textContent).toContain("history_results.preview_too_large"))
    expect(target.textContent).toContain("action.download_file")
    expect(target.querySelector("pre")).toBeNull()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it("shows the full response when the configured limit is higher than the old clipping size", async () => {
    const text = JSON.stringify({ content: "x".repeat(300 * 1024) })
    mocks.api.mockResolvedValueOnce({ ...savedResponse, size: String(text.length), previewLimitKiB: 512 })
    mocks.fetch.mockResolvedValueOnce({ ok: true, text: async () => text })
    const target = mount()
    await vi.waitFor(() => expect(target.querySelector("pre")).not.toBeNull())
    expect(JSON.parse(target.querySelector("pre")!.textContent!)).toEqual(JSON.parse(text))
  })

  it("preserves downloads if the server lowers the limit before the body loads", async () => {
    mocks.api.mockResolvedValueOnce({ ...savedResponse, size: "1025" })
    mocks.fetch.mockResolvedValueOnce({
      status: 413,
      json: async () => ({ code: "HISTORY_PREVIEW_TOO_LARGE", limitKiB: 1 }),
    })
    const target = mount()
    await vi.waitFor(() => expect(target.textContent).toContain("history_results.preview_too_large"))
    expect(target.textContent).toContain("action.download_file")
    expect(target.querySelector("pre")).toBeNull()
    expect(target.querySelector('[role="alert"]')).toBeNull()
  })

  it("expands headers and attachments without hiding the response body", async () => {
    mocks.api.mockResolvedValueOnce({
      ...savedResponse,
      metadata: { ...savedResponse.metadata, headers: [
        { key: "content-type", value: "application/json" },
        { key: "x-example", value: "one" },
        { key: "x-example", value: "two" },
      ] },
      attachments: [{ id: "attachment", name: "fixture.txt", size: "12", contentType: "text/plain" }],
    })
    const target = mount()
    await vi.waitFor(() => expect(target.querySelector("pre")).not.toBeNull())
    const headers = target.querySelector<HTMLDetailsElement>('[data-testid="history-response-headers"]')!
    const files = target.querySelector<HTMLDetailsElement>('[data-testid="history-response-files"]')!
    expect(headers.open).toBe(false)
    expect(files.open).toBe(false)
    const copyHeaders = [...target.querySelectorAll("button")]
      .find((button) => button.textContent === "history_results.copy_headers")!
    copyHeaders.click()
    expect(headers.open).toBe(false)
    expect(mocks.copy).toHaveBeenCalledWith("content-type: application/json\nx-example: one\nx-example: two")
    headers.querySelector("summary")!.click()
    files.querySelector("summary")!.click()
    expect(headers.open).toBe(true)
    expect(headers.querySelector("dd")?.textContent).toBe("application/json")
    expect(files.open).toBe(true)
    expect(files.textContent).toContain("fixture.txt")
    expect(target.querySelector("pre")?.textContent).toContain('"message"')
  })

  it("reports an unreadable response while preserving its metadata", async () => {
    mocks.fetch.mockRejectedValueOnce(new TypeError("Load failed"))
    const target = mount()
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"]')?.textContent).toContain(
        "history_results.error"
      )
    )
    expect(target.textContent).toContain("422 Unprocessable Entity")
  })
  it("explains when a saved response body is gone", async () => {
    mocks.fetch.mockResolvedValueOnce({ ok: false, status: 404 })
    const target = mount()
    await vi.waitFor(() =>
      expect(target.textContent).toContain("history_results.body_missing")
    )
    expect(target.textContent).toContain("422 Unprocessable Entity")
    expect(target.textContent).not.toContain("history_results.error")
    expect(target.textContent).not.toContain("action.download_file")
    expect(target.textContent).not.toContain("action.retry")
  })

  it("retries a failed detail load and clears the error", async () => {
    mocks.api.mockRejectedValueOnce(new Error("offline"))
    const target = mount()
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"]')).not.toBeNull()
    )
    const retry = target.querySelector(
      '[role="alert"] button'
    ) as HTMLButtonElement
    expect(retry.textContent).toBe("action.retry")
    retry.click()
    await vi.waitFor(() =>
      expect(target.querySelector("pre")?.textContent).toBe(
        '{\n  "message": "你好"\n}\n'
      )
    )
    expect(mocks.api).toHaveBeenCalledTimes(2)
    expect(target.querySelector('[role="alert"]')).toBeNull()
    expect(target.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it("retries a failed preview without refetching response metadata", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("offline"))
    const target = mount()
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"] button')).not.toBeNull()
    )
    ;(
      target.querySelector('[role="alert"] button') as HTMLButtonElement
    ).click()
    await vi.waitFor(() =>
      expect(target.querySelector("pre")?.textContent).toBe(
        '{\n  "message": "你好"\n}\n'
      )
    )
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.api).toHaveBeenCalledTimes(1)
    expect(target.querySelector('[role="alert"]')).toBeNull()
    expect(target.textContent).toContain("422 Unprocessable Entity")
  })
})
