import { parse, stringify } from "lossless-json"
import { workbenchLimit } from "./service-capacity"
import { v4 as uuidV4 } from "uuid"
import { z } from "zod"
import { cloneDeep, isEqual, toPath } from "lodash"
import type { HoppRESTRequest } from "./rest"
import { RequestSourceSchema } from "./request-source"

// Structural subset shared by the browser and background runners.
export type CaseInheritedProperty = {
  headers: { inheritedHeader: HoppRESTRequest["headers"][number] }[]
}

export const CaseFileSchema = z.object({
  name: z.string().min(1),
  contentType: z.string(),
  data: z.string(),
})
const PatchSchema = z.object({
  key: z.string(),
  value: z.string(),
  remove: z.boolean(),
})
export const AssertionSchema = z.object({
  id: z.string(),
  target: z.enum(["status", "json", "header", "body", "duration", "sse"]),
  path: z.string(),
  operator: z.enum([
    "eq",
    "ne",
    "contains",
    "exists",
    "not_exists",
    "type",
    "lt",
    "lte",
    "gt",
    "gte",
  ]),
  expected: z.string(),
})
export const CaseBodySchema = z.object({
  mode: z.enum([
    "inherit",
    "none",
    "json",
    "text",
    "urlencoded",
    "multipart",
    "binary",
  ]),
  text: z.string(),
  fields: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      value: z.string(),
      kind: z.enum(["text", "file"]),
      file: CaseFileSchema.optional(),
    })
  ),
  file: CaseFileSchema.optional(),
})
const OverridesSchema = z.object({
  method: z.string(),
  endpoint: z.string(),
  params: z.array(PatchSchema),
  headers: z.array(PatchSchema),
  body: CaseBodySchema,
})
export const emptyOverrides = (): z.infer<typeof OverridesSchema> => ({
  method: "",
  endpoint: "",
  params: [],
  headers: [],
  body: { mode: "inherit" as const, text: "", fields: [] },
})
export const CaseStreamSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("sse"),
    event: z.string().min(1),
    occurrence: z.number().int().positive().safe().default(1),
  }).strict(),
  z.object({
    type: z.literal("websocket"),
    protocols: z.array(z.string().min(1)).default([]),
    steps: z.array(z.discriminatedUnion("action", [
      z.object({ action: z.literal("send"), text: z.string() }).strict(),
      z.object({ action: z.literal("receive") }).strict(),
    ])),
  }).strict(),
])
export type CaseStream = z.infer<typeof CaseStreamSchema>

export const CaseSchema = z
  .object({
    id: z.string(),
    name: z.string().min(1),
    variables: z.record(z.string()),
    source: RequestSourceSchema.optional(),
    environmentID: z.string().nullable().optional(),
    timeoutMs: z.number().int().positive().safe().optional(),
    stream: CaseStreamSchema.optional(),
    overrides: OverridesSchema.default(emptyOverrides),
    scripts: z.enum(["inherit", "disabled", "custom"]).default("inherit"),
    preRequestScript: z.string().default(""),
    testScript: z.string().default(""),
    assertions: z.array(AssertionSchema).min(1).optional(),
  })
  .transform((entry) => ({
    ...entry,
    assertions: entry.assertions ?? [
      {
        id: `${entry.id}-status`,
        target: "status" as const,
        path: "",
        operator: "eq" as const,
        expected: entry.stream?.type === "websocket" ? "101" : "200",
      },
    ],
  }))
export const CaseMapSchema = z.record(z.array(CaseSchema))
export type RequestCase = z.infer<typeof CaseSchema>
export type CaseMap = z.infer<typeof CaseMapSchema>
export type CaseAssertion = z.infer<typeof AssertionSchema>
export type CaseFile = z.infer<typeof CaseFileSchema>
export type CaseBody = z.infer<typeof CaseBodySchema>
export type CasePatch = z.infer<typeof PatchSchema>
export type CaseVariableChoice = {
  key: string
  source: string
  scope: "case" | "environment" | "global"
}

export function newRequestCase(): RequestCase {
  return CaseSchema.parse({
    id: uuidV4(),
    name: "New case",
    variables: {},
  })
}

export function readCaseFile(file: File): Promise<CaseFile> {
  if (file.size > workbenchLimit("caseFileMiB") * 1024 * 1024)
    return Promise.reject(new Error("case_file_too_large"))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      resolve({
        name: file.name,
        contentType: file.type || "application/octet-stream",
        data: String(reader.result).split(",")[1],
      })
    reader.onerror = reader.onabort = () =>
      reject(new Error("case_file_failed"))
    reader.readAsDataURL(file)
  })
}
function restoreFile(file: CaseFile) {
  const raw = atob(file.data)
  return new File(
    [Uint8Array.from(raw, (character) => character.charCodeAt(0))],
    file.name,
    { type: file.contentType }
  )
}
export function caseBody(body: CaseBody): HoppRESTRequest["body"] | undefined {
  switch (body.mode) {
    case "inherit":
      return undefined
    case "none":
      return { contentType: null, body: null }
    case "binary":
      if (!body.file) throw new Error("case_file_required")
      return {
        contentType: "application/octet-stream",
        body: restoreFile(body.file),
      }
    case "multipart":
      return {
        contentType: "multipart/form-data",
        body: body.fields
          .filter((field) => field.key.trim())
          .map((field) => {
            if (field.kind === "file") {
              if (!field.file) throw new Error("case_file_required")
              return {
                key: field.key,
                value: [restoreFile(field.file)],
                isFile: true as const,
                active: true,
              }
            }
            return {
              key: field.key,
              value: field.value,
              isFile: false as const,
              active: true,
            }
          }),
      }
    default:
      return {
        contentType:
          body.mode === "json"
            ? "application/json"
            : body.mode === "urlencoded"
              ? "application/x-www-form-urlencoded"
              : "text/plain",
        body: body.text,
      }
  }
}
function patchEntries<
  T extends { key: string; value: string; active: boolean },
>(entries: T[], patches: CasePatch[], ignoreCase = false) {
  const key = (value: string) => (ignoreCase ? value.toLowerCase() : value)
  const edited = new Set(
    patches.filter((p) => p.key.trim()).map((p) => key(p.key))
  )
  return [
    ...entries.filter((entry) => !edited.has(key(entry.key))),
    ...patches
      .filter((p) => p.key.trim() && !p.remove)
      .map((p) => ({
        key: p.key,
        value: p.value,
        active: true,
        description: "",
      })),
  ]
}
export function buildCaseRequest(
  base: HoppRESTRequest,
  entry: RequestCase,
  inherited?: CaseInheritedProperty
): HoppRESTRequest {
  const request = cloneDeep(base)
  const overrides = entry.overrides
  request.endpoint = overrides.endpoint.trim() || request.endpoint
  request.method = overrides.method || request.method
  // URL 中已有的查询参数也参加覆盖和删除，不能仅修改 params 表格。
  const queryIndex = request.endpoint.indexOf("?")
  let inlineParams: {
    key: string
    value: string
    active: boolean
    description: string
  }[] = []
  if (queryIndex >= 0 && overrides.params.some((p) => p.key.trim())) {
    const hashIndex = request.endpoint.indexOf("#", queryIndex)
    const query = request.endpoint.slice(
      queryIndex + 1,
      hashIndex < 0 ? undefined : hashIndex
    )
    inlineParams = Array.from(new URLSearchParams(query), ([key, value]) => ({
      key,
      value,
      active: true,
      description: "",
    }))
    request.endpoint =
      request.endpoint.slice(0, queryIndex) +
      (hashIndex < 0 ? "" : request.endpoint.slice(hashIndex))
  }
  request.params = patchEntries(
    [...inlineParams, ...request.params],
    overrides.params
  )
  request.headers = [
    ...(inherited?.headers.map((item) => cloneDeep(item.inheritedHeader)) ??
      []),
    ...request.headers,
  ]
  request.headers = patchEntries(request.headers, overrides.headers, true)
  request.body = caseBody(overrides.body) ?? request.body
  if (overrides.body.mode !== "inherit") {
    const explicitContentType = overrides.headers.some(
      (header) => !header.remove && header.key.toLowerCase() === "content-type"
    )
    request.headers = request.headers.filter(
      (header) =>
        (header.key.toLowerCase() !== "content-type" || explicitContentType) &&
        header.key.toLowerCase() !== "content-length"
    )
  }
  request.requestVariables = [
    ...Object.entries(entry.variables).map(([key, value]) => ({
      key,
      value,
      active: true,
    })),
    ...request.requestVariables.filter(
      ({ key }) => !Object.hasOwn(entry.variables, key)
    ),
  ]
  if (entry.scripts === "disabled") {
    request.preRequestScript = ""
    request.testScript = ""
  }
  if (entry.scripts === "custom") {
    request.preRequestScript = entry.preRequestScript
    request.testScript = entry.testScript
  }
  return request
}

export type CaseResponse = {
  status: number
  headers: Record<string, string>
  body: string
  duration: number
}
export type AssertionResult = {
  assertion: CaseAssertion
  actual: unknown
  expected: unknown
  passed: boolean
  error?: string
}
function parseNumber(token: string) {
  const value = Number(token)
  return !Number.isSafeInteger(value) && /^-?\d+$/.test(token)
    ? BigInt(token)
    : value
}

// Preserve the distinction between quoted IDs and integer tokens during comparison.
export function parseResponseJSON(text: string): unknown {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  if (!/\d{16}/.test(text)) return JSON.parse(text)
  return parse(text, null, { parseNumber, onDuplicateKey: ({ newValue }) => newValue })
}

export function formatAssertionValue(value: unknown) {
  return stringify(value) ?? "undefined"
}

export function expectedValue(assertion: CaseAssertion) {
  if (["exists", "not_exists"].includes(assertion.operator)) return undefined
  if (assertion.operator === "type") {
    if (!["string", "number", "boolean", "object", "array", "null"].includes(assertion.expected))
      throw new Error("case_type_expected")
    return assertion.expected
  }
  if (
    ["status", "duration"].includes(assertion.target) ||
    ["lt", "lte", "gt", "gte"].includes(assertion.operator)
  ) {
    const value = parseNumber(assertion.expected.trim())
    if (typeof value === "bigint") return value
    if (!assertion.expected.trim() || !Number.isFinite(value))
      throw new Error("case_numeric_expected")
    return value
  }
  if (assertion.target === "json" || (assertion.target === "sse" &&
    !/^(?:\[\d+\]|\d+)\.(?:event|id|data)$/.test(assertion.path.replace(/^\$\.?/, "")))) {
    try {
      return parseResponseJSON(assertion.expected)
    } catch {
      return assertion.expected
    }
  }
  return assertion.expected
}
/** Only a blank line dispatches an event. Keep data as text even when it is valid JSON. */
export function parseSseEvents(body: string) {
  const events: { event: string; id: string; data: string; json?: unknown }[] = []
  let id = ""
  let event = ""
  let data: string[] = []
  const lines = body.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)
  lines.pop() // unfinished line, including the empty suffix after a final newline
  for (const line of lines) {
    if (!line) {
      if (data.length) {
        const value = data.join("\n")
        const item = { event: event || "message", id, data: value }
        try {
          events.push({ ...item, json: parseResponseJSON(value) })
        } catch {
          events.push(item)
        }
      }
      event = ""
      data = []
      continue
    }
    const colon = line.indexOf(":")
    const key = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "")
    if (key === "event") event = value
    if (key === "id" && !value.includes("\0")) id = value
    if (key === "data") data.push(value)
  }
  return events
}

export function evaluateAssertions(
  assertions: CaseAssertion[],
  response: CaseResponse
): AssertionResult[] {
  let events: ReturnType<typeof parseSseEvents> | undefined
  let json: unknown
  let validJSON = true
  try {
    if (assertions.some(({ target }) => target === "json"))
      json = parseResponseJSON(response.body)
  } catch {
    validJSON = false
  }
  return assertions.map((assertion) => {
    let actual: unknown,
      exists = true
    try {
      const expected = expectedValue(assertion)
      if (assertion.target === "json" || assertion.target === "sse") {
        if (assertion.target === "json" && !validJSON)
          return {
            assertion,
            actual: undefined,
            expected,
            passed: false,
            error: "case_invalid_json_response",
          }
        const path = assertion.path.trim().replace(/^\$\.?/, "")
        actual = assertion.target === "sse" ? (events ??= parseSseEvents(response.body)) : json
        for (const key of path ? toPath(path) : []) {
          if (
            actual === null ||
            typeof actual !== "object" ||
            !Object.hasOwn(actual, key)
          ) {
            exists = false
            actual = undefined
            break
          }
          actual = (actual as Record<string, unknown>)[key]
        }
      } else if (assertion.target === "header") {
        const key = Object.keys(response.headers).find(
          (key) => key.toLowerCase() === assertion.path.trim().toLowerCase()
        )
        exists = key !== undefined
        actual = key === undefined ? undefined : response.headers[key]
      } else actual = response[assertion.target]
      let passed = false
      switch (assertion.operator) {
        case "type": {
          // 大整数由无损 JSON 解析器表示成 bigint，仍属于 JSON number。
          const kind = actual === null ? "null" : Array.isArray(actual) ? "array"
            : typeof actual === "bigint" ? "number" : typeof actual
          passed = exists && kind === expected
          break
        }
        case "exists":
          passed = exists
          break
        case "not_exists":
          passed = !exists
          break
        case "eq":
          passed = exists && isEqual(actual, expected)
          break
        case "ne":
          passed = exists && !isEqual(actual, expected)
          break
        case "contains":
          passed =
            exists &&
            (typeof actual === "string"
              ? actual.includes(String(expected))
              : Array.isArray(actual) &&
                actual.some((item) => isEqual(item, expected)))
          break
        default:
          if (
            exists &&
            (typeof actual === "number" || typeof actual === "bigint") &&
            (typeof expected === "number" || typeof expected === "bigint")
          ) {
            passed =
              assertion.operator === "lt"
                ? actual < expected
                : assertion.operator === "lte"
                  ? actual <= expected
                  : assertion.operator === "gt"
                    ? actual > expected
                    : actual >= expected
          }
      }
      return { assertion, actual, expected, passed }
    } catch (error) {
      return {
        assertion,
        actual,
        expected: assertion.expected,
        passed: false,
        error: (error as Error).message,
      }
    }
  })
}
