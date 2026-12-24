import type { HoppRESTRequest } from "./rest"
import type { HoppGQLRequest } from "./graphql"
export const LATEST_RESPONSE_NAME = "__workbench_latest_response__"

// 设计、发布和阅读端共享顺序。旧示例缺少位置时沿用原顺序。
// 示例沿用接口请求头时，值相同才补入接口说明；场景自有说明优先。
export function inheritHeaderDescriptions<T extends {key:string;value:string;description?:string}>(headers: T[] = [], base: {key:string;value:string;description?:string}[] = []): T[] {
  return headers.map(row => {
    if (row.description) return row
    const match = base.find(item => item.key.toLowerCase() === row.key.toLowerCase() && item.value === row.value && item.description)
    return match ? {...row,description:match.description} : row
  })
}

export function namedExamples<T extends { position?: number }>(responses: Record<string, T>) {
  return Object.entries<T>(responses ?? {})
    .filter(([id, item]) => id !== LATEST_RESPONSE_NAME && item)
    .sort(([, a], [, b]) => (a.position ?? Infinity) - (b.position ?? Infinity))
}

// 桌面 HTML 和网页快照都从同一份已启用的设计字段生成。
function activeFields<T extends { active?: boolean }>(fields: T[] = []) {
  return fields.filter(field => field.active !== false)
}

function publicRequest(request: HoppRESTRequest | HoppGQLRequest) {
  if ("query" in request) {
    const { name, url, query, variables, headers } = request
    return { name, url, query, variables, headers: activeFields(headers), auth: { authType: "none", authActive: true } }
  }
  const { name, method, endpoint, headers, params, body = { contentType: null, body: null } } = request
  const content = Array.isArray(body.body)
    ? body.body.filter(field => field.active !== false)
      .map(field => field.isFile ? { ...field, value: [] } : field)
    : body.body
  return {
    name, method, endpoint, headers: activeFields(headers), params: activeFields(params),
    body: { ...body, body: content }, requestVariables: [],
  }
}

type Folder = {
  data?: string
  folders: readonly Folder[]
  requests: readonly { name: string }[]
}

// 发布仅使用选区的接口定义和命名示例。显式选取字段，避免带入调试值、脚本及历史请求配置。
export function designSnapshot<T extends Folder>(tree: T): T {
  function visit(folder: Folder): Folder {
    const data = folder.data ? JSON.parse(folder.data) : undefined
    const requests = folder.requests.map((raw) => {
      if (!("endpoint" in raw) && !("query" in raw && "url" in raw)) return raw
      const request = raw as HoppRESTRequest | HoppGQLRequest
      const responses = Object.fromEntries(
        namedExamples<(typeof request.responses)[string]>(request.responses).map(([key, item], position) => {
          const { name, description, code, status, body, headers } = item
          return [key, {
            name, description, code, status, body, headers, position,
            ...("operationName" in item ? { operationName: item.operationName, operationType: item.operationType } : {}),
          }]
        })
      )
      return {
        ...publicRequest(request),
        ...(request.id ? { id: request.id } : {}),
        ...(request._ref_id ? { _ref_id: request._ref_id } : {}),
        ...("transport" in raw ? { transport: raw.transport } : {}),
        ...("documentation" in request && request.documentation ? { documentation: request.documentation } : {}),
        description: request.description ?? null,
        preRequestScript: "",
        testScript: "",
        responses,
      }
    })
    // 目录认证也可能引用环境变量，提取变量前移除私有配置。
    const clear = { auth: undefined, variables: [], preRequestScript: "", testScript: "" }
    return {
      ...folder,
      requests,
      ...(data ? { data: JSON.stringify({ ...data, ...clear }) } : {}),
      ...("variables" in folder || "auth" in folder || "preRequestScript" in folder || "testScript" in folder ? clear : {}),
      folders: folder.folders.map(visit),
    }
  }
  return visit(tree) as T
}
