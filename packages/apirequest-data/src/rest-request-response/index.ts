import { z } from "zod"
import { HoppRESTResponseOriginalRequest } from "./original-request"
import { StatusCodes } from "../utils/statusCodes"

export const ValidCodes = z.union(
  Object.keys(StatusCodes).map((code) => z.literal(parseInt(code))) as [
    z.ZodLiteral<number>,
    z.ZodLiteral<number>,
    ...z.ZodLiteral<number>[]
  ]
)

export const HoppRESTResponseHeaders = z.array(
  z.object({
    key: z.string(),
    value: z.string(),
  })
)

export type HoppRESTResponseHeader = z.infer<typeof HoppRESTResponseHeaders>

export const HoppRESTRequestResponse = z.object({
  name: z.string(),
  originalRequest: HoppRESTResponseOriginalRequest,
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
