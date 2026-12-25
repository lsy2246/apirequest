import { z } from "zod"
import { RequestSourceSchema } from "../request-source"
import { HoppGQLResponseOriginalRequest } from "./original-request"

export const HoppGQLResponseHeaders = z.array(
  z.object({
    key: z.string(),
    value: z.string(),
    // 与 REST 共用响应示例编辑器，读取时也要保留逐行说明。
    description: z.string().optional(),
  })
)

export type HoppGQLResponseHeader = z.infer<
  typeof HoppGQLResponseHeaders
>[number]

export const HoppGQLRequestResponse = z.object({
  name: z.string(),
  description: z.string().optional(),
  position: z.number().int().nonnegative().optional(),
  source: RequestSourceSchema.optional(),
  exampleID: z.string().optional(),
  originalRequest: HoppGQLResponseOriginalRequest,
  // Transport-level status. GQL responses are usually HTTP 200, but transport
  // failures can surface non-200s; keep these for parity with the REST shape.
  status: z.string(),
  code: z.optional(z.number()).nullable(),
  headers: HoppGQLResponseHeaders,
  body: z.string(),
  // Operation identity of the run this example was saved from — the mock
  // server matches GraphQL requests by these (name + query/mutation), the
  // way REST examples match by method + path. Optional: examples saved
  // before the stamping existed simply never match by name. Nullable: the
  // mock server canonicalizes the wildcard stamp as null, and JSON writers
  // have no way to express undefined — a null stamp must not fail the parse
  // (the whole `responses` record would be silently reset by its .catch).
  operationName: z.string().nullable().optional(),
  operationType: z.string().nullable().optional(),
})

export type HoppGQLRequestResponse = z.infer<typeof HoppGQLRequestResponse>
export const HoppGQLRequestResponses = z.record(z.string(), HoppGQLRequestResponse)
export type HoppGQLRequestResponses = z.infer<typeof HoppGQLRequestResponses>

export { HoppGQLResponseOriginalRequest } from "./original-request"

export function makeHoppGQLResponseOriginalRequest(
  request: HoppGQLResponseOriginalRequest
): HoppGQLResponseOriginalRequest {
  return { ...request }
}
