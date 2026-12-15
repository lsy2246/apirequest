import { afterEach, expect, it, vi } from "vitest"
import { createApp, h, nextTick, reactive, type App } from "vue"
import { getDefaultRESTRequest, HoppRESTRequest } from "@apirequest/data"
import RequestDesign from "../RequestDesign.vue"
import ResponseExamples from "~/components/collections/documentation/sections/Response.vue"
import RequestOptions from "~/components/http/RequestOptions.vue"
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

function mount(design: boolean) {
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
    ? createApp(RequestDesign, { modelValue: request, envs: [] })
    : createApp(ResponseExamples, { responses: request.responses })
  app.component("CollectionsDocumentationSectionsResponse", ResponseExamples)
  app.component("HttpRequestOptions", RequestOptions)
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
  return { el, request }
}
it("shows one request body and distinct named expected responses, keeping scripts in debug", () => {
  const { el, request } = mount(true)
  expect(el.textContent).toContain("workbench.expected_responses")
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
  expect(el.textContent).toContain("200 · response.latest")
})
