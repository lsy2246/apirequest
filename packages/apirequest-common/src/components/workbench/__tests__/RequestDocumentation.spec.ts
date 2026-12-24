/* eslint-disable vue/one-component-per-file */
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue"
import { getDefaultRESTRequest, type HoppRESTRequest } from "@apirequest/data"
import RequestDocumentation from "../RequestDocumentation.vue"
import RequestPreview from "~/components/collections/documentation/RequestPreview.vue"
import RequestBody from "~/components/collections/documentation/sections/RequestBody.vue"
import ResponseExamples from "~/components/collections/documentation/sections/Response.vue"
import MarkdownEditor from "~/components/collections/documentation/MarkdownEditor.vue"
import { mergeCurlRequest } from "~/helpers/curl/merge-request"

const services = vi.hoisted(() => ({
  setRequestDocumentation: vi.fn(),
  createNewTab: vi.fn(),
  getEnvironmentByKey: vi.fn(),
}))
vi.mock("dioc/vue", () => ({ useService: () => services }))
vi.mock("~/modules/dioc", () => ({ getService: () => services }))
vi.mock("~/services/tab/workspace-tabs", () => ({
  WorkspaceTabsService: class {},
}))
vi.mock("~/services/team-collection.service", () => ({
  TeamCollectionsService: class {},
}))
vi.mock("~/services/documentation.service", () => ({
  DocumentationService: class {},
}))
vi.mock("~/services/current-environment-value.service", () => ({
  CurrentValueService: class {},
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/toast", () => ({
  useToast: () => ({ success: vi.fn() }),
}))
vi.mock("~/platform", () => ({ platform: {} }))
vi.mock("~/newstore/collections", () => ({
  cascadeParentCollectionForProperties: vi.fn(),
}))
vi.mock("~/newstore/environments", () => ({
  getCurrentEnvironment: () => ({ id: "env" }),
}))
vi.mock("~/components/collections/documentation/sections/CurlView.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return {
    __esModule: true,
    default: defineComponent({
      props: { request: { type: Object, required: true }, eager: Boolean },
      setup: (props) => () => h("pre", { class: "curl", "data-eager": props.eager }, props.request.endpoint),
    }),
  }
})

let app: App | undefined
afterEach(() => {
  app?.unmount()
  vi.clearAllMocks()
})

describe("request documentation in the editor", () => {
  it("edits the request draft, follows cURL updates, and returns to the same debug tab", async () => {
    const request = ref<HoppRESTRequest>({
      ...getDefaultRESTRequest(),
      endpoint: "https://example.com/users",
      description: "Original documentation",
    })
    const debug = vi.fn()
    const target = document.createElement("div")
    app = createApp({
      render: () =>
        h(RequestDocumentation, {
          modelValue: request.value,
          environmentVariables: [],
          "onUpdate:modelValue": (value) => {
            request.value = value
          },
          onDebug: debug,
        }),
    })
    app.component("CollectionsDocumentationRequestPreview", RequestPreview)
    app.component("CollectionsDocumentationMarkdownEditor", MarkdownEditor)
    app.component(
      "HoppButtonSecondary",
      defineComponent({
        props: ["label"],
        setup: (props) => () => h("button", props.label),
      })
    )
    app.component(
      "HoppSmartItem",
      defineComponent({
        setup: () => () => h("button", { class: "debug" }, "Debug"),
      })
    )
    for (const name of [
      "Auth",
      "Headers",
      "Parameters",
      "Variables",
      "RequestBody",
      "Response",
    ]) {
      app.component(
        `CollectionsDocumentationSections${name}`,
        defineComponent({
          setup: () => () => h("div"),
        })
      )
    }
    app.mount(target)
    expect(target.querySelector(".curl")?.getAttribute("data-eager")).toBe("true")
    const heading = target.querySelector("h2")
    expect(heading?.textContent).toBe("documentation.request_url")
    expect(heading?.nextElementSibling?.querySelector("span")?.textContent?.trim()).toBe("https://example.com/users")
    await nextTick()

    target.querySelector<HTMLElement>(".markdown-content")!.click()
    await nextTick()
    const editor = target.querySelector<HTMLTextAreaElement>("textarea")!
    editor.value = "Updated documentation"
    editor.dispatchEvent(new Event("input"))
    editor.dispatchEvent(new Event("blur"))
    await nextTick()
    expect(request.value.description).toBe("Updated documentation")
    expect(services.setRequestDocumentation).not.toHaveBeenCalled()

    request.value = mergeCurlRequest(request.value, {
      ...getDefaultRESTRequest(),
      endpoint: "https://example.com/new-users",
      method: "POST",
    })
    await vi.waitFor(() => {
      expect(target.querySelector(".curl")?.textContent).toBe(
        "https://example.com/new-users"
      )
    })
    expect(target.querySelector(".markdown-content")!.textContent).toContain(
      "Updated documentation"
    )

    target.querySelector<HTMLButtonElement>(".debug")!.click()
    expect(debug).toHaveBeenCalledOnce()
    expect(services.createNewTab).not.toHaveBeenCalled()
    expect(Array.from(target.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "request.save"
    )).toBe(false)
  })
})

it("切换响应示例只更新响应，地址、请求体和代码始终使用接口定义", async () => {
  const sample = (name: string, position = 2) => ({
    name, code: 200, status: "OK", headers: [], body: name + "-output", position,
    description: name + "-description",
    originalRequest: {
      ...getDefaultRESTRequest(), endpoint: "https://fixture.test/" + name,
      body: { contentType: "text/plain" as const, body: name + "-input" },
    },
  })
  const request = { ...getDefaultRESTRequest(), endpoint: "https://fixture.test/design",
    body: { contentType: "text/plain" as const, body: "design-input" }, responses: {
    first: sample("first", 1), second: sample("second", 0),
    unpublished: { ...sample("unpublished"), published: false },
  } }
  app = createApp(RequestPreview, { request, publicPage: true, readOnly: true })
  for (const name of ["HoppSmartItem", "CollectionsDocumentationMarkdownEditor",
    "CollectionsDocumentationSectionsHeaders", "CollectionsDocumentationSectionsParameters"])
    app.component(name, () => h("div"))
  app.component("CollectionsDocumentationSectionsRequestBody", {
    props: ["body"], template: "<span>{{ body.body }}</span>",
  })
  app.component("CollectionsDocumentationSectionsResponse", ResponseExamples)
  app.component("HoppSmartTabs", {
    template: '<div><slot /><slot name="actions" /></div>',
  })
  app.component("HoppSmartTab", { template: "<section><slot /></section>" })
  const el = document.createElement("div")
  app.mount(el)
  await vi.waitFor(() => expect(el.querySelector(".curl")?.textContent).toBe("https://fixture.test/design"))
  const heading = el.querySelector("h2")
  expect(heading?.textContent).toBe("documentation.request_url")
  expect(heading?.nextElementSibling?.querySelector("span")?.textContent?.trim()).toBe("https://fixture.test/design")
  expect(el.textContent).toContain("design-input")
  expect(el.textContent).not.toContain("second-input")
  expect(el.textContent).toContain("second-output")
  expect(el.textContent).not.toContain("first-output")
  expect(el.textContent).toContain("unpublished")
  const selector = el.querySelector('h2 + div > [role="group"]')!
  expect(selector.querySelector('[aria-pressed="true"]')?.textContent).toContain("second")
  expect(el.querySelector("button")).toBe(selector.querySelector("button"))
  expect(el.textContent).not.toContain("second-description")
  const buttons = Array.from(selector.querySelectorAll("button"))
  expect(buttons.map((button) => button.textContent?.trim())).toEqual([
    "200 · second",
    "200 · first",
    "200 · unpublished",
  ])
  const [second, first] = buttons
  first.click()
  await nextTick()
  expect(heading?.nextElementSibling?.querySelector("span")?.textContent?.trim()).toBe("https://fixture.test/design")
  expect(el.querySelector(".curl")?.textContent).toBe("https://fixture.test/design")
  expect(el.textContent).toContain("design-input")
  expect(el.textContent).not.toContain("first-input")
  expect(el.textContent).toContain("first-output")
  expect(el.textContent).not.toContain("second-output")
  expect(first.getAttribute("aria-pressed")).toBe("true")
  expect(el.textContent).not.toContain("first-description")
  second.click()
  await nextTick()
  expect(second.getAttribute("aria-pressed")).toBe("true")
  expect(el.textContent).not.toContain("first-description")
  expect(el.textContent).toContain("second-output")
})

it("请求体高亮保留原文，JSON 里的 HTML 只作为文本展示", () => {
  const body = '{"value":"<b>literal</b>","stream":true}'
  app = createApp(RequestBody, { body: { contentType: "application/json", body } })
  app.component("HoppSmartItem", () => h("button"))
  const el = document.createElement("div")
  app.mount(el)
  expect(el.querySelector("pre")?.textContent).toBe(body)
  expect(el.querySelector("pre b")).toBeNull()
  expect(el.querySelector(".hljs-attr")?.textContent).toBe('"value"')
})

it("默认展示成功响应，只有一个示例时不显示切换按钮", async () => {
  const failure = { name: "Bad request", code: 400, position: 0, body: "failure", headers: [] }
  const success = { name: "Accepted", code: 202, position: 1, body: "success", headers: [] }
  const single = ref(false)
  app = createApp({
    template: '<ResponseExamples :responses="responses" />',
    setup: () => ({ get responses() { return single.value ? { failure } : { failure, success } } }),
  })
  app.component("ResponseExamples", ResponseExamples)
  app.component("HoppSmartTabs", { template: "<div><slot /></div>" })
  app.component("HoppSmartTab", { template: "<section><slot /></section>" })
  const el = document.createElement("div")
  app.mount(el)
  expect(el.querySelector('[aria-pressed="true"]')?.textContent).toContain("202")
  expect(el.querySelector("pre")?.textContent).toBe("success")
  single.value = true
  await nextTick()
  expect(el.querySelector('[role="group"]')).toBeNull()
  expect(el.textContent).toContain("400 · Bad request")
  expect(el.querySelector("pre")?.textContent).toBe("failure")
})
