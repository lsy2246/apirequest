import { afterEach, expect, it, vi } from "vitest"
import { createApp, h, nextTick, ref, type App } from "vue"
import type { HoppRESTReqBody } from "@apirequest/data"
import { createBodyPicker } from "~/helpers/rest/body-format"
import BodyFormat from "../BodyFormat.vue"

vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))

let app: App
afterEach(() => { app.unmount(); document.body.replaceChildren() })

function mount(initial: HoppRESTReqBody) {
  const el = document.createElement("div")
  const body = ref(initial)
  const pick = createBodyPicker()
  app = createApp({
    setup: () => () => h(BodyFormat, {
      modelValue: body.value.contentType,
      "onUpdate:modelValue": (format: HoppRESTReqBody["contentType"]) => {
        body.value = pick(body.value, format)
      },
    }),
  })
  document.body.appendChild(el)
  app.mount(el)
  const selected = () => el.querySelector<HTMLInputElement>("input:checked")?.value
  async function choose(key: string) {
    el.querySelector<HTMLInputElement>(`input[value="${key}"]`)!.click()
    await nextTick()
  }
  return { el, body, selected, choose }
}

it("无请求体与 JSON 相互独立，常用格式可以直接切换", async () => {
  const { el, body, selected, choose } = mount({ contentType: null, body: null })
  expect(selected()).toBe("none")
  expect(el.querySelector("select")).toBeNull()
  expect(Array.from(el.querySelectorAll("label"), (label) => label.textContent?.trim())).toEqual([
    "request.no_body", "JSON", "XML", "Text", "form-data", "urlencoded", "binary",
  ])
  await choose("json")
  expect(body.value).toEqual({ contentType: "application/json", body: "" })
  await choose("xml")
  expect(body.value.contentType).toBe("application/xml")
  await choose("text")
  expect(body.value.contentType).toBe("text/plain")
  await choose("form")
  expect(body.value).toEqual({ contentType: "multipart/form-data", body: [] })
  await choose("encoded")
  expect(body.value.contentType).toBe("application/x-www-form-urlencoded")
  await choose("binary")
  expect(body.value.contentType).toBe("application/octet-stream")
  await choose("none")
  expect(body.value).toEqual({ contentType: null, body: null })
})

it("三个文本入口之间切换保留输入", async () => {
  const { body, choose } = mount({ contentType: "application/xml", body: "<doc/>" })
  for (const key of ["text", "json", "xml"]) {
    await choose(key)
    expect(body.value.body).toBe("<doc/>")
  }
})

it.each([
  ["application/ld+json", "json"],
  ["application/hal+json", "json"],
  ["application/vnd.api+json", "json"],
  ["text/xml", "xml"],
  ["text/html", "text"],
  ["binary", "text"],
] as const)("已有 %s 归入对应入口，保持原始 MIME 和正文", async (contentType, key) => {
  const { body, selected, choose } = mount({ contentType, body: "original" })
  expect(selected()).toBe(key)
  await choose(key)
  expect(body.value).toEqual({ contentType, body: "original" })
})
