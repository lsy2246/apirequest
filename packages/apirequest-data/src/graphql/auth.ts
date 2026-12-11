import { z } from "zod"
import { HoppRESTAuthAWSSignature, HoppRESTAuthOAuth2 } from "../rest/auth"

export { HoppRESTAuthOAuth2 as HoppGQLAuthOAuth2 } from "../rest/auth"

export const HoppGQLAuthNone = z.object({
  authType: z.literal("none"),
})

export type HoppGQLAuthNone = z.infer<typeof HoppGQLAuthNone>

export const HoppGQLAuthBasic = z.object({
  authType: z.literal("basic"),

  username: z.string().default(""),
  password: z.string().default(""),
})

export type HoppGQLAuthBasic = z.infer<typeof HoppGQLAuthBasic>

export const HoppGQLAuthBearer = z.object({
  authType: z.literal("bearer"),

  token: z.string().default(""),
})

export type HoppGQLAuthBearer = z.infer<typeof HoppGQLAuthBearer>

export const HoppGQLAuthInherit = z.object({
  authType: z.literal("inherit"),
})

export type HoppGQLAuthInherit = z.infer<typeof HoppGQLAuthInherit>

export const HoppGQLAuthAPIKey = z.object({
  authType: z.literal("api-key"),
  key: z.string(),
  value: z.string(),
  addTo: z.enum(["HEADERS", "QUERY_PARAMS"]),
})
export type HoppGQLAuthAPIKey = z.infer<typeof HoppGQLAuthAPIKey>

export const HoppGQLAuthAWSSignature = HoppRESTAuthAWSSignature
export type HoppGQLAuthAWSSignature = z.infer<typeof HoppGQLAuthAWSSignature>

export const HoppGQLAuth = z
  .discriminatedUnion("authType", [
    HoppGQLAuthNone,
    HoppGQLAuthInherit,
    HoppGQLAuthBasic,
    HoppGQLAuthBearer,
    HoppRESTAuthOAuth2,
    HoppGQLAuthAPIKey,
    HoppGQLAuthAWSSignature,
  ])
  .and(
    z.object({
      authActive: z.boolean(),
    })
  )

export type HoppGQLAuth = z.infer<typeof HoppGQLAuth>
