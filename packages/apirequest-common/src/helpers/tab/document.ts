import type { HoppWSRequest } from "~/helpers/types/websocket"
import {
  HoppCollection,
  HoppGQLRequest,
  HoppGQLRequestResponse,
  HoppRESTRequest,
  HoppRESTRequestResponse,
} from "@apirequest/data"
import { RESTOptionTabs } from "~/components/http/RequestOptions.vue"
import { GQLOptionTabs } from "~/helpers/types/gql-options"
import { type GQLResponseEvent } from "~/services/gql-tab-connection.service"
import { HoppInheritedProperty } from "../types/HoppInheritedProperties"
import { HoppRESTResponse } from "../types/HoppRESTResponse"
import { HoppTestResult } from "../types/HoppTestResult"
import { TestRunnerRequest } from "~/services/test-runner/test-runner.service"
import { TestRunnerDataset } from "../runner/dataset"

export type HoppTabSaveContext = {
  /**
   * The origin source of the request
   */
  originLocation: "user-collection"
  /**
   * Path to the request folder
   */
  folderPath: string
  /**
   * Index to the request
   */
  requestIndex?: number
  /**
   * ID of the example response
   */
  exampleID?: string
  /**
   * Reference ID of the request, if available
   */
  requestRefID?: string
} | null

/**
 * Defines a live 'document' (something that is open and being edited) in the app
 */

export type HoppCollectionSaveContext = {
  /**
   * The origin source of the request
   */
  originLocation: "user-collection"
  /**
   * Path to the request folder
   */
  folderPath: string
} | null

export type TestRunnerConfig = {
  iterations: number
  delay: number
  stopOnError: boolean
  persistResponses: boolean
  keepVariableValues: boolean
  executeScripts?: boolean
  requestCases?: import("@apirequest/data").CaseMap
  selectedCaseIDs?: string[]
  selectedRequestIDs?: string[]
  casesOnly?: boolean
  webhook?: import("@apirequest/data").AutomationConfig["webhook"]
  dataset?: TestRunnerDataset
}

export type TestRunnerMeta = {
  totalRequests: number
  completedRequests: number
  totalTests: number
  passedTests: number
  failedTests: number
  totalTime: number
}

export type TestRunnerIterationResult = {
  iteration: number
  resultCollection?: HoppCollection
  meta: TestRunnerMeta
}

export type HoppTestRunnerDocument = {
  /**
   * The document type
   */
  type: "test-runner"
  saveContext?: never

  /**
   * The test runner configuration
   */
  config: TestRunnerConfig

  /**
   * initiate test runner on tab open
   */
  status:
    | "idle"
    | "running"
    | "pausing"
    | "paused"
    | "completed"
    | "stopped"
    | "error"
  runError?: unknown
  recovery?: import("~/services/test-runner/test-runner.service").ManualRunRecovery

  /**
   * The collection as it is in the document
   */
  collection: HoppCollection

  /**
   * The type of the collection
   */
  collectionType: "my-collections" | "team-collections"

  /**
   * collection ID to be used for team collections
   * (if it's my-collections, the _ref_id will be used as collectionID)
   */
  collectionID: string

  /**
   * Selected request id
   * (if any)
   */
  selectedRequestPath?: string

  /**
   * The request as it is in the document
   */
  resultCollection?: HoppCollection

  /**
   * Results grouped by iteration.
   */
  iterationResults?: TestRunnerIterationResult[]

  /**
   * Selected result iteration in the UI.
   */
  selectedIteration?: number

  /**
   * Requests selected to run. `undefined` runs the full collection; a non-empty
   * array runs only those requests. An empty array means "no selection" and is
   * rejected by the runner (the UI never produces it — it uses `undefined` for
   * "run all").
   */
  selectedRequestRefIds?: string[]

  /**
   * Environment selected when the run started. A null ID means none was selected.
   * Captured at run start so later environment switches do not change the result.
   */
  environmentID?: string | null
  environmentName?: string

  /**
   * The test runner meta information
   */
  testRunnerMeta: TestRunnerMeta

  /**
   * Selected test runner request
   */
  request: TestRunnerRequest | null

  /**
   * The response of the selected request in collections after running the test
   * (if any)
   */
  response?: HoppRESTResponse | null

  /**
   * The test results of the selected request in collections after running the test
   * (if any)
   */
  testResults?: HoppTestResult | null

  /**
   * Whether the request has any unsaved changes
   * (atleast as far as we can say)
   */
  isDirty: boolean

  /**
   * The inherited properties from the parent collection also the collection itself
   * (if any) - Used for team collections
   */
  inheritedProperties?: HoppInheritedProperty
}

export type ExampleIntent =
  string | { action: "add" } | { action: "copy" | "remove"; key: string }

export type HoppRequestDocument = {
  // 仅供标签恢复时判断服务端是否变更，不写入接口定义。
  savedRevision?: string
  /** 打开编辑器后立即消费，只传递给当前标签。 */
  caseIntent?: string | import("@apirequest/data").RequestCase
  exampleIntent?: ExampleIntent
  replayNotice?: string
  /** 标签页私有调试草稿与发送时的原始输入，均不属于接口定义。 */
  debugRequest?: HoppRESTRequest
  sentRequest?: HoppRESTRequest
  /** Transient feedback; cancellation is not a transport failure. */
  requestCancelled?: boolean
  /**
   * The document type
   */
  type: "request"

  /**
   * The request as it is in the document
   */
  request: HoppRESTRequest

  /**
   * Whether the request has any unsaved changes
   * (atleast as far as we can say)
   */
  isDirty: boolean

  /**
   * Info about where this request should be saved.
   * This contains where the request is originated from basically.
   */
  saveContext?: HoppTabSaveContext

  /**
   * The response as it is in the document
   * (if any)
   */
  response?: HoppRESTResponse | null

  /**
   * The test results as it is in the document
   * (if any)
   */
  testResults?: HoppTestResult | null

  /**
   * Response tab preference for the current tab's document
   */
  responseTabPreference?: string

  /**
   * Options tab preference for the current tab's document
   */
  optionTabPreference?: RESTOptionTabs
  requestModePreference?: "debug" | "design" | "cases" | "load" | "settings"

  /**
   * The inherited properties from the parent collection
   * (if any)
   */
  inheritedProperties?: HoppInheritedProperty

  /** Start time of the in-flight run, on the performance clock. */
  requestStartedAt?: number

  /** Cancels the in-flight run. */
  cancelFunction?: () => void
}

export type HoppSavedExampleDocument = {
  /**
   * The type of the document
   */
  type: "example-response"

  /**
   * The response as it is in the document
   */
  response: HoppRESTRequestResponse

  /**
   * Info about where this response should be saved.
   * This contains where the response is originated from basically.
   */
  saveContext?: HoppTabSaveContext

  /**
   * Whether the response has any unsaved changes
   * (atleast as far as we can say)
   */
  isDirty: boolean

  /**
   * The inherited properties from the parent collection
   * (if any)
   */
  inheritedProperties?: HoppInheritedProperty
}

export type HoppSavedGQLExampleDocument = {
  /**
   * The type of the document
   */
  type: "gql-example-response"

  /**
   * The response as it is in the document.
   * Carries the GQL example shape (with a GQL `originalRequest` snapshot) so
   * the renderer can reuse the GQL request/response surfaces.
   */
  response: HoppGQLRequestResponse

  /**
   * Info about where this response should be saved.
   * This contains where the response is originated from basically.
   */
  saveContext?: HoppTabSaveContext

  /**
   * Whether the response has any unsaved changes
   * (atleast as far as we can say)
   */
  isDirty: boolean

  /**
   * The inherited properties from the parent collection
   * (if any)
   */
  inheritedProperties?: HoppInheritedProperty
}

export type HoppGQLRequestDocument = {
  // 仅供标签恢复时判断服务端是否变更，不写入接口定义。
  savedRevision?: string
  exampleIntent?: ExampleIntent
  debugRequest?: HoppGQLRequest
  sentRequest?: HoppGQLRequest
  requestModePreference?: "design" | "debug"
  /**
   * The document type
   */
  type: "gql-request"

  /**
   * The GQL request as it is in the document
   */
  request: HoppGQLRequest

  /**
   * Whether the request has any unsaved changes
   * (atleast as far as we can say)
   */
  isDirty: boolean

  /**
   * The cursor position in the query editor
   */
  cursorPosition?: number

  /**
   * Info about where this request should be saved.
   * This contains where the request is originated from basically.
   */
  saveContext?: HoppTabSaveContext

  /**
   * The response as it is in the document
   * (if any)
   */
  response?: GQLResponseEvent[] | null

  /**
   * The test script results of the last query/mutation run (if any).
   * `null` while a run is in flight — the Results tab renders its loading
   * state off that sentinel (GQL has no `loading` response type like REST).
   */
  testResults?: HoppTestResult | null

  /**
   * Response tab preference for the current tab's document
   */
  responseTabPreference?: string

  /**
   * Options tab preference for the current tab's document
   */
  optionTabPreference?: GQLOptionTabs

  /**
   * The inherited properties from the parent collection
   * (if any)
   */
  inheritedProperties?: HoppInheritedProperty
}

/**
 * Defines a live 'document' (something that is open and being edited) in the app
 */
export type HoppWebSocketDocument = {
  type: "websocket"
  name: string
  request: HoppWSRequest
  isDirty: false
  saveContext?: never
}

/** Directory entry whose saved contents have not been read yet. */
export type HoppDeferredDocument = {
  type: "deferred"
  originalType: Exclude<HoppTabDocument["type"], "deferred">
  name: string
  method?: string
  isDirty: boolean
  saveContext?: HoppTabSaveContext
  requestRefID?: string
  inheritedProperties?: HoppInheritedProperty
}

export type HoppTabDocument =
  | HoppDeferredDocument
  | HoppSavedExampleDocument
  | HoppSavedGQLExampleDocument
  | HoppRequestDocument
  | HoppTestRunnerDocument
  | HoppGQLRequestDocument
  | HoppWebSocketDocument
