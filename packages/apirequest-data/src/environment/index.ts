import * as E from "fp-ts/Either"
import { pipe } from "fp-ts/function"
import { z } from "zod"
import { HOPP_SUPPORTED_PREDEFINED_VARIABLES } from "../predefinedVariables"

export const EnvironmentVariable = z.object({
  key: z.string(),
  initialValue: z.string(),
  currentValue: z.string(),
  secret: z.boolean(),
})

export type EnvironmentVariable = z.infer<typeof EnvironmentVariable>

export const Environment = z.object({
  id: z.string(),
  name: z.string(),
  variables: z.array(EnvironmentVariable),
})

export type Environment = z.infer<typeof Environment>

const REGEX_ENV_VAR = /<<([^>]*)>>/g // "<<myVariable>>"

/**
 * How much times can we expand environment variables
 */
const ENV_MAX_EXPAND_LIMIT = 10

/**
 * Error state when there is a suspected loop while
 * recursively expanding variables
 */
const ENV_EXPAND_LOOP = "ENV_EXPAND_LOOP" as const

/**
 * Resolves the effective value of an environment variable while expanding
 * `<<var>>` templates: the current value is what's in use, but an empty current
 * value falls back to the initial value (which acts as the default).
 *
 * This is the single place the current→initial fallback lives for execution /
 * resolution. Surfaces that display the raw current value must NOT go through
 * here — they read `currentValue` directly so an empty value stays empty.
 */
const getResolvedVariableValue = (variable: {
  currentValue?: string
  initialValue?: string
}): string => variable.currentValue || variable.initialValue || ""

export function parseBodyEnvVariablesE(
  body: string,
  env: Environment["variables"],
  // Missing vars stay as literal `<<key>>` by default (long-standing body
  // behavior); pass false to resolve them to "" like parseTemplateStringE
  keepMissingAsKey = true
) {
  let result = body
  let depth = 0

  while (result.match(REGEX_ENV_VAR) != null && depth <= ENV_MAX_EXPAND_LIMIT) {
    result = result.replace(REGEX_ENV_VAR, (key) => {
      const variableName = key.replace(/[<>]/g, "")

      // Prioritise predefined variable values over normal environment variables processing.
      const foundPredefinedVar = HOPP_SUPPORTED_PREDEFINED_VARIABLES.find(
        (preVar) => preVar.key === variableName
      )

      if (foundPredefinedVar) {
        return foundPredefinedVar.getValue()
      }

      const foundEnv = env.find((envVar) => envVar.key === variableName)

      if (foundEnv && "currentValue" in foundEnv) {
        return getResolvedVariableValue(foundEnv)
      }
      return keepMissingAsKey ? key : ""
    })

    depth++
  }

  return depth > ENV_MAX_EXPAND_LIMIT
    ? E.left(ENV_EXPAND_LOOP)
    : E.right(result)
}

/**
 * @deprecated Use `parseBodyEnvVariablesE` instead.
 */
export const parseBodyEnvVariables = (
  body: string,
  env: Environment["variables"],
  keepMissingAsKey = true
) =>
  pipe(
    parseBodyEnvVariablesE(body, env, keepMissingAsKey),
    E.getOrElse(() => body)
  )

export function parseTemplateStringE(
  str: string,
  variables: Environment["variables"],
  maskValue = false,
  showKeyIfSecret = false,
  showKeyIfNotFound = false
) {
  if (!variables || !str) {
    return E.right(str)
  }

  let result = str
  let depth = 0
  let isSecret = false

  while (
    result.match(REGEX_ENV_VAR) != null &&
    depth <= ENV_MAX_EXPAND_LIMIT &&
    !isSecret
  ) {
    const currentResult = decodeURI(encodeURI(result)).replace(
      REGEX_ENV_VAR,
      (_, p1) => {
        // Prioritise predefined variable values over normal environment variables processing.
        const foundPredefinedVar = HOPP_SUPPORTED_PREDEFINED_VARIABLES.find(
          (preVar) => preVar.key === p1
        )

        if (foundPredefinedVar) {
          return foundPredefinedVar.getValue()
        }

        const variable = variables.find((x) => x && x.key === p1)

        if (variable && "currentValue" in variable) {
          // Current value in use, falling back to the initial value when empty.
          const resolvedValue = getResolvedVariableValue(variable)

          // Show the key if it is a secret and explicitly specified
          if (variable.secret && showKeyIfSecret) {
            isSecret = true
            return `<<${p1}>>`
          }
          // Mask the value if it is a secret and explicitly specified
          if (variable.secret && maskValue) {
            return "*".repeat(resolvedValue.length)
          }
          return resolvedValue
        }

        if (showKeyIfNotFound) {
          return `<<${p1}>>`
        }

        return ""
      }
    )

    if (currentResult === result) {
      break
    }

    result = currentResult
    depth++
  }

  return depth > ENV_MAX_EXPAND_LIMIT
    ? E.left(ENV_EXPAND_LOOP)
    : E.right(result)
}

export type NonSecretEnvironmentVariable = Extract<
  EnvironmentVariable,
  { secret: false }
>

export type NonSecretEnvironment = Omit<Environment, "variables"> & {
  variables: NonSecretEnvironmentVariable[]
}

/**
 * @deprecated Use `parseTemplateStringE` instead
 */
export const parseTemplateString = (
  str: string,
  variables: Environment["variables"],
  maskValue = false,
  showKeyIfSecret = false,
  showKeyIfNotFound = false
) =>
  pipe(
    parseTemplateStringE(
      str,
      variables,
      maskValue,
      showKeyIfSecret,
      showKeyIfNotFound
    ),
    E.getOrElse(() => str)
  )
