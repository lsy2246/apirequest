import { it, expect } from "vitest"
import { createApp, nextTick, reactive } from "vue"
import {
  getDefaultRESTRequest,
  HoppRESTResponseOriginalRequest,
  inheritHeaderDescriptions,
  getDefaultGQLRequest,
} from "@apirequest/data"
import { cloneDeep } from "lodash-es"
import Control from "../reference/Control.vue"
import Read from "../reference/Read.vue"
import {
  inheritExamples,
  inheritInput,
  requestForSave,
} from "~/helpers/tab/request-inheritance"
import { debugDraft } from "~/helpers/tab/debug-draft"

function fixture() {
  const req = getDefaultRESTRequest()
  req.endpoint = "<<HOST>>/v1/{id}/:item?x=y"
  req.body = {
    contentType: "application/json",
    body: '{"model":"a","stream":false,"meta":{"a":1}}',
  }
  req.headers = [
    { active: true, key: "X-key", value: "test", description: "凭据" },
  ]
  const input = cloneDeep(HoppRESTResponseOriginalRequest.parse(req))
  input.headers[0].description = ""
  req.responses.ok = {
    name: "成功",
    originalRequest: input,
    status: "OK",
    headers: [],
    body: "{}",
    code: 200,
  }
  return req
}
it("文档隐藏路径和 JSON 字段说明，保留启用的表单字段说明", async () => {
  const request = reactive(fixture())
  request.documentation = {
    path: [{ key: "id", description: "订单编号" }],
    body: [{ key: "model", description: "模型名称" }],
  }
  const view = document.createElement("div")
  const reader = createApp(Read, { request })
  reader.mount(view)
  expect(view.textContent).toBe("")
  request.body = {
    contentType: "multipart/form-data",
    body: [{ key: "model", value: "a", active: true, isFile: false }],
  }
  await nextTick()
  expect(view.textContent).toContain("模型名称")
  expect(view.textContent).not.toContain("订单编号")
  const editor = document.createElement("div")
  const app = createApp(Control, { name: "model", request })
  app.mount(editor)
  const input = editor.querySelector("input")!
  input.value = "模型代号"
  input.dispatchEvent(new Event("input"))
  await nextTick()
  expect(view.textContent).toContain("模型代号")
  request.body.body[0].active = false
  await nextTick()
  expect(view.textContent).toBe("")
  request.body = { contentType: "application/x-www-form-urlencoded", body: "model: a" }
  await nextTick()
  expect(view.textContent).toContain("模型代号")
  reader.unmount()
  app.unmount()
})

it("接口修改继承到普通与流式示例，保留差异和调试中的临时输入", () => {
  const before = fixture(),
    input = before.responses.ok.originalRequest
  expect(
    inheritHeaderDescriptions(input.headers, before.headers)[0].description
  ).toBe("凭据")
  input.body.body = '{"model":"a","stream":true,"meta":{"a":1,"custom":1}}'
  const next = cloneDeep(before)
  next.headers[0].value = "new"
  next.body.body = '{"model":'
  inheritExamples(before, next)
  const last = cloneDeep(next)
  next.body.body = '{"model":"b","stream":false,"meta":{"a":2}}'
  inheritExamples(last, next)
  const custom = next.responses.ok.originalRequest
  expect(JSON.parse(String(custom.body.body))).toEqual({
    model: "b",
    stream: true,
    meta: { a: 2, custom: 1 },
  })
  expect(custom.headers[0]).toMatchObject({ value: "new", description: "凭据" })
  const draft = debugDraft(next)
  draft.endpoint = "/debug"
  const saved = requestForSave({ request: next, debugRequest: draft })
  expect(next.endpoint).toBe(before.endpoint)
  expect(saved.endpoint).toBe("/debug")
  expect(saved.responses.ok.originalRequest.endpoint).toBe("/debug")
  expect(saved.responses.ok.originalRequest.body).toEqual(custom.body)
})
it("GraphQL 调试保存沿用接口说明，保留独立变量", () => {
  const req = getDefaultGQLRequest()
  req.variables = '{"a":1,"b":2}'
  req.description = "接口说明"
  const next = cloneDeep(req),
    debug = cloneDeep(req)
  next.variables = '{"a":2,"b":2}'
  debug.variables = '{"a":1,"b":3}'
  debug.description = null
  inheritInput(req, next, debug)
  const saved = requestForSave({ request: next, debugRequest: debug })
  expect(JSON.parse(saved.variables)).toEqual({ a: 2, b: 3 })
  expect(saved.description).toBe("接口说明")
})

it("移除沿用的请求头，保留自定义请求头和表单值", () => {
  const base = fixture()
  base.body = {
    contentType: "multipart/form-data",
    body: [
      { key: "model", value: "a", isFile: false, active: true },
      { key: "size", value: "1", isFile: false, active: true },
    ],
  }
  const draft = debugDraft(base)
  draft.headers[0].description = ""
  draft.headers.push({
    key: "Extra",
    value: "1",
    active: true,
    description: "",
  })
  if (draft.body.contentType !== "multipart/form-data") throw Error()
  draft.body.body[1].value = "2"
  const next = cloneDeep(base)
  next.headers = []
  if (next.body.contentType !== "multipart/form-data") throw Error()
  next.body.body[0].value = "b"
  inheritInput(base, next, draft)
  expect(draft.headers.map((h) => h.key)).toEqual(["Extra"])
  expect(draft.body.body.map((row) => row.value)).toEqual(["b", "2"])
})
