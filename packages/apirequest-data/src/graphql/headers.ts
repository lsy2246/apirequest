import { z } from "zod"

export const GQLHeader = z.object({
  key: z.string(),
  value: z.string(),
  active: z.boolean(),
  description: z.string(),
})

export type GQLHeader = z.infer<typeof GQLHeader>
