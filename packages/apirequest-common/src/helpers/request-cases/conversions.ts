import { isEqual } from "lodash-es"
import { v4 as uuid } from "uuid"
import {
  formatAssertionValue,
  parseResponseJSON,
  newRequestCase,
  type HoppRESTResponseOriginalRequest,
  type CaseAssertion,
  type CaseBody,
  type CasePatch,
  type HoppRESTRequest,
  type HoppRESTRequestResponse,
  type RequestSource,
  type RequestSnapshot,
} from "@apirequest/data"
import type { MockRule } from "~/helpers/mockServer/rules"
import { splitRequestQuery } from "~/helpers/rest/request-query"
import { debugDraft } from "~/helpers/tab/debug-draft"

export type Sample = HoppRESTRequestResponse
type Input = HoppRESTResponseOriginalRequest
type Row = { key: string; value: string; active: boolean }
const enabled = (row: Row) => row.active && row.key.trim()
export const exampleKey = (key: string, sample: Sample) =>
  sample.exampleID || key

// 只比较参与转换的字段。数据库重排对象键、调整展示顺序不会触发提醒。
async function digest(value: unknown) {
  const text = JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((k) => [k, item[k]])
        )
      : item
  )
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  )
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("")
}
export function sampleRevision(sample: Sample) {
  const { method, endpoint, headers, params, body } = sample.originalRequest
  return digest([
    sample.name,
    method,
    endpoint,
    headers,
    params,
    body,
    sample.code,
    sample.headers,
    sample.body,
  ])
}
export async function sampleSource(
  requestID: string,
  sample: Sample,
  key?: string
): Promise<RequestSource> {
  const revision = await sampleRevision(sample)
  return key === undefined
    ? { kind: "debug", requestID, revision }
    : {
        kind: "example",
        requestID,
        revision,
        exampleID: exampleKey(key, sample),
      }
}

function query(input: Input) {
  const { endpoint, params } = splitRequestQuery(input.endpoint)
  return { endpoint, params: [...params, ...input.params].filter(enabled) }
}

// 覆盖同名字段时带齐重复值，未变化字段继续继承设计。
function patches(before: Row[], after: Row[], header = false) {
  const group = (rows: Row[]) => {
    const entries = new Map<string, Row[]>()
    for (const row of rows.filter(enabled)) {
      const key = header ? row.key.toLowerCase() : row.key
      entries.set(key, [...(entries.get(key) ?? []), row])
    }
    return entries
  }
  const old = group(before),
    next = group(after)
  const result: CasePatch[] = []
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const original = old.get(key),
      replacement = next.get(key)
    if (
      isEqual(
        original?.map((x) => x.value),
        replacement?.map((x) => x.value)
      )
    )
      continue
    if (!replacement)
      result.push({ key: original![0].key, value: "", remove: true })
    else
      for (const { key, value } of replacement)
        result.push({ key, value, remove: false })
  }
  return result
}
function bodyOverride(input: Input): CaseBody {
  const { contentType, body } = input.body
  if (Array.isArray(body))
    return {
      mode: "multipart",
      text: "",
      fields: body
        .filter((row) => row.active)
        .map((row) => ({
          id: uuid(),
          key: row.key,
          value: row.isFile ? "" : row.value,
          kind: row.isFile ? "file" : "text",
        })),
    }
  const mode = !contentType
    ? "none"
    : contentType === "application/octet-stream"
      ? "binary"
      : contentType === "application/x-www-form-urlencoded"
        ? "urlencoded"
        : contentType.includes("json")
          ? "json"
          : "text"
  return { mode, text: typeof body === "string" ? body : "", fields: [] }
}
export function caseFromSample(
  base: HoppRESTRequest,
  sample: Sample,
  source?: RequestSource
) {
  const entry = newRequestCase()
  const input = sample.originalRequest
  entry.source = source
  entry.name = sample.name || base.name
  const overrides = entry.overrides
  const from = query(base),
    to = query(input)
  if (input.method !== base.method) overrides.method = input.method
  if (from.endpoint !== to.endpoint) overrides.endpoint = to.endpoint
  overrides.params = patches(
    overrides.endpoint ? base.params : from.params,
    to.params
  )
  overrides.headers = patches(base.headers, input.headers, true)
  if (!isEqual(base.body, input.body)) {
    overrides.body = bodyOverride(input)
    const type = input.body.contentType
    if (
      type &&
      !["multipart/form-data", "application/octet-stream"].includes(type) &&
      !overrides.headers.some((h) => h.key.toLowerCase() === "content-type")
    ) {
      const explicit = input.headers.find(
        (h) => enabled(h) && h.key.toLowerCase() === "content-type"
      )
      if (
        explicit ||
        ![
          "application/json",
          "text/plain",
          "application/x-www-form-urlencoded",
        ].includes(type)
      )
        overrides.headers.push({
          key: "Content-Type",
          value: explicit?.value || type,
          remove: false,
        })
    }
  }
  entry.assertions[0].expected = String(sample.code ?? 200)
  return entry
}

export function jsonFields(text: string) {
  const fields: {
    path: string
    value: string
    type: string
    mockKey?: string
  }[] = []
  let root: unknown
  try {
    root = parseResponseJSON(text)
  } catch {
    return fields
  }
  const pending: { value: unknown; path: string; mockKey?: string }[] = [
    { value: root, path: "", mockKey: "" },
  ]
  while (pending.length) {
    const { value, path, mockKey } = pending.pop()!
    const type = Array.isArray(value)
      ? "array"
      : value === null
        ? "null"
        : typeof value === "bigint" ? "number" : typeof value
    if (path)
      fields.push({ path, type, mockKey, value: formatAssertionValue(value) })
    if (!value || typeof value !== "object") continue
    // 逆序入栈，按响应中的原顺序遍历所有字段。
    for (const [key, child] of Object.entries(value).reverse()) {
      const zone = Array.isArray(value)
        ? "[" + key + "]"
        : /^[A-Za-z_]\w*$/.test(key)
          ? (path ? "." : "") + key
          : "[" + JSON.stringify(key) + "]"
      const next =
        mockKey === undefined || !key || key.includes(".") || key === "$"
          ? undefined
          : (mockKey ? mockKey + "." : "") + key
      pending.push({ value: child, path: path + zone, mockKey: next })
    }
  }
  return fields
}
// 建议仅随本次编辑传递，实际保存由用例编辑器选择断言。
export function caseDraft(base:HoppRESTRequest,sample:Sample,source?:RequestSource) {
  return {...caseFromSample(base,sample,source), suggestions:suggestions(sample)}
}

export function suggestions(sample: Sample) {
  const choices: {
    assertion: CaseAssertion
    type: string
    checked: boolean
  }[] = []
  function add(
    target: CaseAssertion["target"],
    path: string,
    expected: string,
    type: string
  ) {
    const operator =
      /(?:id|url|timestamp|time|created|expires|nonce|token|trace)(?:$|\])/i.test(
        path
      )
        ? "exists"
        : "eq"
    choices.push({
      assertion: { id: uuid(), target, path, expected, operator },
      type,
      checked: false,
    })
  }
  for (const h of sample.headers)
    if (h.key) add("header", h.key, h.value, "string")
  const fields = jsonFields(sample.body)
  for (const f of fields) add("json", f.path, f.value, f.type)
  if (!fields.length && sample.body) add("body", "", sample.body, "string")
  return choices
}

export function conditionChoices(input: Input): MockRule["conditions"] {
  const result: MockRule["conditions"] = []
  for (const row of query(input).params)
    result.push({
      source: "query",
      key: row.key,
      value: row.value,
      operator: "equals",
    })
  for (const row of input.headers.filter(enabled))
    result.push({
      source: "header",
      key: row.key.toLowerCase(),
      value: row.value,
      operator: "equals",
    })
  if (typeof input.body.body === "string") {
    for (const f of jsonFields(input.body.body)) {
      if (f.mockKey && !["object", "array"].includes(f.type))
        result.push({
          source: "body",
          key: f.mockKey,
          value: f.type === "string" ? JSON.parse(f.value) : f.value,
          operator: "equals",
        })
    }
  }
  return result
}

export function mockFromSample(
  sample: Sample,
  source: RequestSource
): MockRule {
  const { method } = sample.originalRequest
  const path =
    query(sample.originalRequest)
      .endpoint.split("#")[0]
      .replace(/^(?:https?:\/\/[^/]+|<<[^>]+>>)/i, "") || "/"
  // 沿用引擎的响应头限制，Set-Cookie 通过专门的列表保存。
  const excluded =
    /^(connection|content-length|transfer-encoding|upgrade|keep-alive|trailer|proxy-connection|set-cookie|content-disposition|content-security-policy|x-content-type-options|x-frame-options)$/i
  return {
    id: uuid(),
    name: sample.name,
    enabled: false,
    source,
    method,
    path,
    pathMode: "exact",
    conditions: [],
    exhausted: "repeat_last",
    steps: [
      {
        action: "http",
        statusCode: sample.code ?? 200,
        delayMs: 0,
        times: 1,
        intervalMs: 0,
        template: false,
        disconnectAfter: false,
        body: sample.body,
        headers: Object.fromEntries(
          sample.headers
            .filter((h) => h.key && !excluded.test(h.key))
            .map((h) => [h.key, h.value])
        ),
        cookies: sample.headers
          .filter((h) => /^set-cookie$/i.test(h.key))
          .map((h) => h.value),
      },
    ],
  }
}

// 仅恢复报告已经记录的字段，缺失的文件和截断正文由用户补齐。
export function replayDraft(base: HoppRESTRequest, snapshot: RequestSnapshot) {
  const draft = debugDraft(base)
  const row = (pair: { key: string; value: string }) => ({
    ...pair,
    description: "",
    active: !pair.value.includes("••••••"),
  })
  draft.method = snapshot.method
  draft.endpoint = snapshot.address
  draft.headers = snapshot.headers.map(row)
  draft.params = snapshot.query.map(row)
  draft.preRequestScript = draft.testScript = ""
  const body = snapshot.body
  draft.body = { contentType: null, body: null }
  if (body?.kind === "form") {
    const encoded = snapshot.headers.some(
      (h) =>
        h.key.toLowerCase() === "content-type" && /urlencoded/i.test(h.value)
    )
    draft.body = encoded
      ? {
          contentType: "application/x-www-form-urlencoded",
          body: new URLSearchParams(
            body.fields.map((f) => [f.key, f.value])
          ).toString(),
        }
      : {
          contentType: "multipart/form-data",
          body: body.fields.map((f) => ({ ...row(f), isFile: false as const })),
        }
  } else if (body && body.kind !== "binary" && !body.truncated) {
    draft.body = {
      contentType: body.kind === "json" ? "application/json" : "text/plain",
      body: body.text,
    }
  }
  return draft
}
