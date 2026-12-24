import { getDefaultRESTRequest, parseRESTRequest } from "@apirequest/data"
import { afterEach, expect, it, vi } from "vitest"
import { runRESTRequest } from "~/helpers/RequestRunner"
import type { HoppRequestDocument } from "~/helpers/tab/document"

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock("~/helpers/backend-request", () => ({ executeBackendRequest: execute }))
vi.mock("~/newstore/history", () => ({}))

afterEach(() => {
  vi.unstubAllEnvs()
  execute.mockReset()
})

it("sends no REST authorization configuration to the backend script runner", async () => {
  vi.stubEnv("VITE_WORKBENCH_WEB", "true")
  execute.mockResolvedValue({ scriptError: "test stopped after request preparation" })
  const inheritedAuth = { authType: "bearer", authActive: true, token: "fixture" } as const
  const document: HoppRequestDocument = {
    type: "request",
    isDirty: false,
    request: parseRESTRequest({
      ...getDefaultRESTRequest(),
      preRequestScript: "console.log('fixture')",
      requestVariables: [{ key: "base", active: true, value: "old" }],
      auth: { authType: "bearer", authActive: true, token: "old" },
    }),
    inheritedProperties: {
      auth: { parentID: "parent", parentName: "Parent", inheritedAuth },
      headers: [],
      variables: [],
      scripts: [],
    },
  }

  await runRESTRequest(document, { isolatedEnvs: true })
  expect(execute.mock.calls[0][0].draft).not.toHaveProperty("auth")
  expect(execute.mock.calls[0][0].draft.requestVariables).toEqual([])
  expect(document.request.requestVariables[0].value).toBe("old")
})

it("调试执行从发送草稿读取方法、正文和脚本，保留接口设计", async () => {
  vi.stubEnv("VITE_WORKBENCH_WEB", "true")
  execute.mockResolvedValue({ scriptError: "stop after capture" })
  const doc: HoppRequestDocument = { type: "request", isDirty: false, request: getDefaultRESTRequest() }
  await runRESTRequest(doc, { isolatedEnvs: true, input: {
    ...doc.request, method: "POST", endpoint: "https://fixture.test/sample", preRequestScript: "prepare()",
    body: { contentType: "application/json", body: '{"sample":true}' },
  } })
  expect(execute.mock.calls[0][0].draft).toMatchObject({
    method: "POST", endpoint: "https://fixture.test/sample", body: { body: '{"sample":true}' },
  })
  expect(doc.request).toMatchObject({ endpoint: "", preRequestScript: "", method: "GET" })
})
