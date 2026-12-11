import { defineVersion } from "verzod"
import { z } from "zod"
import { V5_SCHEMA } from "./5"

export const V6_SCHEMA = V5_SCHEMA.omit({ auth: true }).extend({
  v: z.literal("6"),
})

export default defineVersion({
  initial: false,
  schema: V6_SCHEMA,
  up(old: z.infer<typeof V5_SCHEMA>) {
    return V6_SCHEMA.parse({ ...old, v: "6" })
  },
})
