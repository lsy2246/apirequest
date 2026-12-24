import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp, nextTick, reactive, type App } from "vue"
import { HoppRESTReqBody, type FormDataKeyValue } from "@apirequest/data"
import BodyParameters from "../BodyParameters.vue"
import URLEncodedParams from "../URLEncodedParams.vue"

vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/codemirror", () => ({ useCodemirror: vi.fn() }))
vi.mock("~/composables/undo-toast", () => ({ useUndoToast: () => vi.fn() }))
vi.mock("~/composables/theming", () => ({ useColorMode: () => "light" }))
vi.mock("~/composables/settings", () => ({ useNestedSetting: () => false }))
vi.mock("~/newstore/settings", () => ({ toggleNestedSetting: vi.fn() }))
vi.mock("~/helpers/editor/linting/rawKeyValue", () => ({ default: vi.fn() }))

let app: App
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => {
  app.unmount()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function renderForm() {
  const el = document.createElement("div")
  app.directive("tippy", {})
  app.component("HoppSmartPlaceholder", { template: "<div />" })
  app.component("HoppButtonSecondary", { template: "<button />" })
  app.component("SmartEnvInput", {
    props: ["modelValue"],
    template: '<input type="text" :value="modelValue" />',
  })
  document.body.appendChild(el)
  app.mount(el)
  await nextTick()
  return el
}

async function mount(body: FormDataKeyValue[]) {
  const model = reactive({ contentType: "multipart/form-data" as const, body })
  app = createApp(BodyParameters, { modelValue: model, envs: [] })
  const el = await renderForm()
  const trigger = () => el.querySelector<HTMLButtonElement>('[role="combobox"]')!
  async function choose(kind: "text" | "file") {
    trigger().focus()
    trigger().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
    })
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((item) => item.textContent?.trim() === "request_case." + kind)!
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    await vi.waitFor(() => {
      expect(trigger().textContent?.trim()).toBe("request_case." + kind)
      expect(trigger().getAttribute("aria-expanded")).toBe("false")
    })
    expect(HoppRESTReqBody.safeParse(model).success).toBe(true)
  }
  async function pick(...files: File[]) {
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, "files", { value: files, configurable: true })
    input.dispatchEvent(new Event("change"))
    await nextTick()
  }
  return { model, el, choose, pick, trigger }
}

it("空白行默认文本，选择文件模式后只显示文件入口，取消选择保持空白", async () => {
  const { el, model, choose, pick, trigger } = await mount([])
  expect(trigger().getAttribute("aria-label")).toBe("request_case.form_kind 1")
  expect(trigger().textContent?.trim()).toBe("request_case.text")
  expect(el.querySelectorAll('input[type="text"]:not([placeholder="request.auto_type"])')).toHaveLength(2)
  expect(el.querySelector('input[type="file"]')).toBeNull()
  await choose("file")
  expect(el.querySelectorAll('input[type="text"]:not([placeholder="request.auto_type"])')).toHaveLength(1)
  await pick()
  expect(trigger().textContent?.trim()).toBe("request_case.file")
  expect(model.body).toEqual([])
})

it("文本与附件互斥，切换保留当前行输入，支持替换、移除及重选", async () => {
  const original = { key: "image", value: "url", isFile: false as const, active: false, contentType: "image/png" }
  const { el, model, choose, pick } = await mount([original])
  await choose("file")
  expect(model.body).toEqual([{ ...original, isFile: true, value: [] }])
  const a = new File(["a"], "a.png")
  const b = new File(["b"], "b.png")
  await pick(a, b)
  await pick()
  expect(model.body[0].value).toEqual([a, b])
  await choose("text")
  expect(model.body).toEqual([original])
  expect(el.querySelector('input[type="file"]')).toBeNull()
  await choose("file")
  expect(model.body[0].value).toEqual([a, b])
  el.querySelector<HTMLButtonElement>('button[aria-label$="a.png"]')!.click()
  await nextTick()
  expect(model.body[0].value).toEqual([b])
  await pick(a)
  expect(model.body[0].value).toEqual([a])
  el.querySelector<HTMLButtonElement>('button[aria-label$="a.png"]')!.click()
  await nextTick()
  expect(model.body[0].value).toEqual([])
  await pick(a)
  expect(model.body[0].value).toEqual([a])
})

it("表头独立于字段值，显示或隐藏内容类型列保留逐项设置", async () => {
  const entry = { key: "part", value: "{}", isFile: false as const, contentType: "application/json", active: true }
  const { el, model } = await mount([entry])
  const head = el.querySelector(".body-form-head")!
  expect(head.textContent).toContain("request.form_name")
  expect(head.textContent).toContain("request.form_value")
  expect(head.textContent).toContain("request.content_type")
  const toggle = head.querySelector<HTMLButtonElement>("button[aria-pressed]")!
  toggle.click()
  await nextTick()
  expect(el.querySelector(".part-content-type")).toBeNull()
  expect(model.body).toEqual([entry])
  toggle.click()
  await nextTick()
  expect(el.querySelector<HTMLInputElement>(".part-content-type input")?.value).toBe("application/json")
})

it("urlencoded 保留参数名和参数值表头，沿用已填内容", async () => {
  const model = reactive({ contentType: "application/x-www-form-urlencoded" as const, body: "name: sample" })
  app = createApp(URLEncodedParams, { modelValue: model, envs: [] })
  const el = await renderForm()
  const head = el.querySelector(".body-form-head")!
  expect(head.textContent).toContain("request.form_name")
  expect(head.textContent).toContain("request.form_value")
  expect(head.textContent).not.toContain("request.content_type")
  expect(el.querySelector('[role="combobox"], select, input[type=file]')).toBeNull()
  expect(model.body).toBe("name: sample")
})
