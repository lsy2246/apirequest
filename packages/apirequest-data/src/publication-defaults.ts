import { workbenchLimit } from "./service-capacity"
import { EnvironmentVariable } from "./environment"
import { publicationVariables } from "./documentation-variables"
import type { PublicationVariableSetting } from "./documentation-publication"

// 发布范围由设计字段、环境选择和手填覆盖决定，保留作者填写的原文。
type Tree = Parameters<typeof publicationVariables>[0]
type Row = { key: string; value?: string }

// 输入是清理过脚本和调试值的设计快照。只为实际被引用的键生成列表，
// 不把整个环境复制进文档。未选环境时连全局值也不继承。
export function publicationDefaults(
  tree: Tree,
  selected: unknown,
  globals: unknown,
  settings: PublicationVariableSetting[] = []
) {
  const sources = new Map<string, string>()
  if (selected != null) {
    for (const source of [globals, selected]) {
      for (const variable of EnvironmentVariable.array().parse(source ?? [])) {
        const { key, initialValue } = variable
        if (!initialValue) continue
        const hidden = variable.secret
        sources.set(key, hidden ? "" : initialValue)
      }
    }
  }
  const references = publicationVariables(tree, [])
  const keys = new Set(references.map(({ key }) => key))
  const custom = new Map<string, string>()
  for (const { key, value } of settings) {
    if (keys.has(key)) custom.set(key, value)
  }

  // 嵌套引用只在已选择的初始值中展开。手填的占位符按字面保留，不能借它读取其它变量。
  const expanded = new Map(custom)
  const limit = workbenchLimit("jsonBodyMaxMiB") * 1024 * 1024
  function resolve(key: string, stack: Set<string>): string {
    const saved = expanded.get(key)
    if (saved !== undefined) return saved
    const value = sources.get(key)
    if (!value || stack.has(key)) return `<<${key}>>`
    stack.add(key)
    let size = 0
    const result = value.replace(/<<([^<>]+)>>/g, (_, child) => {
      const text = resolve(child, stack)
      size += text.length
      if (size > limit) throw new Error(`发布变量 ${key} 展开后超过 JSON 容量限制`)
      return text
    })
    stack.delete(key)
    expanded.set(key, result)
    return result
  }
  const variables = references.map(({ key, uses }) => {
    const value = resolve(key, new Set())
    return { key, secret: false, uses: uses.map(({ id }) => ({ id, value })) }
  })
  const environmentVariables = variables.map(({ key, uses }) => ({
    key, initialValue: uses[0].value, currentValue: "", secret: false,
  }))
  const variableSettings = Array.from(custom, ([key, value]) => ({ key, value }))
  return { variables, environmentVariables, variableSettings }
}

// 只在新发布或刷新时替换请求字段。历史版本直接读取冻结的数据，说明和响应不参与替换。
export function fillPublicationValues<T extends Tree>(
  tree: T,
  values: EnvironmentVariable[]
): T {
  const lookup = new Map(values.map(({ key, initialValue }) => [key, initialValue]))
  const resolve = (text: string) =>
    text.replace(/<<([^<>]+)>>/g, (literal, key) => lookup.get(key) || literal)
  const fields = (rows: unknown) => Array.isArray(rows) ? rows.map((row: Row) => ({
    ...row,
    ...(typeof row.key === "string" ? { key: resolve(row.key) } : {}),
    ...(typeof row.value === "string" ? { value: resolve(row.value) } : {}),
  })) : rows

  // 只替换接口定义中的变量。说明、响应正文和响应头始终是原文。
  function fill(request: Record<string, unknown>): Record<string, unknown> {
    const result = { ...request }
    for (const key of ["url", "endpoint", "query", "variables"]) {
      const value = result[key]
      if (typeof value === "string") result[key] = resolve(value)
    }
    for (const key of ["headers", "params"]) {
      if (key in result) result[key] = fields(result[key])
    }
    const body = result.body as { body?: unknown } | undefined
    if (body && typeof body === "object" && "body" in body) {
      result.body = { ...body, body: typeof body.body === "string" ? resolve(body.body) : fields(body.body) }
    }
    return result
  }

  function visit(folder: Tree): Tree {
    const data = folder.data ? JSON.parse(folder.data) : null
    if (data?.headers) data.headers = fields(data.headers)
    return {
      ...folder,
      ...(data ? { data: JSON.stringify(data) } : {}),
      ...(folder.headers ? { headers: fields(folder.headers) } : {}),
      folders: folder.folders.map(visit),
      requests: folder.requests.map((request) => ({ ...request, ...fill(request) })),
    }
  }
  return visit(tree) as T
}
