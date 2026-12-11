import { z } from "zod"
import { CaseMapSchema } from "./request-case"

/** Shared defaults and limits for saved automation plans and their runners. */
export const AutomationConfigSchema = z
  .object({
    dimension: z.enum(["model", "pricing", "gateway", "sichen"]).optional(),
    iterations: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
    delay: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    stopOnError: z.boolean().default(false),
    persistResponses: z.boolean().default(true),
    keepVariableValues: z.boolean().default(false),
    executeScripts: z.boolean().default(true),
    // Saved case definitions travel with the plan so background runs do not
    // depend on an open browser. Request-only plans omit this field.
    requestCases: CaseMapSchema.optional(),
    selectedCaseIDs: z.array(z.string()).optional(),
    selectedRequestIDs: z.array(z.string()).optional(),
    casesOnly: z.boolean().optional(),
    webhook: z
      .object({
        enabled: z.boolean().default(false),
        includeErrorDetails: z.boolean().default(false),
        channelIDs: z.array(z.string().min(1).max(200)).optional(),
      })
      .strict()
      .refine(
        (value) =>
          !value.enabled ||
          value.channelIDs === undefined ||
          value.channelIDs.length > 0,
        "Select at least one notification channel"
      )
      .optional(),
  })
  .strict()

export type AutomationConfig = z.infer<typeof AutomationConfigSchema>

export function getAutomationConfig(config: Partial<AutomationConfig> = {}): AutomationConfig {
  return AutomationConfigSchema.parse(config)
}
