import { describe, it, expect } from "vitest"
import {
  CaseSchema,
  HoppRESTRequest,
  HoppRESTResponseOriginalRequest,
  buildCaseRequest,
  designSnapshot,
  evaluateAssertions,
  getDefaultRESTRequest,
  type RequestSource,
  type HoppRESTRequestResponse,
} from "@apirequest/data"
import {
  caseFromSample,
  conditionChoices,
  jsonFields,
  mockFromSample,
  sampleSource,
  replayDraft,
  suggestions,
} from "../conversions"
import {
  relationships,
  planWithCase,
} from "~/components/workbench/links/relations"
import type { RuleServer } from "~/helpers/mockServer/rules"

const field = (key: string, value: string) => ({
  key,
  value,
  active: true,
  description: "",
})
function fixture() {
  const base: HoppRESTRequest = {
    ...getDefaultRESTRequest(),
    id: "req1",
    name: "订单",
    endpoint: "https://gateway.test/orders?lang=zh",
    params: [field("page", "2")],
    headers: [field("X-Group", "old"), field("X-Shared", "abc")],
    body: { contentType: "application/json", body: '{"order":{"n":1}}' },
    preRequestScript: "prepare()",
  }
  const sample: HoppRESTRequestResponse = {
    name: "返回订单",
    code: 201,
    status: "Created",
    originalRequest: HoppRESTResponseOriginalRequest.parse({
      ...base,
      method: "POST",
      endpoint: "https://gateway.test/orders?lang=zh&item=a&item=b",
      params: [],
      headers: [field("X-Shared", "abc"), field("X-Scenario", "demo")],
      body: { contentType: "application/json", body: '{"order":{"n":2}}' },
    }),
    headers: [
      { key: "X-Count", value: "1" },
      { key: "Set-Cookie", value: "a=b" },
      { key: "Content-Length", value: "99" },
    ],
    body: '{"id":90071992547409999,"data":[{"url":"https://a.test","done":true}],"a.b":null}',
  }
  base.responses.ok = sample
  return { base, sample }
}
const debug: RequestSource = {
  kind: "debug",
  requestID: "req1",
  revision: "a".repeat(64),
}

describe("跨资源转换", () => {
  it("保存最小差异，复现重复查询参数、删除、正文以及继承关系", () => {
    const { base, sample } = fixture()
    const draft = CaseSchema.parse(caseFromSample(base, sample, debug))
    expect(draft.source).toEqual(debug)
    expect(draft.overrides.endpoint).toBe("")
    expect(draft.overrides.params).toEqual([
      { key: "page", value: "", remove: true },
      { key: "item", value: "a", remove: false },
      { key: "item", value: "b", remove: false },
    ])
    expect(draft.overrides.headers.map((h) => h.key)).toEqual([
      "X-Group",
      "X-Scenario",
    ])
    base.headers[1].value = "new"
    const request = buildCaseRequest(base, draft)
    expect(request.params).toEqual([
      field("lang", "zh"),
      field("item", "a"),
      field("item", "b"),
    ])
    expect(request.headers).toEqual([
      field("X-Shared", "new"),
      field("X-Scenario", "demo"),
    ])
    expect(request.body).toEqual(sample.originalRequest.body)
    expect(base.method).toBe("GET")
    expect(request.method).toBe("POST")
    expect(draft.assertions[0].expected).toBe("201")
  })
  it("生成断言并用实际执行器校验大整数、动态 URL、数组、空值和特殊键名", () => {
    const { sample } = fixture()
    const rows = suggestions(sample)
    const at = (path: string) => rows.find((r) => r.assertion.path === path)!
    expect(at("id").assertion.expected).toBe("90071992547409999")
    expect(at("data[0].url").assertion.operator).toBe("exists")
    const type = (path: string) => ({
      ...at(path).assertion,
      operator: "type" as const,
      expected: at(path).type,
    })
    const checks = [
      { ...at("id").assertion, operator: "eq" as const },
      type("id"),
      type("data"),
      type('["a.b"]'),
      type("data[0].done"),
      at("data[0].url").assertion,
      at("X-Count").assertion,
    ]
    const result = evaluateAssertions(checks, {
      status: 201,
      body: sample.body,
      headers: { "x-count": "1" },
      duration: 0,
    })
    expect(result.map((r) => r.passed)).toEqual(checks.map(() => true))
    expect(
      evaluateAssertions(checks.slice(0, 2), {
        status: 201,
        body: '{"id":"90071992547409999"}',
        headers: {},
        duration: 0,
      }).every((r) => !r.passed)
    ).toBe(true)
  })
  it("从示例生成停用规则，保留响应和可选的匹配条件", async () => {
    const { sample } = fixture()
    const source = await sampleSource("req1", sample, "ok")
    const rule = mockFromSample(sample, source)
    expect(rule).toMatchObject({
      method: "POST",
      path: "/orders",
      enabled: false,
      steps: [
        { statusCode: 201, headers: { "X-Count": "1" }, cookies: ["a=b"] },
      ],
    })
    expect(rule.steps[0].headers).not.toHaveProperty("Content-Length")
    rule.conditions = conditionChoices(sample.originalRequest).filter(
      (c) => c.key !== "item"
    )
    expect(rule.conditions).toContainEqual({
      source: "body",
      key: "order.n",
      operator: "equals",
      value: "2",
    })
  })
  it("已有示例保留来源信息，发布时排除内部规则标识", () => {
    const { base, sample } = fixture()
    base.responses.other = {
      ...sample,
      source: {
        kind: "mock", requestID: "req1", serverID: "mock", ruleID: "rule1",
        step: 0, protocol: "client", revision: "a".repeat(64),
      },
    }
    const saved = HoppRESTRequest.parse(base)
    expect(saved.responses.other.source?.kind).toBe("mock")
    expect(
      JSON.stringify(designSnapshot({ folders: [], requests: [saved] }))
    ).not.toContain("ruleID")
  })
  it("来源变更保留独立用例和 Mock，报告定位对应规则", async () => {
    const { base, sample } = fixture()
    const source = await sampleSource("req1", sample, "ok")
    const entry = caseFromSample(base, sample, source)
    const rule = mockFromSample(sample, source)
    const server: RuleServer = {
      id: "server",
      kind: "collection",
      url: "",
      name: "Demo",
      revision: 1,
      isActive: true,
      rules: [{ ...rule, hits: 0 }],
    }
    sample.code=429
    expect(entry.assertions[0].expected).toBe("201")
    expect(rule.steps[0].statusCode).toBe(201)
    expect((await relationships(base,[entry],[server])).rules).toHaveLength(1)
  })
  it("恢复报告快照只创建调试输入，停用隐藏头，忽略截断正文", () => {
    const { base } = fixture()
    const snapshot = {
      method: "POST",
      address: "https://test.local/run",
      query: [{ key: "k", value: "42" }],
      headers: [{ key: "Authorization", value: "••••••" }],
      body: { kind: "json" as const, text: '{"partial"', truncated: true },
    }
    const draft = replayDraft(base, snapshot)
    expect(draft).toMatchObject({
      method: "POST",
      endpoint: snapshot.address,
      params: [field("k", "42")],
      preRequestScript: "",
      headers: [{ active: false }],
      body: { body: null },
    })
    expect(base.preRequestScript).toBe("prepare()")
    expect(base.headers).toHaveLength(2)
    expect(
      replayDraft(base, {
        ...snapshot,
        body: { kind: "form", fields: [{ key: "sku", value: "100" }] },
      }).body.contentType
    ).toBe("multipart/form-data")
  })
  it("计划勾选去重、保留原配置，避免把旧整组计划缩成单个用例", () => {
    const plan = {
      id: "plan",
      name: "模型",
      config: {
        selectedCaseIDs: ["a"],
        selectedRequestIDs: ["one"],
        iterations: 5,
      },
    }
    const next = planWithCase(plan, "two", "b", true)
    expect(next.config).toEqual({
      selectedCaseIDs: ["a", "b"],
      selectedRequestIDs: ["one", "two"],
      iterations: 5,
    })
    expect(planWithCase(next, "two", "b", true)).toEqual(next)
    expect(
      planWithCase(next, "two", "b", false).config.selectedCaseIDs
    ).toEqual(["a"])
    expect(plan.config.selectedCaseIDs).toEqual(["a"])
    expect(() =>
      planWithCase({ id: "old", name: "旧计划" }, "one", "b", true)
    ).toThrow()
  })
})

it("collects assertion and mock paths beyond the first 300 fields and 16 levels", () => {
  const body = Object.fromEntries(Array.from({ length: 301 }, (_, i) => [String(i), i]))
  let nested: unknown = "end"
  for (let i = 0; i < 20; i++) nested = { child: nested }
  const fields = jsonFields(JSON.stringify({ ...body, nested }))
  expect(fields).toHaveLength(322)
  expect(fields.at(-1)).toMatchObject({
    path: "nested" + ".child".repeat(20),
    mockKey: "nested" + ".child".repeat(20),
    value: '"end"',
  })
})
