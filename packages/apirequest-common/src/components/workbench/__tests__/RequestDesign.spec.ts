import { afterEach, expect, it, vi } from "vitest"
import { createApp, h, nextTick, reactive, type App } from "vue"
import { getDefaultRESTRequest, HoppRESTRequest, namedExamples } from "@apirequest/data"
import RequestDesign from "../RequestDesign.vue"
import ResponseExamples from "~/components/collections/documentation/sections/Response.vue"

import { LATEST_RESPONSE_NAME } from "~/helpers/tab/saved-response"

vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/clipboard", () => ({
  useClipboard: () => ({ copy: vi.fn() }),
}))
vi.mock("~/helpers/actions", () => ({
  defineActionHandler: vi.fn(),
  invokeAction: vi.fn(),
}))
vi.mock("~/helpers/request-option-components", () => ({
  getRequestOptionComponent: () => () => null,
}))
let app: App
afterEach(() => app.unmount())

function mount(design: boolean, drag = false, exampleIntent?: import("~/helpers/tab/document").ExampleIntent) {
  const request = reactive(getDefaultRESTRequest())
  request.preRequestScript = "prepare()"
  request.testScript = "check()"
  request.responses = Object.fromEntries(
    ["正常结果", "空结果", LATEST_RESPONSE_NAME].map((name) => [
      name,
      {
        name,
        code: 200,
        status: "OK",
        headers: [],
        body: name,
        originalRequest: { ...request },
      },
    ])
  )
  app = design
    ? createApp(RequestDesign, { modelValue: request, envs: [], exampleIntent })
    : createApp(ResponseExamples, {
        responses: request.responses,
      })
  // 调用拖拽组件的排序方法，验证它发出的更新确实写回请求。
  let move: ((from: number, to: number) => void) | undefined
  if (drag) app.mixin({
    mounted() {
      if (this.$options.name === "draggable")
        move = (this as unknown as { updatePosition: typeof move }).updatePosition
    },
  })
  app.component("CollectionsDocumentationSectionsResponse", ResponseExamples)
  app.component("HoppSmartTabs", {
    template: '<div><slot /><slot name="actions" /></div>',
  })
  app.component("HoppSmartTab", {
    props: ["label"],
    template: "<section><b>{{ label }}</b><slot /></section>",
  })
  for (const name of [
    "HttpParameters",
    "HoppSmartItem",
    "HoppButtonSecondary",
    "CollectionsDocumentationMarkdownEditor",
  ])
    app.component(name, () => h("div"))
  const el = document.createElement("div")
  app.mount(el)
  return { el, request, move }
}
it("路径占位符和 JSON 正文保留原值，查询区只计入查询参数", async () => {
  const { el, request } = mount(true)
  request.endpoint = "/orders/{id}/:item"
  request.body = { contentType: "application/json", body: '{"model":"a"}' }
  await nextTick()
  const params = el.querySelector<HTMLDetailsElement>(".input-section")!
  expect(params.open).toBe(false)
  expect(params.querySelector(".section-count")).toBeNull()
  expect(el.textContent).not.toMatch(/路径参数|字段说明/)
  expect(request.body.body).toBe('{"model":"a"}')
  request.endpoint += "?limit=10"
  await nextTick()
  expect(params.querySelector(".section-count")?.textContent).toBe("1")
  expect(request.endpoint).toBe("/orders/{id}/:item?limit=10")
})

it("响应示例直接编辑 JSON 正文，省去字段说明折叠区", async () => {
  const { el, request } = mount(true)
  request.responses["正常结果"].body = '{"id":123}'
  await nextTick()
  expect(el.querySelector("textarea")?.value).toBe('{"id":123}')
  expect(el.textContent).not.toContain("字段说明")
})
it("目录复制命令与设计共用示例编辑器，保留其余未保存输入", async () => {
  const {request}=mount(true,false,{action:"copy",key:"正常结果"})
  await nextTick()
  expect(namedExamples(request.responses)).toHaveLength(3)
  expect(request.responses["正常结果 workbench.response_copy"].body).toBe("正常结果")
  expect(request.responses["空结果"].body).toBe("空结果")
})
it("拖动标签后顺序可保存，当前编辑的示例保持选中", async () => {
  const { el, request, move } = mount(true, true)
  expect(move).toBeTypeOf("function")
  move!(1, 0)
  await nextTick()
  const labels = Array.from(el.querySelectorAll("button[aria-pressed]"))
  expect(labels[0].textContent).toContain("空结果")
  expect(labels[1].getAttribute("aria-pressed")).toBe("true")
  expect(request.responses["空结果"].position).toBe(0)
  expect(request.responses["正常结果"].position).toBe(1)
  expect(request.responses[LATEST_RESPONSE_NAME].position).toBeUndefined()
})
it("shows one request body and distinct named expected responses, keeping scripts in debug", () => {
  const { el, request } = mount(true)
  expect(el.textContent).toContain("workbench.expected_responses")
  expect(el.textContent).not.toContain("draft.open")
  expect(el.textContent).not.toContain("links.createMock")
  expect(el.textContent).not.toContain("links.createCase")
  expect(el.textContent).not.toMatch(/draft\.(notes|earlier|later|default|include)/)
  expect(el.textContent).toContain("200 · 正常结果")
  expect(el.textContent).toContain("200 · 空结果")
  expect(el.textContent?.match(/tab\.body/g)).toHaveLength(1)
  expect(el.textContent).not.toMatch(
    /request_script|response\.latest|__workbench_latest_response__/
  )
  expect(request.preRequestScript).toBe("prepare()")
  expect(request.testScript).toBe("check()")
})
it("adds, edits, duplicates and removes expected responses in the draft", async () => {
  const { el, request } = mount(true)
  const click = async (label: string) => {
    const button = Array.from(el.querySelectorAll("button")).find(
      (item) =>
        item.textContent?.trim() === label ||
        item.getAttribute("aria-label") === label
    )
    expect(button).toBeDefined()
    button!.click()
    await nextTick()
  }
  await click("workbench.add_response")
  const input = el.querySelector<HTMLInputElement>(
    'input[aria-label="workbench.response_name"]'
  )!
  input.value = "限流"
  input.dispatchEvent(new Event("input"))
  await nextTick()
  const code = el.querySelector<HTMLInputElement>('input[type="number"]')!
  code.value = "429"
  code.dispatchEvent(new Event("input"))
  const body = el.querySelector("textarea")!
  body.value = "retry later"
  body.dispatchEvent(new Event("input"))
  await nextTick()
  expect(request.responses["限流"]).toMatchObject({
    code: 429,
    body: "retry later",
  })
  await click("action.duplicate")
  const copy = request.responses["限流 workbench.response_copy"]
  expect(copy.headers).not.toBe(request.responses["限流"].headers)
  await click("response.headers")
  await click("workbench.add_header")
  expect(copy.headers.length).toBe(2)
  await click("action.delete")
  expect(request.responses["限流 workbench.response_copy"]).toBeUndefined()
  expect(request.responses["限流"].headers.length).toBe(1)
  expect(request.responses[LATEST_RESPONSE_NAME]).toBeDefined()
})
it("响应头说明可以保存和清空，不给其他行补字段", async () => {
  const { el, request } = mount(true)
  const sample = request.responses["正常结果"]
  sample.headers = [
    { key: "Content-Type", value: "text/event-stream" },
    { key: "X-Trace", value: "trace" },
  ]
  await nextTick()
  Array.from(el.querySelectorAll("button"))
    .find((button) => button.textContent?.trim() === "response.headers")!
    .click()
  await nextTick()
  const field = el.querySelector<HTMLInputElement>(
    'input[aria-label="documentation.description"]'
  )!
  field.value = "SSE 流式响应"
  field.dispatchEvent(new Event("input"))
  await nextTick()
  const saved = HoppRESTRequest.parse(request).responses["正常结果"]
  expect(saved.headers[0].description).toBe("SSE 流式响应")
  expect(saved.headers[1]).not.toHaveProperty("description")
  field.value = ""
  field.dispatchEvent(new Event("input"))
  await nextTick()
  expect(sample.headers[0]).not.toHaveProperty("description")
})

it("阅读时只在当前响应头有说明字段时展示说明列", async () => {
  const { el, request } = mount(false)
  const headers = request.responses["正常结果"].headers
  headers.push({ key: "Content-Type", value: "text/event-stream" })
  await nextTick()
  expect(el.querySelectorAll("thead th")).toHaveLength(2)
  headers.push({ key: "X-Trace", value: "trace", description: "跟踪编号" })
  await nextTick()
  expect(el.querySelectorAll("thead th")).toHaveLength(3)
  expect(el.querySelectorAll("tbody td")).toHaveLength(6)
  expect(el.querySelector("tbody")?.textContent).toContain("跟踪编号")
})

it("picks a status from the menu and keeps the numeric field editable", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  const { el, request } = mount(true)
  document.body.append(el)
  try {
    const trigger = el.querySelector<HTMLButtonElement>('[role="combobox"]')!
    trigger.focus()
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    )
    await vi.waitFor(() => {
      expect(
        document.querySelector('[role="option"][data-state="checked"]')
          ?.textContent
      ).toContain("200")
    })
    const option = Array.from(
      document.querySelectorAll('[role="option"]')
    ).find((row) => row.textContent?.includes("Not Found"))!
    option.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    )
    await nextTick()
    const input = el.querySelector<HTMLInputElement>('input[type="number"]')!
    await vi.waitFor(() => expect(input.value).toBe("404"))
    const message = el.querySelector<HTMLInputElement>(
      'input[aria-label="workbench.status_message"]'
    )!
    expect(message.value).toBe("Not Found")
    expect(request.responses["正常结果"]).toMatchObject({
      code: 404,
      status: "Not Found",
    })
    input.value = "799"
    input.dispatchEvent(new Event("input"))
    await nextTick()
    expect(message.value).toBe("")
    expect(request.responses["正常结果"]).toMatchObject({
      code: 799,
      status: "",
    })
  } finally {
    el.remove()
    vi.unstubAllGlobals()
  }
})
it("keeps a custom status message when the code changes and saves it per response", async () => {
  const { el, request } = mount(true)
  const message = el.querySelector<HTMLInputElement>(
    'input[aria-label="workbench.status_message"]'
  )!
  const code = el.querySelector<HTMLInputElement>('input[type="number"]')!
  code.value = "201"
  code.dispatchEvent(new Event("input"))
  await nextTick()
  expect(message.value).toBe("Created")
  message.value = "订单创建成功"
  message.dispatchEvent(new Event("input"))
  code.value = "799"
  code.dispatchEvent(new Event("input"))
  await nextTick()
  expect(message.value).toBe("订单创建成功")
  const saved = HoppRESTRequest.parse(request)
  expect(saved.responses["正常结果"]).toMatchObject({
    code: 799,
    status: "订单创建成功",
  })
  expect(saved.responses["空结果"].status).toBe("OK")
  message.value = ""
  message.dispatchEvent(new Event("input"))
  expect(request.responses["正常结果"].status).toBe("")
})
it("accepts custom integer status codes from 1 to 999 and keeps the last valid value", async () => {
  const { el, request } = mount(true)
  const code = el.querySelector<HTMLInputElement>('input[type="number"]')!
  for (const value of [
    "1",
    "77",
    "799",
    "999",
    "0",
    "-1",
    "3.5",
    "1000",
    "",
    "1e2",
  ]) {
    code.value = value
    code.dispatchEvent(new Event("input"))
    code.dispatchEvent(new Event("blur"))
    await nextTick()
    const expected = ["1", "77", "799", "999"].includes(value)
      ? Number(value)
      : 999
    expect(code.value).toBe(String(expected))
    expect(HoppRESTRequest.parse(request).responses["正常结果"].code).toBe(
      expected
    )
  }
})
it("allows clearing a label and reusing another label without overwriting an example", async () => {
  const { el, request } = mount(true)
  const input = el.querySelector<HTMLInputElement>(
    'input[aria-label="workbench.response_name"]'
  )!
  for (const name of ["", "空结果"]) {
    input.value = name
    input.dispatchEvent(new Event("input"))
    await nextTick()
    input.dispatchEvent(new Event("blur"))
    expect(el.querySelector('[role="alert"]')).toBeNull()
    expect(input.value).toBe(name)
    expect(Object.values(request.responses)).toHaveLength(3)
    expect(
      Object.values(request.responses).find((r) => r.body === "正常结果")?.name
    ).toBe(name)
    expect(request.responses["空结果"].body).toBe("空结果")
  }
  expect(el.textContent?.match(/200 · 空结果/g)).toHaveLength(2)
})
it("displays the saved status message in the shared documentation", async () => {
  const { el, request } = mount(false)
  request.responses["正常结果"].status = "自定义消息"
  await nextTick()
  expect(el.textContent).toContain("200 - 自定义消息")
})
it("labels saved examples with the same status code in documentation", () => {
  const { el } = mount(false)
  expect(el.textContent).toContain("200 · 正常结果")
  expect(el.textContent).toContain("200 · 空结果")
  expect(el.textContent).not.toContain("response.latest")
  expect(el.textContent).not.toContain(LATEST_RESPONSE_NAME)
})

it("复制响应示例时保留原请求，支持键盘调整顺序", async () => {
  const { el, request } = mount(true)
  request.responses["正常结果"].originalRequest.endpoint = "/orders/42"
  el.querySelector<HTMLButtonElement>('button[aria-label="action.duplicate"]')!.click()
  await nextTick()
  const copy = request.responses["正常结果 workbench.response_copy"]
  expect(copy.originalRequest.endpoint).toBe("/orders/42")
  copy.originalRequest.endpoint = "/orders/43"
  expect(request.responses["正常结果"].originalRequest.endpoint).toBe("/orders/42")
  const button = el.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!
  for (let i = 0; i < 2; i++) {
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }))
    await nextTick()
  }
  expect(copy.position).toBe(0)
  const saved = JSON.parse(JSON.stringify(request.responses))
  expect(namedExamples(saved)[0][0]).toBe("正常结果 workbench.response_copy")
  expect(saved[LATEST_RESPONSE_NAME].position).toBeUndefined()
})

it("响应示例只提供响应体和响应头，切换时保留原请求的场景差异", async () => {
  const { el, request } = mount(true)
  request.body = { contentType: "application/json", body: '{"model":"a"}' }
  const sample = request.responses["正常结果"]
  sample.originalRequest.body = { contentType: "application/json", body: '{"model":"a","stream":true}' }
  await nextTick()
  const buttons = Array.from(el.querySelectorAll("button")).filter(
    (button) => button.textContent?.trim() === "response.body" || button.textContent?.trim() === "response.headers"
  )
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(["response.body", "response.headers"])
  expect(el.textContent).not.toMatch(/draft\.request|示例差异|调整此示例/)
  buttons[1].click()
  await nextTick()
  expect(el.textContent).toContain("workbench.add_header")
  buttons[0].click()
  await nextTick()
  expect(el.querySelector("textarea")?.value).toBe(sample.body)
  expect(sample.originalRequest.body.body).toBe('{"model":"a","stream":true}')
})

it("设计页三个区块可独立展开，收起参数后正文和请求头保持打开", async () => {
  const {el,request}=mount(true)
  const sections=Array.from(el.querySelectorAll<HTMLDetailsElement>(".input-section"))
  expect(sections).toHaveLength(3)
  expect(el.querySelector("[role=tablist]")).toBeNull()
  const [params,headers,body]=sections
  headers.open=true
  body.open=true
  request.endpoint="/orders?status=open"
  await nextTick()
  expect(params.open).toBe(true)
  params.querySelector("summary")!.click()
  await nextTick()
  expect(sections.map(s=>s.open)).toEqual([false,true,true])
})
