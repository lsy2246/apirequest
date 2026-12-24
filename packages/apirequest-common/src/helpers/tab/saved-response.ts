import {
  LATEST_RESPONSE_NAME,
  makeHoppGQLResponseOriginalRequest,
  makeHoppRESTResponseOriginalRequest,
  type HoppGQLRequest,
  type HoppGQLRequestResponse,
  type HoppRESTRequest,
  type HoppRESTRequestResponse,
} from "@apirequest/data"
import { getResponseBodyText } from "~/composables/lens-actions"
import type { HoppRESTResponse } from "~/helpers/types/HoppRESTResponse"
import { getStatusCodeReasonPhrase } from "~/helpers/utils/statusCodes"
import type { GQLResponseEvent } from "~/services/gql-tab-connection.service"
import { cloneDeep } from "lodash-es"

// 旧版本自动保存的最新响应仍可读取，只有显式保存的命名示例参与发布。
export { LATEST_RESPONSE_NAME }

export function makeRESTResponseExample(
  name: string,
  response: Extract<HoppRESTResponse, { type: "success" | "fail" }>,
  request: HoppRESTRequest
): HoppRESTRequestResponse {
  const {
    name: requestName,
    method,
    endpoint,
    headers,
    params,
  } = request
  return {
    name,
    status: getStatusCodeReasonPhrase(response.statusCode, response.statusText),
    code: response.statusCode,
    headers: cloneDeep(response.headers),
    body: getResponseBodyText(response.body),
    originalRequest: makeHoppRESTResponseOriginalRequest({
      name: requestName,
      method,
      endpoint,
      headers: cloneDeep(headers),
      body: cloneDeep(request.body),
      params: cloneDeep(params),
      requestVariables: [],
    }),
  }
}

export function makeGQLResponseExample(
  name: string,
  request: HoppGQLRequest,
  event: Extract<GQLResponseEvent, { type: "response" }>
): HoppGQLRequestResponse {
  const { url, query, variables, headers } = request
  return {
    name,
    originalRequest: makeHoppGQLResponseOriginalRequest({
      name: request.name,
      url,
      query,
      variables,
      headers: cloneDeep(headers),
      auth: { authType: "none", authActive: true },
    }),
    status: event.document?.statusText ?? "",
    code: event.document?.statusCode ?? null,
    // GraphQL 的响应事件目前只提供状态和正文。
    headers: [],
    body: event.data,
    operationName: event.operationName,
    operationType: event.operationType,
  }
}
