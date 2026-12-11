import { z } from "zod"
import { generateUniqueRefId } from "../utils/collection"
import { HoppGQLRequestResponses } from "../gql-request-response"
import { HoppGQLAuth } from "./auth"
import { GQLHeader } from "./headers"

export * from "./auth"
export * from "./headers"

export const HoppGQLRequest = z.object({
  id: z.string().optional(),
  _ref_id: z.string().optional(),
  name: z.string(),
  url: z.string(),
  headers: z.array(GQLHeader),
  query: z.string(),
  variables: z.string(),
  auth: HoppGQLAuth,
  description: z.string().nullable(),
  responses: HoppGQLRequestResponses,
  preRequestScript: z.string(),
  testScript: z.string(),
})

export type HoppGQLRequest = z.infer<typeof HoppGQLRequest>

export function getDefaultGQLRequest(): HoppGQLRequest {
  return {
    name: "Untitled",
    url: "",
    headers: [],
    variables: "{}",
    query: "",
    auth: {
      authType: "inherit",
      authActive: true,
    },
    _ref_id: generateUniqueRefId("req"),
    description: null,
    responses: {},
    preRequestScript: "",
    testScript: "",
  }
}

/**
 * @deprecated This function is deprecated. Use `HoppGQLRequest` instead.
 */
export function parseGQLRequest(value: unknown): HoppGQLRequest {
  const result = HoppGQLRequest.safeParse(value)
  if (!result.success) throw new Error("Invalid current GraphQL request")
  return result.data
}

export function makeGQLRequest(request: HoppGQLRequest): HoppGQLRequest {
  return { ...request }
}
