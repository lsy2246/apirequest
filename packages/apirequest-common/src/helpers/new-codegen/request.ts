import { type Environment, makeRESTRequest } from "@apirequest/data"
import type { HoppRequestDocument } from "~/helpers/tab/document"
import { type CodegenName, generateCode } from "~/helpers/new-codegen"
import { getEffectiveRESTRequest, resolvesEnvsInBody } from "~/helpers/utils/EffectiveURL"
import { getAggregateEnvsWithCurrentValue } from "~/newstore/environments"
import {
  getEffectiveVariablesForRequest,
  filterNonEmptyEnvironmentVariables,
} from "~/helpers/utils/environments"
import type { AggregateEnvironment } from "~/newstore/environments"
const getFinalURL = (input: string): string => {
  // If the URL is empty, return "https://"
  // This is to ensure that the URL is always valid and can be used in code generation
  if (!input) {
    return "https://"
  }

  let url = input.trim()

  // Fix malformed protocols
  url = url.replace(/^https?:\s*\/+\s*/i, (match) =>
    match.toLowerCase().startsWith("https") ? "https://" : "http://"
  )

  // If the URL does not start with http(s):// or is not a variable, prepend http(s)://
  // If the URL starts with <<, it is a variable and should not be modified
  if (!/^https?:\/\//i.test(url) && !url.startsWith("<<")) {
    const endpoint = url
    const domain = endpoint.split(/[/:#?]+/)[0]

    // Check if the domain is a local address or an IP address
    // If it is, use http, otherwise use https
    const isLocalOrIP = /^(localhost|(\d{1,3}\.){3}\d{1,3})$/.test(domain)
    url = (isLocalOrIP ? "http://" : "https://") + endpoint
  }

  return url
}

export async function generateRequestCode(
  document: HoppRequestDocument,
  selectedCodegenType: CodegenName,
  aggregateEnvs: AggregateEnvironment[] = getAggregateEnvsWithCurrentValue()
) {
  const inheritedVariables = document.inheritedProperties?.variables ?? []
  const resolvedEnvs = getEffectiveVariablesForRequest(
    undefined,
    inheritedVariables,
    aggregateEnvs
  )

  const filteredVariables = filterNonEmptyEnvironmentVariables(resolvedEnvs)

  const environment: Environment = { id: "env", name: "Env", variables: filteredVariables }
  const finalRequest = {
    ...document.request,
    requestVariables: [],
    headers: [
      ...(document.inheritedProperties?.headers
        ?.flatMap((header) => header.inheritedHeader)
        ?.filter(Boolean) ?? []),
      ...document.request.headers,
    ],
  }

  const effectiveRequest = await getEffectiveRESTRequest(finalRequest, environment, true)

  // Build the request object for code generation
  const codegenRequest = makeRESTRequest({
    ...effectiveRequest,
    body: resolvesEnvsInBody(effectiveRequest.body, environment),
    headers: effectiveRequest.effectiveFinalHeaders.map((header) => ({
      ...header,
      active: true,
    })),
    params: effectiveRequest.effectiveFinalParams.map((param) => ({
      ...param,
      active: true,
    })),
    endpoint: getFinalURL(effectiveRequest.effectiveFinalURL),
    requestVariables: effectiveRequest.effectiveFinalRequestVariables.map((requestVariable) => ({
      ...requestVariable,
      active: true,
    })),
  })

  const codeResult = generateCode(selectedCodegenType, codegenRequest)

  return codeResult
}
