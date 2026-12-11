import { afterEach, expect, it, vi } from "vitest"
import { createApp, h, ref, type App, type Ref } from "vue"
import { getDefaultRESTRequest } from "@apirequest/data"
import ResponseBodyRenderer from "../ResponseBodyRenderer.vue"
import StoredResponseBody from "../StoredResponseBody.vue"

const mocks = vi.hoisted(() => ({ download: vi.fn(), getLimit: vi.fn(), getLenses: vi.fn() }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/helpers/service-capacity", () => ({
  useResponsePreviewLimit: () => ({ previewLimitKiB: ref(mocks.getLimit()), checkingPreviewLimit: ref(false) }),
}))
vi.mock("~/composables/lens-actions", () => ({
  useDownloadResponse: (_contentType: unknown, body: Ref<string | ArrayBuffer>) => ({
    downloadResponse: () => mocks.download(body.value),
  }),
}))
vi.mock("~/helpers/lenses/lenses", () => ({
  getSuitableLenses: mocks.getLenses,
  getLensRenderers: () => ({
    json: { render: () => h("pre", "formatted-json") },
    raw: { render: () => h("pre", "text-body") },
    imageres: { render: () => h("img") },
  }),
}))

let app: App | undefined
function mount(component: typeof ResponseBodyRenderer | typeof StoredResponseBody, props: Record<string, unknown>) {
  const target = document.createElement("div")
  app = createApp(component, props)
  app.component("HoppSmartTabs", { template: "<div><slot /></div>" })
  app.component("HoppSmartTab", {
    props: ["id", "info"],
    template: '<section :data-tab="id" :data-info="info"><slot /></section>',
  })
  app.component("HoppButtonSecondary", { props: ["label"], template: "<button>{{ label }}</button>" })
  app.component("LensesHeadersRenderer", { render: () => null })
  app.component("HttpTestResult", { render: () => null })
  app.mount(target)
  return target
}
function restDocument(body: ArrayBuffer) {
  const request = getDefaultRESTRequest()
  return {
    type: "request",
    request,
    response: {
      type: "success",
      headers: [{ key: "Content-Type", value: "application/json" }],
      body,
      req: request,
    },
  }
}
afterEach(() => {
  app?.unmount()
  vi.clearAllMocks()
})

it("keeps the live body download complete and keeps headers and test results available", () => {
  mocks.getLimit.mockReturnValue(1)
  const bytes = new Uint8Array(1025).fill(120)
  const target = mount(ResponseBodyRenderer, { document: restDocument(bytes.buffer), isEditable: false, tabId: "rest" })
  expect(target.querySelector("pre")).toBeNull()
  expect(target.querySelector('[data-tab="headers"]')).not.toBeNull()
  expect(target.querySelector('[data-tab="headers"]')?.hasAttribute("data-info")).toBe(false)
  expect(target.querySelector('[data-tab="results"]')).not.toBeNull()
  target.querySelector<HTMLButtonElement>('[data-tab="body"] button')!.click()
  expect(mocks.download).toHaveBeenCalledWith(bytes.buffer)
})

it.each([
  { format: "JSON", renderers: [{ renderer: "raw" }, { renderer: "json" }], selector: "pre", content: "formatted-json" },
  { format: "text", renderers: [{ renderer: "raw" }], selector: "pre", content: "text-body" },
  { format: "image", renderers: [{ renderer: "imageres" }, { renderer: "raw" }], selector: "img", content: "" },
])("keeps one body tab for $format and the separate response headers", ({ renderers, selector, content }) => {
  mocks.getLimit.mockReturnValue(1)
  mocks.getLenses.mockReturnValue(renderers)
  const target = mount(ResponseBodyRenderer, {
    document: restDocument(new TextEncoder().encode('{"ok":true}').buffer),
    isEditable: false,
    tabId: "rest",
  })
  expect(target.querySelector(`[data-tab="body"] ${selector}`)?.textContent).toBe(content)
  expect([...target.querySelectorAll("[data-tab]")].map((tab) => tab.getAttribute("data-tab")))
    .toEqual(["body", "headers", "results"])
})

it("compares archived binary bodies by decoded bytes and downloads the original bytes", () => {
  mocks.getLimit.mockReturnValue(1)
  const original = "x".repeat(1025)
  const target = mount(StoredResponseBody, { body: btoa(original), encoding: "base64" })
  expect(target.querySelector("pre")).toBeNull()
  target.querySelector("button")!.click()
  expect(new TextDecoder().decode(mocks.download.mock.calls[0][0])).toBe(original)
})

it("leaves a truncated recording out of the preview and download actions", () => {
  mocks.getLimit.mockReturnValue(1)
  const target = mount(StoredResponseBody, { body: "partial", incomplete: true })
  expect(target.textContent).toContain("history_results.incomplete_body")
  expect(target.querySelector("pre, button")).toBeNull()
})
