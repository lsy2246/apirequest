import { describe, expect, it } from "vitest"
import {
  designSnapshot,
  getDefaultRESTRequest,
  publicationDefaults,
  publicationInput,
  fillPublicationValues,
  HoppRESTResponseOriginalRequest,
  LATEST_RESPONSE_NAME,
} from "@apirequest/data"
const defaults = [
  {
    key: "base",
    initialValue: "https://<<host>>",
    currentValue: "debug-host",
    secret: false,
  },
  {
    key: "host",
    initialValue: "api.example.test",
    currentValue: "",
    secret: false,
  },
  {
    key: "token",
    initialValue: "sensitive",
    currentValue: "sensitive",
    secret: true,
  },
  { key: "unused", initialValue: "private", currentValue: "", secret: false },
]

describe("request environments", () => {
  it("手填发布值按原文保留，发布覆盖按整份文档生效", () => {
    const tree = { folders: [], requests: [{ id: "a", endpoint: "<<API_KEY>>" }] }
    const manual = [{ key: "API_KEY", value: "sk-example12345678" }]
    expect(publicationDefaults(tree, null, null, manual).variableSettings).toEqual(manual)
    expect(publicationInput.safeParse({
      title: "Example", requestIDs: ["a"],
      variableSettings: [{ key: "MODEL", value: "one", requests: [{ id: "a", value: "two" }] }],
    }).success).toBe(false)
  })

  it("发布展开深层引用，循环保留占位符，手填长值不截断", () => {
    const tree = { folders: [], requests: [{ id: "a", endpoint: "<<v0>>/<<loop>>" }] }
    const variables = Array.from({ length: 21 }, (_, i) => ({
      key: "v" + i,
      initialValue: i === 20 ? "done" : "<<v" + (i + 1) + ">>",
      currentValue: "",
      secret: false,
    }))
    variables.push({ ...variables[0], key: "loop", initialValue: "<<loop>>" })
    const snapshot = publicationDefaults(tree, variables, [])
    expect(fillPublicationValues(tree, snapshot.environmentVariables).requests[0].endpoint)
      .toBe("done/<<loop>>")
    const value = "x".repeat(16385)
    const input = publicationInput.parse({
      title: "Example", requestIDs: ["a"], variableSettings: [{ key: "v0", value }],
    })
    expect(publicationDefaults(tree, null, null, input.variableSettings).variableSettings)
      .toEqual([{ key: "v0", value }])
  })

  it("发布按整份文档取初始值，忽略旧接口环境、覆盖和调试变量", () => {
    const request = {
      ...getDefaultRESTRequest(), id: "example", designEnvironmentID: "old",
      designVariables: { base: "legacy" },
      requestVariables: [{ key: "base", value: "debug", active: true }],
      endpoint: "<<base>>/orders/<<id>>",
      headers: [{ key: "Authorization", value: "Bearer <<token>>", active: true, description: "" }],
    }
    const draft = designSnapshot({ requests: [request, request], folders: [] })
    const all = publicationDefaults(draft, defaults, [
      { key: "id", initialValue: "42", currentValue: "private", secret: false },
    ], [{ key: "id", value: "123" }, { key: "unused", value: "never" }])
    expect(all.variables.map((row) => row.key)).toEqual(["base", "id", "token"])
    expect(all.variableSettings).toEqual([{ key: "id", value: "123" }])
    const result = fillPublicationValues(draft, all.environmentVariables)
    expect(result.requests[0].endpoint).toBe("https://api.example.test/orders/123")
    expect(result.requests[1].headers[0].value).toBe("Bearer <<token>>")
    expect(JSON.stringify(result)).not.toMatch(/legacy|sensitive|debug-host|never/)
    const none = publicationDefaults(draft, null, defaults)
    expect(fillPublicationValues(draft, none.environmentVariables).requests[0].endpoint).toBe(request.endpoint)
    expect(request.designEnvironmentID).toBe("old")
  })
  it("发布保留命名示例并排除实时调试结果和脚本", () => {
    const first = {
      ...getDefaultRESTRequest(),
      endpoint: "<<base>>/orders",
      designEnvironmentID: "a",
      preRequestScript: "hidden-script",
      testScript: "hidden-test",
      headers: [
        {
          key: "Authorization",
          value: "Bearer <<token>>",
          active: true,
          description: "",
        },
      ],
      requestVariables: [{ key: "host", value: "debug-host", active: true }],
    }
    const originalRequest = HoppRESTResponseOriginalRequest.parse(first)
    const response = {
      name: "ok",
      code: 200,
      body: "ok",
      headers: [],
      status: "OK",
      originalRequest,
    }
    first.responses = {
      ok: response,
      [LATEST_RESPONSE_NAME]: { ...response, body: "private" },
    }
    const second = {
      ...first,
      designEnvironmentID: "b",
      designVariables: { host: "example.test", token: "sensitive" },
    }
    const root = {
      folders: [
        {
          data: JSON.stringify({ preRequestScript: "hidden-script" }),
          folders: [],
          requests: [first, second],
        },
      ],
      requests: [],
    }
    const result = designSnapshot(root)
    expect(result.folders[0].requests.map((r) => r.requestVariables)).toEqual([[], []])
    expect(JSON.stringify(result)).not.toMatch(
      /debug-host|sensitive|unused|private|designEnvironmentID|hidden-|__workbench_latest/
    )
    expect(result.folders[0].requests[0].responses.ok.body).toBe("ok")
    expect(first.requestVariables[0].value).toBe("debug-host")
  })
})
