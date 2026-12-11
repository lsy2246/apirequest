import { z } from "zod"

export const HoppRESTParams = z.array(
  z.object({
    key: z.string(),
    value: z.string(),
    active: z.boolean(),
    description: z.string(),
  })
)

export type HoppRESTParams = z.infer<typeof HoppRESTParams>

export const HoppRESTHeaders = z.array(
  z.object({
    key: z.string(),
    value: z.string(),
    active: z.boolean(),
    description: z.string(),
  })
)

export type HoppRESTHeaders = z.infer<typeof HoppRESTHeaders>

export const HoppRESTRequestVariables = z.array(
  z.object({
    key: z.string(),
    value: z.string(),
    active: z.boolean(),
  })
)

export type HoppRESTRequestVariables = z.infer<typeof HoppRESTRequestVariables>
