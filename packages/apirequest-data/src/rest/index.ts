import * as Eq from "fp-ts/Eq"
import * as S from "fp-ts/string"
import cloneDeep from "lodash/cloneDeep"
import { z } from "zod"
import { lodashIsEqualEq, mapThenEq, undefinedEq } from "../utils/eq"
import { HoppRESTHeaders, HoppRESTParams, HoppRESTRequestVariables } from "./fields"
import { HoppRESTReqBody } from "./body"
import { HoppRESTRequestResponses } from "../rest-request-response"
import { generateUniqueRefId } from "../utils/collection"

export * from "./content-types"
export * from "./auth"
export * from "./fields"
export * from "./body"
export { HoppRESTRequestResponse, HoppRESTRequestResponses } from "../rest-request-response"

export const HoppRESTCurlOptions = z.object({
  flags: z.array(z.enum(["f", "s", "S", "L", "i", "fail-with-body"])),
  output: z.string().min(1).optional(),
})

export const HoppRESTRequest = z.object({
  id: z.string().optional(),
  _ref_id: z.string().optional(),
  name: z.string(),
  method: z.string(),
  endpoint: z.string(),
  params: HoppRESTParams,
  headers: HoppRESTHeaders,
  preRequestScript: z.string(),
  testScript: z.string(),
  body: HoppRESTReqBody,
  requestVariables: HoppRESTRequestVariables,
  responses: HoppRESTRequestResponses,
  designEnvironmentID: z.string().optional(),
  designVariables: z.record(z.string()).optional(),
  description: z.string().nullable(),
  curlOptions: HoppRESTCurlOptions.optional(),
  queryEncoding: z.boolean().optional(),
})

export type HoppRESTRequest = z.infer<typeof HoppRESTRequest>

const HoppRESTRequestEq = Eq.struct<HoppRESTRequest>({
  id: undefinedEq(S.Eq),
  body: lodashIsEqualEq,
  endpoint: S.Eq,
  headers: mapThenEq(
    (arr) => arr.filter((h: any) => h.key !== "" && h.value !== ""),
    lodashIsEqualEq
  ),
  params: mapThenEq(
    (arr) => arr.filter((p: any) => p.key !== "" && p.value !== ""),
    lodashIsEqualEq
  ),
  method: S.Eq,
  name: S.Eq,
  preRequestScript: S.Eq,
  testScript: S.Eq,
  requestVariables: mapThenEq(
    (arr) => arr.filter((v: any) => v.key !== "" && v.value !== ""),
    lodashIsEqualEq
  ),
  responses: lodashIsEqualEq,
  designEnvironmentID: undefinedEq(S.Eq),
  designVariables: lodashIsEqualEq,
  curlOptions: lodashIsEqualEq,
  queryEncoding: lodashIsEqualEq,
  _ref_id: undefinedEq(S.Eq),
  description: lodashIsEqualEq,
})

export type HoppRESTParam = HoppRESTRequest["params"][number]
export type HoppRESTHeader = HoppRESTRequest["headers"][number]
export type HoppRESTRequestVariable =
  HoppRESTRequest["requestVariables"][number]

export const isEqualHoppRESTRequest = HoppRESTRequestEq.equals

export function makeRESTRequest(
  x: HoppRESTRequest
): HoppRESTRequest {
  return {
    _ref_id: x._ref_id ?? generateUniqueRefId("req"),
    ...x,
  }
}

export function getDefaultRESTRequest(): HoppRESTRequest {
  const ref_id = generateUniqueRefId("req")
  return {
    endpoint: "",
    name: "Untitled",
    params: [],
    headers: [],
    method: "GET",
    preRequestScript: "",
    testScript: "",
    body: {
      contentType: null,
      body: null,
    },
    requestVariables: [],
    responses: {},
    _ref_id: ref_id,
    description: null,
  }
}

export function parseRESTRequest(value: unknown): HoppRESTRequest {
  const result = HoppRESTRequest.safeParse(value)
  if (!result.success) throw new Error("Invalid current REST request")
  return result.data
}
