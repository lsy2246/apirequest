import { cloneDeep, isEqual, isPlainObject } from "lodash-es"
import {
  parseRawKeyValueEntries,
  rawKeyValueEntriesToString,
  namedExamples,
  type HoppRESTRequest,
  type HoppGQLRequest,
} from "@apirequest/data"

type Request = HoppRESTRequest | HoppGQLRequest
type Row = { key: string; value: unknown; description?: string }
type Obj = Record<string, unknown>

// 设计、上一次设计和场景作三方比较。只更新场景中沿用的值，保留自行添加、删除和修改的字段。
function mergeObject(before: Obj, next: Obj, current: Obj): Obj {
  const result = new Map(Object.entries(current))
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    const had = Object.hasOwn(before, key),
      has = Object.hasOwn(next, key)
    const value = result.get(key)
    if (had === result.has(key) && (!had || isEqual(value, before[key]))) {
      if (has) result.set(key, next[key])
      else result.delete(key)
    } else if (
      had &&
      has &&
      isPlainObject(value) &&
      isPlainObject(before[key]) &&
      isPlainObject(next[key])
    ) {
      result.set(
        key,
        mergeObject(before[key] as Obj, next[key] as Obj, value as Obj)
      )
    }
  }
  return Object.fromEntries(result)
}
// 手动输入 JSON 可能暂时缺引号或括号。差异示例在语法恢复后从上一个可解析版本继续继承。
const pendingJSON = new WeakMap<object, string>()
function mergeJSON(
  owner: object,
  before: string,
  next: string,
  current: string
) {
  before = pendingJSON.get(owner) ?? before
  pendingJSON.delete(owner)
  if (before === current) return next
  try {
    const [a, b, c] = [before, next, current].map((v) =>
      JSON.parse(v, (_, value) => {
        if (Number.isInteger(value) && !Number.isSafeInteger(value))
          throw Error()
        return value
      })
    )
    if (![a, b, c].every(isPlainObject)) return current
    const updated = mergeObject(a, b, c)
    if (isEqual(updated, c)) return current
    return isEqual(updated, b) ? next : JSON.stringify(updated, null, 2)
  } catch {
    pendingJSON.set(owner, before)
    return current
  }
}

function mergeRows<T extends Row>(
  before: T[],
  next: T[],
  current: T[],
  header = false
) {
  if (isEqual(current, before)) return cloneDeep(next)
  const key = (r: T) => (header ? r.key.toLowerCase() : r.key)
  const groups = (rows: T[]) => {
    const map = new Map<string, T[]>()
    for (const row of rows)
      map.set(key(row), [...(map.get(key(row)) ?? []), row])
    return map
  }
  const a = groups(before),
    b = groups(next),
    c = groups(current)
  const result: T[] = []
  for (const row of current) {
    const k = key(row),
      old = a.get(k),
      updated = b.get(k)
    // 示例快照可能只缺请求头说明，接口移除或重命名该请求头时也应跟随。
    const inheritedHeader =
      header &&
      old?.length === 1 &&
      c.get(k)?.length === 1 &&
      !row.description &&
      isEqual(
        { ...row, key: old[0].key, description: old[0].description },
        old[0]
      )
    if (old && (inheritedHeader || isEqual(old, c.get(k)))) {
      if (c.get(k)?.[0] === row) result.push(...cloneDeep(updated ?? []))
    } else if (
      old?.length === 1 &&
      updated?.length === 1 &&
      c.get(k)?.length === 1
    ) {
      const prev = old[0],
        now = updated[0]
      if ("isFile" in row && (row.isFile || ("isFile" in now && now.isFile))) {
        result.push(row)
        continue
      }
      result.push({
        ...row,
        ...(prev.value === row.value ? { value: now.value } : {}),
        ...(!row.description || row.description === prev.description
          ? { description: now.description }
          : {}),
        ...("active" in row &&
        "active" in prev &&
        "active" in now &&
        row.active === prev.active
          ? { active: now.active }
          : {}),
      })
    } else result.push(row)
  }
  for (const row of next)
    if (key(row) && !a.has(key(row)) && !c.has(key(row)))
      result.push(cloneDeep(row))
  return result
}

type Input = Request | Request["responses"][string]["originalRequest"]
export function inheritInput(prev: Request, next: Request, target: Input) {
  if ("endpoint" in next && "endpoint" in prev && "endpoint" in target) {
    for (const field of ["endpoint", "method"] as const)
      if (target[field] === prev[field]) target[field] = next[field]
    if (!isEqual(prev.params, next.params))
      target.params = mergeRows(prev.params, next.params, target.params)
    if (!isEqual(prev.headers, next.headers))
      target.headers = mergeRows(
        prev.headers,
        next.headers,
        target.headers,
        true
      )
    if (isEqual(prev.body, target.body)) {
      pendingJSON.delete(target)
      if (!isEqual(prev.body, next.body)) target.body = cloneDeep(next.body)
    } else if (
      prev.body.contentType === "multipart/form-data" &&
      next.body.contentType === "multipart/form-data" &&
      target.body.contentType === "multipart/form-data" &&
      !isEqual(prev.body.body, next.body.body)
    ) {
      target.body.body = mergeRows(
        prev.body.body,
        next.body.body,
        target.body.body
      )
    } else if (
      prev.body.contentType === "application/x-www-form-urlencoded" &&
      next.body.contentType === "application/x-www-form-urlencoded" &&
      target.body.contentType === "application/x-www-form-urlencoded" &&
      prev.body.body !== next.body.body
    ) {
      const [a, b, c] = [prev.body.body, next.body.body, target.body.body].map(
        parseRawKeyValueEntries
      )
      if (c.length)
        target.body.body = rawKeyValueEntriesToString(mergeRows(a, b, c))
    } else if (
      prev.body.contentType === next.body.contentType &&
      target.body.contentType === next.body.contentType &&
      typeof prev.body.body === "string" &&
      typeof next.body.body === "string" &&
      typeof target.body.body === "string" &&
      prev.body.body !== next.body.body &&
      next.body.contentType?.includes("json")
    ) {
      target.body.body = mergeJSON(
        target,
        prev.body.body,
        next.body.body,
        target.body.body
      )
    }
  } else if ("query" in next && "query" in prev && "query" in target) {
    for (const field of ["query", "url"] as const)
      if (target[field] === prev[field]) target[field] = next[field]
    if (prev.variables !== next.variables)
      target.variables = mergeJSON(
        target,
        prev.variables,
        next.variables,
        target.variables
      )
    if (!isEqual(prev.headers, next.headers))
      target.headers = mergeRows(
        prev.headers,
        next.headers,
        target.headers,
        true
      )
    if (isEqual(prev.auth, target.auth) && !isEqual(prev.auth, next.auth))
      target.auth = cloneDeep(next.auth)
  }
  if ("preRequestScript" in target) {
    for (const field of ["preRequestScript", "testScript"] as const)
      if (target[field] === prev[field]) target[field] = next[field]
  }
}

export function inheritExamples(previous: Request, next: Request) {
  for (const [id, example] of namedExamples<Request["responses"][string]>(
    next.responses
  )) {
    const old = previous.responses[id]?.originalRequest
    if (old && isEqual(old, example.originalRequest))
      inheritInput(previous, next, example.originalRequest)
  }
}

// 保存入口统一取当前正在编辑的内容。仅把调试可编辑内容带回设计，保留接口身份和示例。
export function requestForSave<T extends Request>(doc: {
  request: T
  debugRequest?: T
  requestModePreference?: string
}): T {
  const draft = doc.debugRequest
  if (!draft || (doc.requestModePreference ?? "debug") !== "debug")
    return doc.request
  const output = cloneDeep(doc.request)
  const keys =
    "endpoint" in draft
      ? ([
          "endpoint",
          "method",
          "headers",
          "params",
          "body",
          "preRequestScript",
          "testScript",
        ] as const)
      : ([
          "url",
          "query",
          "variables",
          "auth",
          "headers",
          "preRequestScript",
          "testScript",
        ] as const)
  for (const key of keys)
    if (key in draft)
      Object.assign(output, { [key]: cloneDeep(Reflect.get(draft, key)) })
  inheritExamples(doc.request, output)
  return output
}
