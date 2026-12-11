import { z } from "zod"
import { GQLHeader } from "../../graphql/headers"
import { HoppGQLAuth } from "../../graphql/auth"

export const HoppGQLResponseOriginalRequest = z.object({
  name: z.string(),
  url: z.string(),
  query: z.string(),
  variables: z.string(),
  headers: z.array(GQLHeader),
  auth: HoppGQLAuth,
})

export type HoppGQLResponseOriginalRequest = z.infer<typeof HoppGQLResponseOriginalRequest>
