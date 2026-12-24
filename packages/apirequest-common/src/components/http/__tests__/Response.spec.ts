import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createApp,
  defineComponent,
  h,
  nextTick,
  reactive,
  type App,
} from "vue"
import { getDefaultRESTRequest } from "~/helpers/rest/default"
import type { HoppRequestDocument } from "~/helpers/tab/document"
import {
  LATEST_RESPONSE_NAME,
} from "~/helpers/tab/saved-response"
import Response from "../Response.vue"

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}))
vi.mock("~/newstore/collections", () => ({ editRESTRequest: mocks.save }))
vi.mock("~/composables/toast", () => ({ useToast: () => mocks }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/helpers/actions", () => ({ invokeAction: vi.fn() }))
let app: App
let target: HTMLElement
let doc: HoppRequestDocument
beforeEach(() => vi.resetAllMocks())
afterEach(() => app?.unmount())
async function mount(type: "success" | "fail" = "success") {
  const request = { ...getDefaultRESTRequest(), name: "Example" }
  doc = reactive({
    type: "request",
    request,
    isDirty: false,
    saveContext: {
      originLocation: "user-collection",
      folderPath: "0",
      requestIndex: 0,
    },
    response: {
      type,
      req: request,
      headers: [],
      body: new TextEncoder().encode('{"ok":false}').buffer,
      statusCode: type === "success" ? 200 : 500,
      statusText: type === "success" ? "OK" : "Server Error",
      meta: { responseSize: 12, responseDuration: 10 },
    },
  }) as HoppRequestDocument
  target = document.createElement("div")
  app = createApp(Response, { document: doc, tabId: "test", isEmbed: false })
  app.component("HttpResponseMeta", { render: () => h("div", { id: "meta" }) })
  app.component(
    "LensesResponseBodyRenderer",
    defineComponent({
      emits: ["save-as-example"],
      setup:
        (_, { emit }) =>
        () =>
          h(
            "button",
            { id: "open", onClick: () => emit("save-as-example") },
            "Save"
          ),
    })
  )
  app.component(
    "HttpSaveResponseName",
    defineComponent({
      props: ["show", "responseName", "hasSameNameResponse"],
      emits: ["submit"],
      setup:
        (props, { emit }) =>
        () =>
          props.show
            ? h(
                "section",
                {
                  id: "dialog",
                  "data-duplicate": String(props.hasSameNameResponse),
                },
                [
                  h("input", { value: props.responseName }),
                  h(
                    "button",
                    { id: "submit", onClick: () => emit("submit") },
                    "Submit"
                  ),
                ]
              )
            : null,
    })
  )
  app.mount(target)
  target.querySelector<HTMLButtonElement>("#open")!.click()
  await nextTick()
}
const submit = async () => {
  target.querySelector<HTMLButtonElement>("#submit")!.click()
  await nextTick()
}
it.each(["success", "fail"] as const)("响应状态下方直接显示响应内容 (%s)", async (type) => {
  await mount(type)
  expect(target.querySelector("#meta")?.nextElementSibling?.id).toBe("open")
})

describe("response example failure recovery", () => {
  it("keeps the name without creating a phantom example on failed save, then retries", async () => {
    await mount()
    mocks.save.mockImplementationOnce(() => {
      throw new Error("Save failed")
    })
    await submit()
    expect(mocks.error).toHaveBeenCalledWith("ui_detail.save_failed")
    expect(target.querySelector<HTMLInputElement>("input")?.value).toBe(
      "Example"
    )
    expect(
      target.querySelector("#dialog")?.getAttribute("data-duplicate")
    ).toBe("false")
    expect(doc.request.responses.Example).toBeUndefined()
    await submit()
    expect(target.querySelector("#dialog")).toBeNull()
    expect(doc.request.responses.Example.body).toBe('{"ok":false}')
    expect(mocks.success).toHaveBeenCalledOnce()
  })
  it("保存发送时输入与结果，保留接口原始设计和后续的调试编辑", async () => {
    await mount()
    doc.request.endpoint = "/design"
    doc.sentRequest = { ...getDefaultRESTRequest(), endpoint: "/sent" }
    doc.debugRequest = { ...getDefaultRESTRequest(), endpoint: "/newer" }
    await submit()
    expect(doc.request.responses.Example.originalRequest.endpoint).toBe("/sent")
    expect(doc.request.endpoint).toBe("/design")
    expect(doc.debugRequest.endpoint).toBe("/newer")
  })
  it("同名更新保留顺序和说明，仅替换配对请求与响应", async () => {
    await mount()
    await submit()
    Object.assign(doc.request.responses.Example, {
      description: "内部示例", position: 2, body: "old",
    })
    doc.sentRequest = { ...getDefaultRESTRequest(), endpoint: "/updated" }
    target.querySelector<HTMLButtonElement>("#open")!.click()
    await nextTick()
    expect(target.querySelector("#dialog")?.getAttribute("data-duplicate")).toBe("true")
    await submit()
    expect(doc.request.responses.Example).toMatchObject({
      description: "内部示例", position: 2,
      originalRequest: { endpoint: "/updated" }, body: '{"ok":false}',
    })
  })
  it("saves an HTTP error response with its status and body", async () => {
    await mount("fail")
    await submit()
    expect(mocks.save).toHaveBeenCalledWith(
      "0",
      0,
      expect.objectContaining({
        responses: {
          Example: expect.objectContaining({ code: 500, body: '{"ok":false}' }),
        },
      })
    )
  })
  it("retains the dialog if the request loses its save location", async () => {
    await mount()
    doc.saveContext = undefined
    await submit()
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith("ui_detail.save_failed")
    expect(target.querySelector("#dialog")).not.toBeNull()
  })
  it("调试成功或失败都只保存明确命名的示例，示例请求保持独立", async () => {
    await mount("fail")
    doc.request.preRequestScript = "prepare()"
    doc.request.body = { contentType: "text/plain", body: "original" }
    await submit()
    doc.request.body.body = "changed"
    expect(doc.request.responses.Example.originalRequest.body.body).toBe("original")
    expect(doc.request.responses.Example.code).toBe(500)
    expect(doc.request.responses[LATEST_RESPONSE_NAME]).toBeUndefined()
    expect(doc.request.preRequestScript).toBe("prepare()")
  })
})
