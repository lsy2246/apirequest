import type { HoppRESTRequest, HoppRESTResponseOriginalRequest } from "@apirequest/data"
import { inheritInput } from "./request-inheritance"
import { cloneDeep, isEqual } from "lodash-es"
import type { HoppRequestDocument } from "./document"

// 调试草稿只在当前标签内持久化。身份、示例、说明始终归设计所有。
export function debugDraft(request: HoppRESTRequest, example?: HoppRESTResponseOriginalRequest): HoppRESTRequest {
  const { method, endpoint, params, headers, body } = example ?? request
  return cloneDeep({
    ...request, method, endpoint, params, headers, body,
    responses: {}, description: null,
  })
}

export function editingRequest(doc: HoppRequestDocument) {
  return (doc.requestModePreference ?? "debug") === "debug" && doc.debugRequest
    ? doc.debugRequest : doc.request
}

export const debugParts = {
  address: ["method", "endpoint"],
  params: ["params"],
  headers: ["headers"],
  body: ["body"],
  scripts: ["preRequestScript", "testScript"],
} as const

export type DebugPart = keyof typeof debugParts

export function changedParts(doc: HoppRequestDocument) {
  const draft = doc.debugRequest
  if (!draft) return []
  return (Object.keys(debugParts) as DebugPart[]).filter(part =>
    debugParts[part].some(key => !isEqual(doc.request[key], draft[key]))
  )
}

// 干净草稿随设计更新。已编辑的草稿保留调试输入，发送设置仍以接口为准。
export function refreshDebugDraft(doc: HoppRequestDocument, previous: HoppRESTRequest) {
  if (!doc.debugRequest) return
  inheritInput(previous, doc.request, doc.debugRequest)
  doc.debugRequest.queryEncoding = doc.request.queryEncoding
}
