import type {
  RunPostRequestScriptOptions,
  RunPreRequestScriptOptions,
  SandboxTestResult,
  TestResult,
} from "@apirequest/js-sandbox"
import {combineScriptsWithIIFE} from "@apirequest/js-sandbox/scripting"
import { runPreRequestScript, runTestScript } from "@apirequest/js-sandbox/node"
import * as E from "fp-ts/Either"
import { createHoppFetchHook } from "./utils/hopp-fetch"

export type WorkbenchScriptInput =
  | ({ stage: "before"; script: string } & Omit<RunPreRequestScriptOptions, "hoppFetchHook">)
  | ({ stage: "after"; script: string } & Omit<RunPostRequestScriptOptions, "hoppFetchHook">)

export async function executeWorkbenchScript(input: WorkbenchScriptInput, signal: AbortSignal) {
  signal.throwIfAborted()
  const hoppFetchHook = createHoppFetchHook(signal)
  // 直接执行的脚本也要捕获 await 后的异常，避免沙盒误报成功并提交暂存数据。
  const script = combineScriptsWithIIFE([input.script])
  if (input.stage === "before") {
    return runPreRequestScript(script, { ...input, hoppFetchHook })()
  }

  const result = await runTestScript(script, { ...input, hoppFetchHook })()
  return E.map((value: TestResult): SandboxTestResult => ({
    envs: value.envs,
    tests: value.tests.length === 1 && value.tests[0].descriptor === "root"
      ? value.tests[0]
      : { descriptor: "root", expectResults: [], children: value.tests },
    updatedCookies: input.cookies,
    consoleEntries: value.consoleEntries,
  }))(result)
}

export type WorkbenchRequestInput = {
  draft: import("@apirequest/data").HoppRESTRequest | import("@apirequest/data").HoppGQLRequest
  envs: WorkbenchScriptInput["envs"]
  ancestorPre: string[]
  ancestorPost: string[]
  variables: import("@apirequest/data").HoppCollectionVariable[]
  operationName?: string
}

export async function prepareWorkbenchRequest(input: WorkbenchRequestInput, signal: AbortSignal) {
  const { HoppGQLRequest, HoppRESTRequest, makeCollection } = await import("@apirequest/data")
  const { isGQLStubRequest, preProcessGQLRequest } = await import("./utils/gql-request")
  const { getEffectiveRESTRequest } = await import("./utils/pre-request")
  const { createRequest } = await import("./utils/request")
  const { default: axios } = await import("axios")

  const gql = HoppGQLRequest.safeParse(input.draft)
  const rest = HoppRESTRequest.safeParse(input.draft)
  if (!gql.success && !rest.success) return E.left("Invalid request draft")
  const request = gql.success
    ? preProcessGQLRequest(gql.data, makeCollection({ name: gql.data.name, description: null, folders: [], requests: [], headers: [], variables: [], preRequestScript: "", testScript: "", auth: { authType: "none", authActive: false } }))
    : rest.data!
  if (isGQLStubRequest(request)) request.gqlRaw.operationName = input.operationName
  const pre = combineScriptsWithIIFE([...input.ancestorPre, request.preRequestScript])
  const post = combineScriptsWithIIFE([request.testScript, ...input.ancestorPost.slice().reverse()])
  const before = pre
    ? await executeWorkbenchScript({ stage: "before", script: pre, request, envs: input.envs, cookies: null }, signal)
    : E.right({ updatedEnvs: input.envs, updatedRequest: undefined, consoleEntries: undefined })

  if (E.isLeft(before)) return before
  if (!("updatedEnvs" in before.right)) return E.left("Invalid pre-request result")
  const { updatedEnvs, updatedRequest, consoleEntries } = before.right
  const final = { ...request, ...updatedRequest }
  const variables = [...updatedEnvs.selected, ...updatedEnvs.global]
  const effective = await getEffectiveRESTRequest(final, { id: "workbench", name: "Workbench", variables }, input.variables)
  signal.throwIfAborted()
  if (E.isLeft(effective)) return E.left(String("data" in effective.left ? effective.left.data ?? effective.left.code : effective.left.code))
  const config = createRequest(effective.right.effectiveRequest)
  const headers = new Headers()
  for (const [key, value] of Object.entries(config.headers ?? {})) {
    if (value !== undefined && value !== null) headers.set(key, String(value))
  }
  let data = config.data
  if (data && typeof data !== "string" && typeof data.getBuffer === "function") {
    Object.entries(data.getHeaders()).forEach(([key, value]) => headers.set(key, String(value)))
    data = data.getBuffer()
  }
  const body = data === undefined || data === null ? undefined : new Response(
    typeof data === "string" || ArrayBuffer.isView(data) || data instanceof FormData
      ? data as BodyInit
      : JSON.stringify(data)
  )
  if (body?.headers.has("content-type") && !headers.has("content-type"))
    headers.set("content-type", body.headers.get("content-type")!)
  const url = axios.getUri(config)
  return E.right({
    relay: {
      url,
      method: config.method ?? final.method,
      headers: Object.fromEntries(headers),
      data: body ? Buffer.from(await body.arrayBuffer()).toString("base64") : undefined,
    },
    request: final,
    post,
    envs: updatedEnvs,
    consoleEntries,
  })
}
