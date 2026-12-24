import { it, expect } from "vitest"
import { HoppRESTReqBody } from "@apirequest/data"
import { createBodyPicker } from "~/helpers/rest/body-format"

it("切换类型后正文符合请求格式，返回时保留已编辑的值", () => {
  const pick = createBodyPicker()
  const json = { contentType: "application/json" as const, body: '{"id":42}' }
  const form = pick(json, "multipart/form-data")
  expect(form.body).toEqual([])
  if (form.contentType !== "multipart/form-data") throw Error()
  form.body.push({ key: "size", value: "2", isFile: false, active: true })
  const text = pick(form, "text/plain")
  expect(text.body).toBe(json.body)
  const binary = pick(text, "application/octet-stream")
  expect(binary.body).toBeNull()
  const url = pick(binary, "application/x-www-form-urlencoded")
  expect(url.body).toBe("")
  expect(pick(url, "multipart/form-data")).toEqual(form)
  for (const value of [form, text, binary, url])
    expect(HoppRESTReqBody.safeParse(value).success).toBe(true)
  expect(
    pick({ contentType: null, body: null }, "multipart/form-data").body
  ).toEqual([])
})
