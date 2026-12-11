import { z } from "zod"
import { HoppRESTHeaders, HoppRESTParams, HoppRESTRequestVariables } from "../../rest/fields"
import { HoppRESTReqBody } from "../../rest/body"

export const HoppRESTResponseOriginalRequest = z.object({
  name: z.string(),
  method: z.string(),
  endpoint: z.string(),
  headers: HoppRESTHeaders,
  params: HoppRESTParams,
  body: HoppRESTReqBody,
  requestVariables: HoppRESTRequestVariables,
})

export type HoppRESTResponseOriginalRequest = z.infer<typeof HoppRESTResponseOriginalRequest>
