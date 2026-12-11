import { z } from "zod"
import { HoppRESTHeaders, HoppRESTRequest } from "../rest"
import { HoppRESTAuth } from "../rest/auth"
import { HoppGQLRequest } from "../graphql"
import { HoppGQLAuth } from "../graphql/auth"
import { generateUniqueRefId } from "../utils/collection"
import { EnvironmentVariable } from "../environment"

export const CollectionVariable = EnvironmentVariable
export type CollectionVariable = z.infer<typeof CollectionVariable>

const collectionFields = z.object({
  id: z.string().optional(),
  _ref_id: z.string().optional(),
  name: z.string(),
  requests: z.array(z.union([HoppRESTRequest, HoppGQLRequest])),
  auth: z.union([HoppRESTAuth, HoppGQLAuth]),
  headers: HoppRESTHeaders,
  variables: z.array(CollectionVariable),
  description: z.string().nullable(),
  preRequestScript: z.string(),
  testScript: z.string(),
  shareCaseVariables: z.boolean().optional(),
})

export const CollectionProperties = collectionFields.pick({
  _ref_id: true,
  auth: true,
  headers: true,
  variables: true,
  description: true,
  preRequestScript: true,
  testScript: true,
  shareCaseVariables: true,
}).partial()

export type HoppCollection = z.output<typeof collectionFields> & { folders: HoppCollection[] }
type CollectionInput = z.input<typeof collectionFields> & { folders: CollectionInput[] }

export const HoppCollection: z.ZodType<HoppCollection, z.ZodTypeDef, CollectionInput> =
  collectionFields.extend({ folders: z.lazy(() => z.array(HoppCollection)) })

export type HoppCollectionVariable = CollectionVariable

export function makeCollection(x: HoppCollection): HoppCollection {
  return {
    ...x,
    _ref_id: x._ref_id ? x._ref_id : generateUniqueRefId("coll"),
  }
}

export function parseCollection(value: unknown): HoppCollection {
  const result = HoppCollection.safeParse(value)
  if (!result.success) throw new Error("Invalid current collection")
  return result.data
}

/**
 * Checks if a request object is a GraphQL request.
 * GQL requests have `query` and `url` fields but no `endpoint` field.
 * @param req The request object to check
 * @returns Whether the request is a HoppGQLRequest
 */
export function isGQLRequest(
  req: HoppRESTRequest | HoppGQLRequest
): req is HoppGQLRequest {
  // Object check first — callers pass raw persisted/imported JSON, and the
  // `in` operator throws on primitives
  return (
    !!req &&
    typeof req === "object" &&
    "query" in req &&
    "url" in req &&
    !("endpoint" in req)
  )
}

/**
 * Checks if a request object is a REST request.
 * REST requests have `endpoint` and `method` fields.
 * @param req The request object to check
 * @returns Whether the request is a HoppRESTRequest
 */
export function isRESTRequest(
  req: HoppRESTRequest | HoppGQLRequest
): req is HoppRESTRequest {
  // Object check first — callers pass raw persisted/imported JSON, and the
  // `in` operator throws on primitives
  return (
    !!req && typeof req === "object" && "endpoint" in req && "method" in req
  )
}
