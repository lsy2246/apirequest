import { z } from "zod"
import { EnvironmentVariable } from "../environment"

export const GlobalEnvironment = z.object({
  variables: z.array(EnvironmentVariable),
})

export type GlobalEnvironment = z.infer<typeof GlobalEnvironment>
export type GlobalEnvironmentVariable = EnvironmentVariable
