import { z } from "zod"
import { RequestSourceSchema } from "../request-source"
import { HoppRESTResponseOriginalRequest } from "./original-request"

export const ValidCodes = z.number().int().min(1).max(999)

export const HoppRESTResponseHeaders = z.array(
  z.object({
    key: z.string(),
    value: z.string(),
    // 仅保存作者填写的响应头说明，不为未填写的行生成发布列。
    description: z.string().optional(),
  })
)

export type HoppRESTResponseHeader = z.infer<typeof HoppRESTResponseHeaders>

export const HoppRESTRequestResponse = z.object({
  name: z.string(),
  originalRequest: HoppRESTResponseOriginalRequest,
  // 排序和默认项随示例保存，避免依赖 JSON 对象键的存储顺序。
  description: z.string().optional(),
  position: z.number().int().nonnegative().optional(),
  source: RequestSourceSchema.optional(),
  exampleID: z.string().optional(),
  status: z.string(),
  code: z.optional(ValidCodes).nullable(),
  headers: HoppRESTResponseHeaders,
  body: z.string(),
})

export type HoppRESTRequestResponse = z.infer<typeof HoppRESTRequestResponse>
export const HoppRESTRequestResponses = z.record(z.string(), HoppRESTRequestResponse)
export type HoppRESTRequestResponses = z.infer<typeof HoppRESTRequestResponses>

export { HoppRESTResponseOriginalRequest } from "./original-request"

export function makeHoppRESTResponseOriginalRequest(
  request: HoppRESTResponseOriginalRequest
): HoppRESTResponseOriginalRequest {
  return { ...request }
}
