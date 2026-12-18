import { snapshotRESTRequest } from "./test-runner/request-snapshot"
import { decodeExecutionBody, executeBackendRequest, executionTests } from "~/helpers/backend-request"
import { isHistoryStoreEnabled } from "~/lib/sync/history/status"
import { settingsStore } from "~/newstore/settings"
import { emptyRunnerTestResult } from "./test-runner/report"
import {
  Cookie,
  Environment,
  HoppCollectionVariable,
  HoppRESTHeader,
  HoppRESTHeaders,
  HoppRESTRequest,
  HoppRESTRequestVariable,
} from "@apirequest/data"
import {
  SandboxPreRequestResult,
  SandboxTestResult,
  TestDescriptor,
  TestResult,
} from "@apirequest/js-sandbox"
import * as A from "fp-ts/Array"
import * as E from "fp-ts/Either"
import * as O from "fp-ts/Option"
import { flow, pipe } from "fp-ts/function"
import { cloneDeep, isEqual } from "lodash-es"
import { firstValueFrom, fromEvent, Subject } from "rxjs"
import { filter, takeUntil } from "rxjs/operators"
import { Ref } from "vue"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import { getService } from "~/modules/dioc"
import {
  combineScriptsWithIIFE,
  hasActualScript,
} from "@apirequest/js-sandbox/scripting"
import { createHoppFetchHook } from "~/helpers/hopp-fetch"
import { KernelInterceptorService } from "~/services/kernel-interceptor.service"
import {
  environmentsStore,
  getCurrentEnvironment,
  getEnvironment,
  getGlobalVariables,
  SelectedEnvironmentIndex,
  setGlobalEnvVariables,
  updateEnvironment,
} from "~/newstore/environments"
import { platform } from "~/platform"
import { CookieJarService } from "~/services/cookie-jar.service"
import {
  CurrentValueService,
  Variable,
} from "~/services/current-environment-value.service"
import {
  SecretEnvironmentService,
  SecretVariable,
} from "~/services/secret-environment.service"
import { createRESTNetworkRequestStream } from "./network"
import { HoppRequestDocument } from "./tab/document"
import { stripIterationVarsFromEnvs } from "./runner/iteration-vars"
import {
  getTemporaryVariables,
  scriptEnvsToTemporaryVariables,
  setTemporaryVariables,
} from "./runner/temp_envs"
import { HoppRESTResponse } from "./types/HoppRESTResponse"
import { HoppTestData, HoppTestResult } from "./types/HoppTestResult"
import { getEffectiveRESTRequest } from "./utils/EffectiveURL"
import {
  getCombinedEnvVariables,
  filterNonEmptyEnvironmentVariables,
} from "./utils/environments"
import {
  nonSecretKeysOf,
  frozenInitialValueForWire,
} from "./utils/scriptEnvWriteback"
import { transformInheritedCollectionVariablesToAggregateEnv } from "./utils/inheritedCollectionVarTransformer"
import { isJSONContentType } from "./utils/contenttypes"
import { applyScriptRequestUpdates } from "./experimental-sandbox-integration"
import { runDispatchWithOutSyncing } from "~/lib/sync"
import { debugEnvironmentID, requestEnvironment } from "./request-environment"
const secretEnvironmentService = getService(SecretEnvironmentService)
const currentEnvironmentValueService = getService(CurrentValueService)
// `getService(CookieJarService)` at module top level would construct
// the service during ESM evaluation. `onServiceInit` then reads
// `window.__KERNEL__.store` and throws because `createHoppApp` has
// not yet called `initKernel(...)` at that point.
const getCookieJarService = () => getService(CookieJarService)
const kernelInterceptorService = getService(KernelInterceptorService)
export type InitialEnvironmentState = {
  initialGlobalEnvs: Environment["variables"]
  initialEnvID: string
  initialSelectedEnvs: Environment["variables"]
  initialEnvironmentIndex: SelectedEnvironmentIndex
  initialEnvName: string
  initialEnvs: TestResult["envs"] & {
    temp: Environment["variables"]
  }
  initialEnvsForComparison: TestResult["envs"]
}
/**
 * Waits for the browser to commit and paint DOM updates.
 * Uses double requestAnimationFrame to ensure the browser has actually rendered changes.
 * This is critical for ensuring loading states (like Send → Cancel button) are visible
 * before starting async work like script execution or network requests.
 *
 * @returns Promise that resolves after the browser has painted
 */
export const waitForBrowserPaint = (): Promise<void> => {
  return new Promise((resolve) => {
    // First RAF queues callback for next frame
    requestAnimationFrame(() => {
      // Second RAF ensures paint has actually occurred
      requestAnimationFrame(() => {
        resolve()
      })
    })
  })
}
// Empty env state for isolated runs (embeds) — viewer envs must not
// resolve into a shared request's execution
export const emptyInitialEnvironmentState = (): InitialEnvironmentState => ({
  initialGlobalEnvs: [],
  initialEnvID: "",
  initialSelectedEnvs: [],
  initialEnvironmentIndex: { type: "NO_ENV_SELECTED" },
  initialEnvName: "",
  initialEnvs: { global: [], selected: [], temp: [] },
  initialEnvsForComparison: { global: [], selected: [] },
})
/**
 * Captures the initial environment state before request execution
 * So that we can compare and update environment variables after test script execution
 * because the current environment can change during the request execution.
 * @returns Object containing all initial environment states needed for comparison and updates
 */
export const captureInitialEnvironmentState = (environmentID?: string): InitialEnvironmentState => {
  // Capture initial environment state before request execution
  const initialGlobalEnvs = resolveEnvVars(
    "Global",
    cloneDeep(getGlobalVariables())
  )
  const selected = environmentID === undefined
    ? getCurrentEnvironment()
    : requestEnvironment(environmentID, environmentsStore.value.environments)
  const { id: initialEnvID, variables: initialEnvVariables, name: initialEnvName } = selected
  const initialSelectedEnvs = resolveEnvVars(initialEnvID, initialEnvVariables)
  const index = environmentID ? environmentsStore.value.environments.findIndex(env => env.id === environmentID) : -1
  const initialEnvironmentIndex: SelectedEnvironmentIndex = environmentID === undefined
    ? cloneDeep(environmentsStore.value.selectedEnvironmentIndex)
    : index >= 0 ? { type: "MY_ENV", index } : { type: "NO_ENV_SELECTED" }
  // Snapshot for the post-script diff. Both this and the sandbox receive
  // secret-hydrated values from `getCombinedEnvVariables`, so reading a
  // secret doesn't show up as a change in `hasScopeChanges`.
  const initialEnvs = getCombinedEnvVariables(undefined, selected)
  const initialEnvsForComparison: TestResult["envs"] = {
    global: initialEnvs.global,
    selected: initialEnvs.selected,
  }
  return {
    initialGlobalEnvs,
    initialEnvID,
    initialSelectedEnvs,
    initialEnvironmentIndex,
    initialEnvName,
    initialEnvs,
    initialEnvsForComparison,
  }
}
export const getTestableBody = (
  res: HoppRESTResponse & {
    type: "success" | "fail"
  }
) => {
  const contentTypeHeader = res.headers.find(
    (h: HoppRESTHeader) => h.key.toLowerCase() === "content-type"
  )
  const rawBody = new TextDecoder("utf-8")
    .decode(res.body)
    .replaceAll("\x00", "")
  const x = pipe(
    // This pipeline just decides whether JSON parses or not
    contentTypeHeader && isJSONContentType(contentTypeHeader.value)
      ? O.of(rawBody)
      : O.none,
    // Try parsing, if failed, go to the fail option
    O.chain((body) => O.tryCatch(() => JSON.parse(body))),
    // If JSON, return that (get), else return just the body string (else)
    O.getOrElse<any | string>(() => rawBody)
  )
  return x
}
/**
 * Combines the request, collection, and environment (temporary/selected/global)
 * variables into a single precedence-ordered list. Order is precedence: earlier
 * entries win, and de-duplication (keeping the first non-empty occurrence) is
 * applied later by `filterNonEmptyEnvironmentVariables`.
 * The priority is as follows:
 * 1. Request variables
 * 2. Collection variables (inherited)
 * 3. Temporary variables (if any)
 * 4. Selected environment variables
 * 5. Global environment variables
 * @param variables The environment variables to combine
 * @returns The combined environment variables
 */
export const combineEnvVariables = (variables: {
  environments: {
    selected: Environment["variables"]
    global: Environment["variables"]
    temp?: Environment["variables"]
  }
  requestVariables: Environment["variables"]
  collectionVariables: Environment["variables"]
}) => [
  ...variables.requestVariables,
  ...variables.collectionVariables,
  ...(variables.environments.temp ?? []),
  ...variables.environments.selected,
  ...variables.environments.global,
]
export const executedResponses$ = new Subject<
  HoppRESTResponse & {
    type: "success" | "fail"
    historyRequestId?: string
  }
>()
/**
 * This will update the environment variables in the current environment
 * and secret environment service.
 * @param envs The environment variables to update
 * @param type Whether the environment variables are global or selected
 * @param initialEnvID The initial environment ID to use for updates
 * @returns the updated environment variables
 */
const updateEnvironments = (
  envs: Environment["variables"],
  type: "global" | "selected",
  initialEnvID?: string,
  // Keys that existed as NON-secret variables before this run (see
  // `nonSecretKeysOf`). Used to freeze the shared `initialValue`: a script only
  // ever changes `currentValue`, so a pre-existing non-secret var keeps its
  // default while a script-created (or since-demoted-secret) key goes out empty.
  existingNonSecretKeys?: ReadonlySet<string>
) => {
  const envID =
    type === "selected" ? initialEnvID || getCurrentEnvironment().id : "Global"
  const updatedSecretEnvironments: SecretVariable[] = []
  const nonSecretVariables: Variable[] = []
  const updatedEnv = pipe(
    envs,
    A.mapWithIndex((index, e) => {
      if (e.secret) {
        updatedSecretEnvironments.push({
          key: e.key,
          value: e.currentValue ?? "",
          varIndex: index,
          initialValue: e.initialValue ?? "",
        })
        // Secret values stay client-side only (they were saved into the
        // local secret service above). Both `initialValue` and
        // `currentValue` are cleared on the wire payload so the secret
        // never leaves the device.
        return {
          key: e.key,
          secret: e.secret,
          initialValue: "",
          currentValue: "",
        }
      }
      nonSecretVariables.push({
        key: e.key,
        isSecret: e.secret ?? false,
        varIndex: index,
        currentValue: e.currentValue ?? "",
      })
      // `currentValue` is per-user/per-session by APIRequest convention and
      // is never persisted server-side. The actual value lives in the local
      // `currentEnvironmentValueService` (populated above); the wire payload
      // gets it cleared so test-script env updates can't leak per-user state
      // into the team backend.
      //
      // The shared `initialValue` is the editor's to change, never a script's:
      // a pre-existing non-secret var keeps its own default; a script-created
      // (or since-demoted-secret) key goes out empty, so a per-user/runtime
      // value — or a resolved secret — can't become a shared default. Keyed by
      // membership (not a value lookup), so duplicate keys keep their own value.
      return {
        key: e.key,
        secret: e.secret ?? false,
        initialValue: existingNonSecretKeys
          ? frozenInitialValueForWire(e, existingNonSecretKeys)
          : (e.initialValue ?? ""),
        currentValue: "",
      }
    })
  )
  if (envID) {
    secretEnvironmentService.addSecretEnvironment(
      envID,
      updatedSecretEnvironments
    )
    currentEnvironmentValueService.addEnvironment(envID, nonSecretVariables)
  }
  return updatedEnv
}
/**
 * Get the environment variable value from the secret environment service
 * @param envID The environment ID
 * @param index The index of the environment variable
 * @returns Current value and initial value of the environment variable
 */
const getSecretEnvironmentVariableValue = (
  envID: string,
  index: number
): {
  value: string
  initialValue?: string
} | null => {
  return secretEnvironmentService.getSecretEnvironmentVariableValue(
    envID,
    index
  )
}
/**
 * Get the environment variable value from the current environment
 * @param envID The environment ID
 * @param index The index of the environment variable
 * @param isSecret Whether the environment variable is a secret
 * @returns Current value of the environment variable
 */
const getEnvironmentVariableValue = (
  envID: string,
  index: number
): string | undefined => {
  return currentEnvironmentValueService.getEnvironmentVariableValue(
    envID,
    index
  )
}
// Re-exported for consumers that resolve envs the same way the runner does
// (the GQL tab-connection service imports it from here)
export { filterNonEmptyEnvironmentVariables }
export const delegatePreRequestScriptRunner = (
  request: HoppRESTRequest,
  envs: {
    global: Environment["variables"]
    selected: Environment["variables"]
    temp: Environment["variables"]
  },
  cookies: Cookie[] | null,
  inheritedPreRequestScripts: string[] = [],
  signal?: AbortSignal
): Promise<E.Either<string, SandboxPreRequestResult>> => {
  const { preRequestScript } = request
  // Pre-request order: root → request.
  const combinedScript = combineScriptsWithIIFE([
    ...inheritedPreRequestScripts,
    preRequestScript,
  ])
  // Short-circuit empty scripts to avoid unnecessary WASM initialization
  if (combinedScript.length === 0) {
    return Promise.resolve(
      E.right({
        updatedEnvs: envs,
        updatedCookies: cookies,
      })
    )
  }
  if (import.meta.env.VITE_WORKBENCH_WEB) {
    return workbenchMcpAPI<E.Either<string, SandboxPreRequestResult>>(
      "execution/scripts", { stage: "before", script: combinedScript, envs, request, cookies }, signal
    ).catch((error: Error) => E.left(error.message))
  }
  return import("@apirequest/js-sandbox/web").then(({ runPreRequestScript }) =>
    runPreRequestScript(combinedScript, {
      envs, request, cookies, hoppFetchHook: createHoppFetchHook(kernelInterceptorService, undefined, signal),
    })
  )
}
export const runPostRequestScript = (
  envs: TestResult["envs"],
  request: HoppRESTRequest,
  response: HoppRESTResponse,
  cookies: Cookie[] | null,
  inheritedTestScripts: string[] = [],
  signal?: AbortSignal
): Promise<E.Either<string, SandboxTestResult>> => {
  const { testScript } = request
  // Test order: request → root (reverse of pre-request).
  const combinedScript = combineScriptsWithIIFE([
    testScript,
    ...inheritedTestScripts.slice().reverse(),
  ])
  // Short-circuit empty scripts to avoid unnecessary WASM initialization
  if (combinedScript.length === 0) {
    return Promise.resolve(
      E.right({
        tests: { descriptor: "root", expectResults: [], children: [] },
        envs,
        consoleEntries: [],
        updatedCookies: cookies,
      } satisfies SandboxTestResult)
    )
  }
  if (import.meta.env.VITE_WORKBENCH_WEB) {
    return workbenchMcpAPI<E.Either<string, SandboxTestResult>>(
      "execution/scripts", { stage: "after", script: combinedScript, envs, request, response, cookies }, signal
    ).catch((error: Error) => E.left(error.message))
  }
  return import("@apirequest/js-sandbox/web").then(({ runTestScript }) =>
    runTestScript(combinedScript, {
      envs, request, response, cookies, hoppFetchHook: createHoppFetchHook(kernelInterceptorService, undefined, signal),
    })
  )
}
/** Runs and settles a REST request on its originating document. */
export type RequestExecutionScope = {
  environment: InitialEnvironmentState
  onUpdate: (envs: TestResult["envs"]) => void
}

export async function runRESTRequest(
  document: HoppRequestDocument,
  { isolatedEnvs, scope }: { isolatedEnvs?: boolean; scope?: RequestExecutionScope } = {}
) {
  if (document.cancelFunction) return

  const { request } = document
  const abort = new AbortController()
  document.cancelFunction = () => {
    abort.abort()
    document.cancelFunction = undefined
    document.requestStartedAt = undefined
    document.response = null
    document.requestCancelled = true
    document.testResults = undefined
  }
  document.requestStartedAt = performance.now()
  document.requestCancelled = false
  document.response = { type: "loading", req: request }
  document.testResults = null

  try {
    const response = await executeRESTRequest(document, abort.signal, isolatedEnvs, scope)
    if (abort.signal.aborted) return
    document.response = response
    document.testResults ??= {
      ...emptyRunnerTestResult(),
      scriptError: response.type === "script_fail",
    }
  } catch (error) {
    if (abort.signal.aborted) return
    document.response = { type: "network_fail", req: request, error }
    document.testResults = emptyRunnerTestResult()
  } finally {
    if (!abort.signal.aborted) {
      document.cancelFunction = undefined
      document.requestStartedAt = undefined
    }
  }
}

async function executeRESTRequest(
  document: HoppRequestDocument,
  signal: AbortSignal,
  isolatedEnvs = false,
  scope?: RequestExecutionScope
): Promise<HoppRESTResponse> {
  const { request, inheritedProperties } = document
  const inheritedHeaders = inheritedProperties?.headers
    ?.filter((header) => header.inheritedHeader)
    .map((header) => header.inheritedHeader!)
  const requestHeaders: HoppRESTHeaders = [
    ...(inheritedHeaders ?? []),
    ...request.headers,
  ]
  const resolvedRequest: HoppRESTRequest = {
    ...request,
    headers: requestHeaders,
  }
  const inheritedScripts = inheritedProperties?.scripts ?? []
  const environment = scope?.environment ?? (isolatedEnvs
    ? emptyInitialEnvironmentState()
    : captureInitialEnvironmentState(debugEnvironmentID(request)))
  const {
    initialGlobalEnvs,
    initialEnvID,
    initialSelectedEnvs,
    initialEnvironmentIndex,
    initialEnvName,
    initialEnvs,
    initialEnvsForComparison,
  } = environment
  const recordWebHistory = import.meta.env.VITE_WORKBENCH_WEB &&
    !isolatedEnvs && settingsStore.value.RECORD_HISTORY && isHistoryStoreEnabled.value

  if (import.meta.env.VITE_WORKBENCH_WEB && [
    request.preRequestScript,
    request.testScript,
    ...inheritedScripts.flatMap((script) => [script.preRequestScript, script.testScript]),
  ].some(hasActualScript)) {
    const snapshot = cloneDeep(request)
    const response = await executeBackendRequest({
      draft: cloneDeep(resolvedRequest),
      envs: initialEnvs,
      ancestorPre: inheritedScripts.map((script) => script.preRequestScript),
      ancestorPost: inheritedScripts.map((script) => script.testScript),
      variables: transformInheritedCollectionVariablesToAggregateEnv(inheritedProperties?.variables ?? []),
      history: recordWebHistory
        ? { protocol: "REST", request: snapshot, requestID: snapshot.id ?? snapshot._ref_id }
        : undefined,
    }, signal)
    signal.throwIfAborted()
    if ("scriptError" in response) {
      return { type: "script_fail", error: new Error(response.scriptError) }
    }
    const tests = executionTests(response)
    if (scope) scope.onUpdate(tests.envs)
    else if (!isolatedEnvs && hasEnvironmentChanges(initialEnvsForComparison, tests.envs)) {
      updateEnvsAfterTestScript(tests.envs, initialEnvironmentIndex, initialEnvName,
        initialEnvsForComparison, initialEnvID)
    }
    if (response.requestVariables && document.request === request)
      document.request.requestVariables = response.requestVariables
    const bytes = decodeExecutionBody(response.body)
    document.testResults = {
      ...translateToSandboxTestResults(tests, initialGlobalEnvs, initialSelectedEnvs),
      scriptError: response.tests?._tag === "Left",
      scriptErrorDetails: response.tests?._tag === "Left" ? response.tests.left : undefined,
    }
    return {
      type: "success", req: snapshot, headers: response.headers, body: bytes.buffer,
      statusCode: response.status, statusText: response.statusText,
      meta: { responseDuration: response.duration, responseSize: bytes.length },
    }
  }

  const historyRequestId = document.saveContext
    ? (request.id ?? request._ref_id)
    : undefined
  const cookieJarEntries = isolatedEnvs ? null : getCookieJarEntries()
  const inheritedPreRequestScripts = inheritedScripts
    .map((script) => script.preRequestScript)
    .filter(hasActualScript)
  const inheritedTestScripts = inheritedScripts
    .map((script) => script.testScript)
    .filter(hasActualScript)

  const preRequestScriptResult = await delegatePreRequestScriptRunner(
    resolvedRequest,
    initialEnvs,
    cookieJarEntries,
    inheritedPreRequestScripts,
    signal
  )
  signal.throwIfAborted()
  if (E.isLeft(preRequestScriptResult)) {
    return {
      type: "script_fail",
      error: { name: "PreRequestScriptError", message: preRequestScriptResult.left },
    }
  }

  const finalRequestVariables = request.requestVariables.map((v: HoppRESTRequestVariable) => {
    if (v.active) {
      return { key: v.key, initialValue: v.value, currentValue: v.value, secret: false }
    }
    return []
  })
  const collectionVariables = transformInheritedCollectionVariablesToAggregateEnv(
    inheritedProperties?.variables ?? []
  ).map(({ key, initialValue, currentValue, secret }) => ({
    key,
    initialValue,
    currentValue,
    secret,
  }))
  const finalRequest = applyScriptRequestUpdates(
    resolvedRequest,
    preRequestScriptResult.right.updatedRequest
  )
  if (document.request === request) {
    document.request.requestVariables = finalRequest.requestVariables
  }
  const finalEnvs = {
    environments: preRequestScriptResult.right.updatedEnvs,
    requestVariables: finalRequestVariables as Environment["variables"],
    collectionVariables,
  }
  const finalEnvsWithNonEmptyValues = filterNonEmptyEnvironmentVariables(
    combineEnvVariables(finalEnvs)
  )
  const effectiveRequest = await getEffectiveRESTRequest(
    finalRequest,
    { id: "env-id", name: "Env", variables: finalEnvsWithNonEmptyValues },
    false,
    false,
    !isolatedEnvs
  )
  signal.throwIfAborted()
  const [stream, cancelNetwork] = createRESTNetworkRequestStream(effectiveRequest, {
    noCookieJar: isolatedEnvs,
    history: recordWebHistory
      ? { protocol: "REST", request, requestID: historyRequestId }
      : undefined,
  })
  signal.addEventListener("abort", cancelNetwork, { once: true })
  const response = await firstValueFrom(
    stream.pipe(
      filter((result) => result.type !== "loading"),
      takeUntil(fromEvent(signal, "abort"))
    )
  ).finally(() => signal.removeEventListener("abort", cancelNetwork))
  signal.throwIfAborted()
  if (response.type !== "success" && response.type !== "fail") return response

  document.response = response
  if (!import.meta.env.VITE_WORKBENCH_WEB && !isolatedEnvs) {
    executedResponses$.next({ ...response, historyRequestId })
  }
  const postRequestScriptResult = await runPostRequestScript(
    preRequestScriptResult.right.updatedEnvs,
    response.req,
    {
      status: response.statusCode,
      body: getTestableBody(response),
      headers: response.headers,
      statusText: response.statusText,
      responseTime: response.meta.responseDuration,
    },
    preRequestScriptResult.right.updatedCookies ?? null,
    inheritedTestScripts,
    signal
  )
  signal.throwIfAborted()
  if (E.isLeft(postRequestScriptResult)) {
    console.error("[Post-Request Script Error]", postRequestScriptResult.left)
    document.testResults = { ...emptyRunnerTestResult(), scriptError: true, scriptErrorDetails: postRequestScriptResult.left }
    return response
  }

  const tests = postRequestScriptResult.right
  document.testResults = translateToSandboxTestResults(
    {
      ...tests,
      consoleEntries: [
        ...(preRequestScriptResult.right.consoleEntries ?? []),
        ...(tests.consoleEntries ?? []),
      ],
    },
    initialGlobalEnvs,
    initialSelectedEnvs
  )
  if (scope) scope.onUpdate(tests.envs)
  else if (!isolatedEnvs && hasEnvironmentChanges(initialEnvsForComparison, tests.envs)) {
    updateEnvsAfterTestScript(tests.envs, initialEnvironmentIndex, initialEnvName,
      initialEnvsForComparison, initialEnvID)
  }
  // Apply only script changes so unchanged cookies cannot overwrite the response jar.
  if (tests.updatedCookies && cookieJarEntries !== null) {
    await applyScriptCookieDelta(cookieJarEntries, tests.updatedCookies)
  }
  return response
}
// 手动调试的任务编号和批次号仅在当前设备使用。同步去掉密钥后的变量列表
// 会把工作台服务器上已有的密钥覆盖成空值，进而影响其他设备和定时计划。
function writeScriptEnvironment(write: () => void) {
  if (import.meta.env.VITE_WORKBENCH_WEB) runDispatchWithOutSyncing(write)
  else write()
}

export function updateEnvsAfterTestScript(
  finalEnvs: TestResult["envs"],
  initialEnvironmentIndex: SelectedEnvironmentIndex,
  initialEnvName: string,
  initialEnvsForComparison: TestResult["envs"],
  initialEnvID?: string
) {
  // Gate each writeback on whether its own scope actually changed. The outer
  // `hasEnvironmentChanges` guard is an OR across both scopes, so without
  // these per-scope checks a script that touched only the selected env would
  // still trigger an `updateUserEnvironment` round-trip for the unchanged
  // globals (and the same happens the other way for TEAM_ENV).
  const globalChanged = hasScopeChanges(
    initialEnvsForComparison.global,
    finalEnvs.global
  )
  const selectedChanged = hasScopeChanges(
    initialEnvsForComparison.selected,
    finalEnvs.selected
  )
  if (globalChanged) {
    const globalEnvVariables = updateEnvironments(
      finalEnvs.global,
      "global",
      undefined,
      nonSecretKeysOf(initialEnvsForComparison.global)
    )
    writeScriptEnvironment(() => setGlobalEnvVariables({

      variables: globalEnvVariables,
    }))
  }
  if (selectedChanged && initialEnvironmentIndex.type === "MY_ENV") {
    const selectedEnvVariables = updateEnvironments(
      cloneDeep(finalEnvs.selected),
      "selected",
      initialEnvID,
      nonSecretKeysOf(initialEnvsForComparison.selected)
    )
    const index = initialEnvID
      ? environmentsStore.value.environments.findIndex(env => env.id === initialEnvID)
      : initialEnvironmentIndex.index
    if (index < 0) return
    const env = getEnvironment({ type: "MY_ENV", index })
    writeScriptEnvironment(() => updateEnvironment(index, {
      name: env.name,
      id: initialEnvID ?? ('id' in env ? env.id : ''),
      variables: selectedEnvVariables,
    }))
  }
}
const hasScopeChanges = (
  initial: Environment["variables"],
  final: Environment["variables"]
): boolean =>
  getAddedEnvVariables(initial, final).length > 0 ||
  getRemovedEnvVariables(initial, final).length > 0 ||
  getUpdatedEnvVariables(initial, final).length > 0
export const hasEnvironmentChanges = (
  initialEnvs: TestResult["envs"],
  finalEnvs: TestResult["envs"]
): boolean =>
  hasScopeChanges(initialEnvs.global, finalEnvs.global) ||
  hasScopeChanges(initialEnvs.selected, finalEnvs.selected)
const getCookieJarEntries = () => {
  // Exclusive to the Desktop App
  if (!platform.platformFeatureFlags.cookiesEnabled) {
    return null
  }
  // `cloneDeep` so the sandbox cannot mutate the live jar through
  // a shared reference, and so `applyScriptCookieDelta`'s
  // pre-script snapshot is independent of whatever the script
  // returns. Without this a script that mutates a cookie in place
  // and returns the same array would produce a pre-vs-post delta
  // of "identical" and the mutation would silently drop.
  const cookieJarEntries = cloneDeep(
    Array.from(getCookieJarService().cookieJar.value.values()).flatMap(
      (cookies) => cookies
    )
  )
  return cookieJarEntries
}
const cookieKey = (c: { domain: string; name: string; path?: string }) =>
  `${getCookieJarService().canonStoreDomain(c.domain)}\u0000${c.name}\u0000${c.path && c.path.length > 0 ? c.path : "/"}`
const applyScriptCookieDelta = async (
  preScript: Cookie[],
  postScript: Cookie[]
): Promise<void> => {
  const preMap = new Map<string, Cookie>()
  for (const c of preScript) {
    preMap.set(cookieKey(c), c)
  }
  const postMap = new Map<string, Cookie>()
  for (const c of postScript) {
    postMap.set(cookieKey(c), c)
  }
  const mutated: Cookie[] = []
  for (const [key, post] of postMap) {
    const before = preMap.get(key)
    if (!before || !isEqual(before, post)) {
      mutated.push(post)
    }
  }
  const removed: Array<{
    domain: string
    name: string
    path?: string
  }> = []
  for (const [key, pre] of preMap) {
    if (!postMap.has(key)) {
      removed.push({ domain: pre.domain, name: pre.name, path: pre.path })
    }
  }
  if (mutated.length > 0) {
    await getCookieJarService().upsertCookies(mutated)
  }
  if (removed.length > 0) {
    await getCookieJarService().deleteCookies(removed)
  }
}
/**
 * Run the test runner request
 * @param request The request to run
 * @param persistEnv Whether to persist the environment variables after running the test script
 * @param inheritedVariables The inherited collection variables from the collection/folder
 * @param initialEnvironmentState The initial environment state before collection run execution
 * @returns The response and the test result
 */
export async function runTestRunnerRequest(
  request: HoppRESTRequest,
  persistEnv = true,
  inheritedVariables: HoppCollectionVariable[] = [],
  initialEnvironmentState: InitialEnvironmentState,
  inheritedPreRequestScripts: string[] = [],
  inheritedTestScripts: string[] = [],
  iterationVars: Environment["variables"] = [],
  temporaryVariables?: Ref<ReturnType<typeof getTemporaryVariables>>,
  onPrepared?: (snapshot: import("@apirequest/data").RequestSnapshot) => void
): Promise<
  | E.Left<{ type: "script_fail" | "request_fail"; error: unknown }>
  | E.Right<{
      response: HoppRESTResponse
      testResult: HoppTestResult
      updatedRequest: HoppRESTRequest
    }>
  | undefined
> {
  const cookieJarEntries = getCookieJarEntries()
  const {
    initialGlobalEnvs,
    initialEnvID,
    initialSelectedEnvs,
    initialEnvironmentIndex,
    initialEnvName,
    initialEnvs,
    initialEnvsForComparison,
  } = initialEnvironmentState
  const iterationVarKeys = new Set(iterationVars.map(({ key }) => key))
  // Injected into `selected` only — the sandbox env shape has no temp scope;
  // template resolution gets the iteration values via the effective request.
  const initialEnvsWithIterationData = {
    ...initialEnvs,
    selected: [...iterationVars, ...initialEnvs.selected],
    temp: temporaryVariables?.value ?? initialEnvs.temp,
  }
  const stripIterationVars = (envs: TestResult["envs"]): TestResult["envs"] =>
    stripIterationVarsFromEnvs(envs, iterationVarKeys, initialEnvs.selected)
  // Wait for browser to paint the loading state (Send -> Cancel button)
  // Adds ~32ms latency but ensures immediate visual feedback
  await waitForBrowserPaint()
  return delegatePreRequestScriptRunner(
    request,
    initialEnvsWithIterationData,
    cookieJarEntries,
    inheritedPreRequestScripts
  ).then(async (preRequestScriptResult) => {
    if (E.isLeft(preRequestScriptResult)) {
      console.error("[Pre-Request Script Error]", preRequestScriptResult.left)
      return E.left({
        type: "script_fail" as const,
        error: preRequestScriptResult.left,
      })
    }
    const finalRequestVariables = pipe(
      request.requestVariables,
      A.filter(({ active }) => active),
      A.map(({ key, value }) => ({
        key,
        initialValue: value,
        currentValue: value,
        secret: false,
      }))
    )
    // Calculate the final updated request after pre-request script changes
    const finalRequest = applyScriptRequestUpdates(
      request,
      preRequestScriptResult.right.updatedRequest
    )
    const variables = filterNonEmptyEnvironmentVariables([
      // Data-file iteration values take precedence over every other scope
      // (request, collection, environment) for that iteration, matching
      // Postman's data-variable semantics: the Data scope outranks the
      // Environment scope that a pre-request script writes to, so a
      // `pm.environment.set` on a data-column key does not shadow it.
      // Prepend the iteration values once, then drop those keys from the
      // combined scopes so each appears exactly once and stays authoritative.
      ...iterationVars,
      ...combineEnvVariables({
        environments: {
          ...preRequestScriptResult.right.updatedEnvs,
          temp: !persistEnv
            ? (temporaryVariables?.value ?? getTemporaryVariables())
            : [],
        },
        requestVariables: finalRequestVariables,
        collectionVariables: inheritedVariables,
      }).filter(({ key }) => !iterationVarKeys.has(key)),
    ])
    const effectiveRequest = await getEffectiveRESTRequest(finalRequest, {
      id: "env-id",

      name: "Env",
      variables,
    })
    onPrepared?.(snapshotRESTRequest(effectiveRequest, variables))
    const [stream] = createRESTNetworkRequestStream(effectiveRequest)
    const requestResult = stream
      .pipe(filter((res) => res.type !== "loading"))
      .toPromise()
      .then(async (res) => {
        if (res && res.type !== "success" && res.type !== "fail")
          return E.right({
            response: res,
            testResult: emptyRunnerTestResult(),
            updatedRequest: finalRequest,
          })
        if (res?.type === "success" || res?.type === "fail") {
          executedResponses$.next({
            ...res,
            historyRequestId: request.id ?? request._ref_id,
          })
          const postRequestScriptResult = await runPostRequestScript(
            preRequestScriptResult.right.updatedEnvs,
            res.req,
            {
              status: res.statusCode,
              body: getTestableBody(res),
              headers: res.headers,
              statusText: res.statusText,
              responseTime: res.meta.responseDuration,
            },
            preRequestScriptResult.right.updatedCookies ?? null,
            inheritedTestScripts
          )
          if (E.isRight(postRequestScriptResult)) {
            // Iteration values are injected into the environment for the
            // duration of the request only; strip them back out so a data run
            // never persists data-file columns as environment variables.
            const filteredPostRequestScriptResult = {
              ...postRequestScriptResult.right,
              envs: stripIterationVars(postRequestScriptResult.right.envs),
            }
            // Combine console entries from pre and post request scripts
            const combinedResult = {
              ...filteredPostRequestScriptResult,
              consoleEntries: [
                ...(preRequestScriptResult.right.consoleEntries ?? []),
                ...(postRequestScriptResult.right.consoleEntries ?? []),
              ],
            }
            const sandboxTestResult = translateToSandboxTestResults(
              combinedResult,
              initialGlobalEnvs,
              initialSelectedEnvs
            )
            // Update the environment variables after running the test script when persistEnv is true. else store the updated environment variables in the store as a temporary variable.
            if (persistEnv) {
              if (
                hasEnvironmentChanges(
                  initialEnvsForComparison, // Initial script environment when requests started
                  filteredPostRequestScriptResult.envs // Final script environment after test script execution
                )
              ) {
                updateEnvsAfterTestScript(
                  // Filtered — a data run must not persist data-file columns
                  // as environment variables.
                  filteredPostRequestScriptResult.envs,
                  initialEnvironmentIndex,
                  initialEnvName,
                  initialEnvsForComparison,
                  initialEnvID
                )
              }
            } else {
              const nextTemporaryVariables = scriptEnvsToTemporaryVariables(
                filteredPostRequestScriptResult.envs
              )
              if (temporaryVariables)
                temporaryVariables.value = nextTemporaryVariables
              else setTemporaryVariables(nextTemporaryVariables)
            }
            return E.right({
              response: res,
              testResult: sandboxTestResult,
              updatedRequest: finalRequest,
            })
          }
          // Post-request script failed
          console.error(
            "[Post-Request Script Error]",
            postRequestScriptResult.left
          )
          const sandboxTestResult = {
            description: "",
            expectResults: [],
            tests: [],
            envDiff: {
              global: {
                additions: [],
                deletions: [],
                updations: [],
              },
              selected: {
                additions: [],
                deletions: [],
                updations: [],
              },
            },
            scriptError: true,
            scriptErrorDetails: postRequestScriptResult.left,
            consoleEntries: [],
          }
          return E.right({
            response: res,
            testResult: sandboxTestResult,
            updatedRequest: finalRequest,
          })
        }
      })
    if (requestResult) {
      return requestResult
    }
    return E.left({
      type: "request_fail" as const,
      error: "Request completed without a response",
    })
  })
}
const getAddedEnvVariables = (
  current: Environment["variables"],
  updated: Environment["variables"]
) => updated.filter((x) => current.findIndex((y) => y.key === x.key) === -1)
const getRemovedEnvVariables = (
  current: Environment["variables"],
  updated: Environment["variables"]
) => current.filter((x) => updated.findIndex((y) => y.key === x.key) === -1)
const getUpdatedEnvVariables = (
  current: Environment["variables"],
  updated: Environment["variables"]
) =>
  pipe(
    updated,
    A.filterMap(
      flow(
        O.of,
        O.bindTo("env"),
        O.bind("index", ({ env }) =>
          pipe(
            current.findIndex((x) => x.key === env.key),
            O.fromPredicate((x) => x !== -1)
          )
        ),
        O.chain(
          O.fromPredicate(
            ({ env, index }) => env.currentValue !== current[index].currentValue
          )
        ),
        O.map(({ env, index }) => ({
          ...env,
          previousValue: current[index].currentValue,
        }))
      )
    )
  )
// Helper to resolve currentValue & initialValue for (secret/non-secret) env vars
const resolveEnvVars = (
  envID: string,
  vars: Environment["variables"]
): Environment["variables"] =>
  vars.map((v, index) => {
    const secretMeta = v.secret
      ? getSecretEnvironmentVariableValue(envID, index)
      : null
    return {
      ...v,
      currentValue:
        (v.secret
          ? secretMeta?.value
          : getEnvironmentVariableValue(envID, index)) ?? "",
      // For a secret, use the secret store's initialValue (falling back to the
      // definition's when the store has no entry); for a non-secret, use the
      // definition's initialValue directly. The old `: ""` branch produced a
      // non-nullish "", short-circuiting the `?? v.initialValue` fallback so
      // every non-secret resolved to an empty initialValue.
      initialValue: v.secret
        ? (secretMeta?.initialValue ?? v.initialValue)
        : v.initialValue,
    }
  })
export function translateToSandboxTestResults(
  testDesc: SandboxTestResult,
  initialGlobalEnvs: Environment["variables"],
  initialSelectedEnvs: Environment["variables"]
): HoppTestResult {
  const translateChildTests = (child: TestDescriptor): HoppTestData => {
    return {
      description: child.descriptor,
      // Deep clone expectResults to prevent reactive updates during async test execution
      // Without this, Vue would show intermediate states as the test runner mutates the arrays
      expectResults: [...child.expectResults],
      tests: child.children.map(translateChildTests),
    }
  }
  return {
    description: "",
    // Deep clone expectResults to prevent reactive updates during async test execution
    expectResults: [...testDesc.tests.expectResults],
    tests: testDesc.tests.children.map(translateChildTests),
    scriptError: false,
    envDiff: {
      global: {
        additions: getAddedEnvVariables(
          initialGlobalEnvs,
          testDesc.envs.global
        ),
        deletions: getRemovedEnvVariables(
          initialGlobalEnvs,
          testDesc.envs.global
        ),
        updations: getUpdatedEnvVariables(
          initialGlobalEnvs,
          testDesc.envs.global
        ),
      },
      selected: {
        additions: getAddedEnvVariables(
          initialSelectedEnvs,
          testDesc.envs.selected
        ),
        deletions: getRemovedEnvVariables(
          initialSelectedEnvs,
          testDesc.envs.selected
        ),
        updations: getUpdatedEnvVariables(
          initialSelectedEnvs,
          testDesc.envs.selected
        ),
      },
    },
    consoleEntries: testDesc.consoleEntries,
  }
}
