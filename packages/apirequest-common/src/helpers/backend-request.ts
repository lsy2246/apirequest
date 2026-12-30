import { workbenchFetch } from "./workbench-update"
import type { Environment, HoppCollectionVariable, HoppGQLRequest, HoppRESTRequest } from "@apirequest/data"
import { body, type RelayResponse } from "@apirequest/kernel"
import type { SandboxPreRequestResult, SandboxTestResult, TestResult } from "@apirequest/js-sandbox"
import type { Either } from "fp-ts/Either"
import { getService } from "~/modules/dioc"
import { KernelInterceptorNativeStore } from "~/platform/std/kernel-interceptors/native/store"
import { parseTemplateString } from "@apirequest/data"
import { serializeRelayRequest, type RelayHistory } from "./relay-request"

type RequestInput = {
  draft: HoppRESTRequest | HoppGQLRequest
  envs: TestResult["envs"]
  ancestorPre: string[]
  ancestorPost: string[]
  variables: HoppCollectionVariable[]
  operationName?: string
  history?: RelayHistory
}

type Result =
  | { scriptError: string }
  | {
      status: number
      statusText: string
      headers: { key: string; value: string }[]
      body: string
      duration: number
      envs: TestResult["envs"]
      requestVariables?: HoppRESTRequest["requestVariables"]
      consoleEntries?: SandboxPreRequestResult["consoleEntries"]
      tests?: Either<string, SandboxTestResult>
    }

async function relayOptions(input: RequestInput) {
  const draft = input.draft
  let url: URL
  try {
    const variables: Environment["variables"] = [...input.variables, ...input.envs.selected, ...input.envs.global]
    url = new URL(parseTemplateString("endpoint" in draft ? draft.endpoint : draft.url, variables), location.href)
  } catch {
    return {}
  }
  const settings = getService(KernelInterceptorNativeStore)
  await settings.whenReady()
  const configured = await serializeRelayRequest(settings.completeRequest({
    id: 0, url: url.href, method: "GET", version: "HTTP/1.1",
  }))
  return { origin: url.origin, relayOptions: {
    timeout: configured.timeout,
    followRedirects: configured.followRedirects,
    security: configured.security,
    proxy: configured.proxy,
  } }
}

export async function executeBackendRequest(input: RequestInput, signal?: AbortSignal): Promise<Result> {
  const response = await workbenchFetch(`${import.meta.env.VITE_BACKEND_API_URL}/auth/local-execute`, {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    headers: { "X-Workbench-Local": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, ...await relayOptions(input) }),
    signal,
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`)
  return result
}

export function decodeExecutionBody(value: string) {
  return Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0))
}

export function backendRelayResponse(result: Exclude<Result, { scriptError: string }>): RelayResponse {
  const bytes = decodeExecutionBody(result.body)
  const headers = Object.fromEntries(result.headers.map(({ key, value }) => [key, value]))
  const end = Date.now()
  return {
    id: end,
    status: result.status,
    statusText: result.statusText,
    version: "HTTP/1.1",
    headers,
    body: body.body(bytes, headers["content-type"]),
    meta: {
      timing: { start: end - result.duration, end },
      size: { headers: 0, body: bytes.length, total: bytes.length },
    },
  }
}

export function executionTests(result: Exclude<Result, { scriptError: string }>): SandboxTestResult {
  const tested = result.tests?._tag === "Right" ? result.tests.right : undefined
  return {
    tests: tested?.tests ?? { descriptor: "root", expectResults: [], children: [] },
    envs: tested?.envs ?? result.envs,
    updatedCookies: tested?.updatedCookies ?? null,
    consoleEntries: [...(result.consoleEntries ?? []), ...(tested?.consoleEntries ?? [])],
  }
}
