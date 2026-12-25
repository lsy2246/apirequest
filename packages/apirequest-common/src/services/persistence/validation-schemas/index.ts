import { RequestSnapshotSchema } from "@apirequest/data"
import {
  Environment,
  GQLHeader,
  HoppGQLAuth,
  HoppGQLRequest,
  HoppGQLRequestResponse,
  HoppRESTAuth,
  HoppRESTRequest,
  HoppRESTHeaders,
  HoppRESTRequestResponse,
  HoppCollection,
  GlobalEnvironment,
  CollectionVariable,
  CaseMapSchema,
} from "@apirequest/data"
import { z } from "zod"

const ThemeColorSchema = z.enum([
  "green",
  "teal",
  "blue",
  "indigo",
  "purple",
  "yellow",
  "orange",
  "red",
  "pink",
])

const BgColorSchema = z.enum(["system", "light", "dark", "black"])

const SettingsDefSchema = z.object({
  syncCollections: z.boolean(),
  syncHistory: z.boolean(),
  RECORD_HISTORY: z.boolean().default(true),
  syncEnvironments: z.boolean(),
  URL_EXCLUDES: z.object({
    auth: z.boolean(),
    httpUser: z.boolean(),
    httpPassword: z.boolean(),
    bearerToken: z.boolean(),
    oauth2Token: z.boolean(),
  }),
  THEME_COLOR: ThemeColorSchema,
  BG_COLOR: BgColorSchema,
  TELEMETRY_ENABLED: z.boolean(),
  EXPAND_NAVIGATION: z.boolean(),
  SIDEBAR: z.boolean(),
  SIDEBAR_ON_LEFT: z.boolean(),
  COLUMN_LAYOUT: z.boolean(),
  WORKBENCH_NAVIGATION: z
    .array(z.object({ to: z.string(), visible: z.boolean() }))
    .default([])
    .optional(),

  WRAP_LINES: z.optional(
    z.object({
      httpRequestBody: z.boolean().default(true),
      httpResponseBody: z.boolean().default(true),
      httpHeaders: z.boolean().default(true),
      httpParams: z.boolean().default(true),
      httpUrlEncoded: z.boolean().default(true),
      httpPreRequest: z.boolean().default(true),
      httpTest: z.boolean().default(true),
      httpRequestVariables: z.boolean().default(true),
      graphqlQuery: z.boolean().default(true),
      graphqlResponseBody: z.boolean().default(true),
      graphqlHeaders: z.boolean().default(false),
      graphqlVariables: z.boolean().default(false),
      graphqlSchema: z.boolean().default(true),
      importCurl: z.boolean().default(true),
      codeGen: z.boolean().default(true),
      cookie: z.boolean().default(true),
      multipartFormdata: z.boolean().default(true),
    })
  ),

  HAS_OPENED_SPOTLIGHT: z.optional(z.boolean()),
  ENABLE_AI_EXPERIMENTS: z.optional(z.boolean()),
  AI_REQUEST_NAMING_STYLE: z.enum([
    "DESCRIPTIVE_WITH_SPACES", "camelCase", "snake_case", "PascalCase", "CUSTOM",
  ]),
  CUSTOM_NAMING_STYLE: z.string().optional().default(""),

  ENABLE_EXPERIMENTAL_MOCK_SERVERS: z.optional(z.boolean()),
  ENABLE_EXPERIMENTAL_DOCUMENTATION: z.optional(z.boolean()),
  ENABLE_GQL_IN_REST_WORKSPACE: z.optional(z.boolean()),
})

const HoppRESTRequestSchema = HoppRESTRequest

const HoppGQLRequestSchema = HoppGQLRequest

const ProtocolDraftSchema = <T extends z.ZodTypeAny>(requestSchema: T) =>
  z.object({ request: requestSchema, isDirty: z.boolean(), debugRequest: requestSchema.optional() })

const HoppRESTCollectionSchema = HoppCollection

const HoppGQLCollectionSchema = HoppCollection

export const LOCAL_STATE_SCHEMA = z.union([
  z.object({}).strict(),
  z
    .object({
      REMEMBERED_TEAM_ID: z.optional(z.string()),
    })
    .strict(),
])

export const SETTINGS_SCHEMA = SettingsDefSchema.extend({
  EXTENSIONS_ENABLED: z.optional(z.boolean()),
  PROXY_ENABLED: z.optional(z.boolean()),
})

const historyFields = {
  star: z.boolean(),
  id: z.string().optional(),
  updatedOn: z.date().optional(),
  responseMeta: z.object({
    duration: z.number().nullable(),
    statusCode: z.number().nullable(),
  }),
}

export const REST_HISTORY_ENTRY_SCHEMA = z.object({
  ...historyFields,
  request: HoppRESTRequestSchema,
})

export const GQL_HISTORY_ENTRY_SCHEMA = z.object({
  ...historyFields,
  request: HoppGQLRequestSchema,
})

export const REST_COLLECTION_SCHEMA = HoppRESTCollectionSchema

export const GQL_COLLECTION_SCHEMA = HoppGQLCollectionSchema

export const ENVIRONMENTS_SCHEMA = z.array(Environment)

export const GLOBAL_ENVIRONMENT_SCHEMA = GlobalEnvironment

export const SELECTED_ENV_INDEX_SCHEMA = z.discriminatedUnion("type", [
    z
      .object({
        type: z.literal("NO_ENV_SELECTED"),
      })
      .strict(),
    z
      .object({
        type: z.literal("MY_ENV"),
        index: z.number(),
      })
      .strict(),
  ])

const WORKSPACE_WEBSOCKET_REQUEST_SCHEMA = z.object({
  endpoint: z.string(),
  protocols: z.array(z.object({ value: z.string(), active: z.boolean() })),
})

const EnvironmentVariablesSchema = z.union([
  z.object({
    key: z.string(),
    initialValue: z.string(),
    currentValue: z.string(),
    secret: z.boolean(),
  }),
  z.object({
    key: z.string(),
    value: z.string(),
  }),
])

const OperationTypeSchema = z.enum([
  "subscription",
  "query",
  "mutation",
  "teardown",
])

const HoppInheritedPropertySchema = z
  .object({
    auth: z.object({
      parentID: z.string(),
      parentName: z.string(),
      inheritedAuth: z.union([HoppRESTAuth, HoppGQLAuth]).default({
        authType: "none",
        authActive: true,
      }),
    }),
    headers: z.array(
      z.object({
        parentID: z.string(),
        parentName: z.string(),
        inheritedHeader: z.union([HoppRESTHeaders, GQLHeader]),
      })
    ),
    variables: z
      .array(
        z.object({
          parentPath: z.optional(z.string()),
          parentID: z.string(),
          parentName: z.string(),
          inheritedVariables: z.array(CollectionVariable),
        })
      )
      .default([]),
    scripts: z
      .array(
        z.object({
          parentID: z.string(),
          parentName: z.string(),
          preRequestScript: z.string(),
          testScript: z.string(),
        })
      )
      .default([]),
  })
  .strict()

const HoppTestExpectResultSchema = z
  .object({
    status: z.enum(["fail", "pass", "error"]),
    message: z.string(),
  })
  .strict()

// @ts-expect-error recursive schema
const HoppTestDataSchema = z.lazy(() =>
  z
    .object({
      description: z.string(),
      expectResults: z.array(HoppTestExpectResultSchema),
      tests: z.array(HoppTestDataSchema),
    })
    .strict()
)

export const CURRENT_ENVIRONMENT_VALUE_SCHEMA = z.union([
  z.object({}).strict(),

  z.record(
    z.string(),
    z.array(
      z
        .object({
          key: z.string(),
          currentValue: z.string(),
          varIndex: z.number(),
          isSecret: z.boolean().default(false),
        })
        .strict()
    )
  ),
])

export const CURRENT_SORT_VALUES_SCHEMA = z.union([
  z.object({}).strict(),

  z.record(
    z.string(),
    z.object({
      sortBy: z.enum(["name"]),
      sortOrder: z.enum(["asc", "desc"]),
    })
  ),
])

const HoppTestResultSchema = z
  .object({
    tests: z.array(HoppTestDataSchema),
    expectResults: z.array(HoppTestExpectResultSchema),
    description: z.string(),
    scriptError: z.boolean(),
    // 请求执行器在成功时也会写入值为 undefined 的详情键，恢复时与 HoppTestResult 保持一致。
    scriptErrorDetails: z.unknown().optional(),
    envDiff: z
      .object({
        global: z
          .object({
            additions: z.array(EnvironmentVariablesSchema),
            updations: z.array(
              z.intersection(
                EnvironmentVariablesSchema,
                z.object({ previousValue: z.optional(z.string()) })
              )
            ),
            deletions: z.array(EnvironmentVariablesSchema),
          })
          .strict(),
        selected: z
          .object({
            additions: z.array(EnvironmentVariablesSchema),
            updations: z.array(
              z.intersection(
                EnvironmentVariablesSchema,
                z.object({ previousValue: z.optional(z.string()) })
              )
            ),
            deletions: z.array(EnvironmentVariablesSchema),
          })
          .strict(),
      })
      .strict(),
    consoleEntries: z.optional(z.array(z.record(z.string(), z.unknown()))),
  })
  .strict()

const TestRunnerDatasetSchema = z
  .object({
    fileName: z.string(),
    type: z.enum(["csv", "json"]),
    rows: z.array(z.record(z.string(), z.string())),
  })
  .strict()

const TestRunnerMetaSchema = z
  .object({
    totalRequests: z.number(),
    completedRequests: z.number(),
    totalTests: z.number(),
    passedTests: z.number(),
    failedTests: z.number(),
    totalTime: z.number(),
  })
  .strict()

const HoppRESTResponseHeaderSchema = z
  .object({
    key: z.string(),
    value: z.string(),
  })
  .strict()

const HoppRESTResponseSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("loading"),
      req: HoppRESTRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("fail"),
      headers: z.array(HoppRESTResponseHeaderSchema),
      body: z.instanceof(ArrayBuffer),
      statusCode: z.number(),
      meta: z
        .object({
          responseSize: z.number(),
          responseDuration: z.number(),
        })
        .strict(),
      req: HoppRESTRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("network_fail"),
      error: z.unknown(),
      req: HoppRESTRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("script_fail"),
      error: z.instanceof(Error),
    })
    .strict(),
  z
    .object({
      type: z.literal("success"),
      headers: z.array(HoppRESTResponseHeaderSchema),
      body: z.instanceof(ArrayBuffer),
      statusCode: z.number(),
      meta: z
        .object({
          responseSize: z.number(),
          responseDuration: z.number(),
        })
        .strict(),
      req: HoppRESTRequestSchema,
    })
    .strict(),
])

const HoppTabSaveContextSchema = z.nullable(
  z.discriminatedUnion("originLocation", [
    z
      .object({
        originLocation: z.literal("user-collection"),
        folderPath: z.string(),
        requestIndex: z.optional(z.number()),
        exampleID: z.optional(z.string()),
        requestRefID: z.optional(z.string()),
      })
      .strict(),
  ])
)

const validRestOperations = [
  "params",
  "bodyParams",
  "headers",
  "preRequestScript",
  "tests",
  "requestVariables",
] as const

// The runner-only result fields that live on a request inside a test-runner
// result collection (`TestRunnerRequest`). All optional and lax — its only job
// is to re-capture the fields outside the request schema.
const TestRunnerRequestResultFieldsSchema = z.object({
  requestSnapshot: RequestSnapshotSchema.optional(),
  type: z.optional(z.literal("test-response")),
  response: z.optional(z.nullable(HoppRESTResponseSchema)),
  testResults: z.optional(z.nullable(HoppTestResultSchema)),
  isLoading: z.optional(z.boolean()),
  error: z.optional(z.string()),
  renderResults: z.optional(z.boolean()),
  passedTests: z.optional(z.number()),
  failedTests: z.optional(z.number()),
  runnerRequestID: z.optional(z.string()),
})

// Mirrors the collection's requests/folders tree, capturing only the runner
// result fields on each request so it can be merged back onto the parsed
// collection.
const TestRunnerResultOverlaySchema: z.ZodType<unknown> = z.lazy(() =>
  z.object({
    requests: z.array(TestRunnerRequestResultFieldsSchema),
    folders: z.array(TestRunnerResultOverlaySchema),
  })
)

// A test-runner result collection: the validated HoppCollection (via
// the collection schema, which strips runner fields) intersected with the overlay
// that re-captures them. z.intersection element-wise-merges the two, so an
// persisted collection is validated and the runner result
// fields survive the round-trip.
export const TestRunnerResultCollectionSchema = z.intersection(
  HoppRESTCollectionSchema,
  TestRunnerResultOverlaySchema
)

// Persisted per-tab GQL response events (unified workspace) — mirrors
// `GQLResponseEvent` in gql-tab-connection.service. Passthrough keeps the
// optional fields (`document`, `rawQuery`) without pinning their shapes;
// `GQLResponseEventSchema` above can't be reused here — it is
// `.strict()` and models neither the `type` discriminant nor error events.
const GQLTabResponseEventSchema = z.union([
  z
    .object({
      type: z.literal("response"),
      time: z.number(),
      operationName: z.optional(z.string()),
      operationType: OperationTypeSchema,
      data: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("error"),
      error: z.object({ type: z.string(), message: z.string() }).passthrough(),
    })
    .passthrough(),
])

export const WORKSPACE_TABS_STATE_SCHEMA = z
  .object({
    lastActiveTabID: z.string(),
    orderedDocs: z.array(
      z.object({
        tabID: z.string(),
        // Opposite-protocol shadow drafts from the protocol switcher —
        // modeled explicitly because safeParse strips unknown keys
        protocolDrafts: z.optional(
          z.object({
            rest: z.optional(ProtocolDraftSchema(HoppRESTRequestSchema)),
            gql: z.optional(ProtocolDraftSchema(HoppGQLRequestSchema)),
            websocket: z.optional(
              z.object({
                request: WORKSPACE_WEBSOCKET_REQUEST_SCHEMA,
                name: z.string(),
              })
            ),
            requestContext: z.optional(
              z.object({
                protocol: z.enum(["rest", "gql"]),
                saveContext: z.optional(HoppTabSaveContextSchema),
                inheritedProperties: z.optional(HoppInheritedPropertySchema),
              })
            ),
          })
        ),
        doc: z.union([
          z.object({
            type: z.literal("websocket"),
            name: z.string(),
            request: WORKSPACE_WEBSOCKET_REQUEST_SCHEMA,
            isDirty: z.literal(false),
          }),
          z.object({
            type: z.literal("test-runner"),
            config: z.object({
              delay: z.number(),
              iterations: z.number(),
              keepVariableValues: z.boolean(),
              executeScripts: z.boolean().optional(),
              requestCases: CaseMapSchema.optional(),
              selectedCaseIDs: z.array(z.string()).optional(),
              selectedRequestIDs: z.array(z.string()).optional(),
              casesOnly: z.boolean().optional(),
              webhook: z
                .object({
                  enabled: z.boolean(),
                  includeErrorDetails: z.boolean(),
                  channelIDs: z.array(z.string()).optional(),
                })
                .optional(),
              persistResponses: z.boolean(),
              stopOnError: z.boolean(),
              dataset: z.optional(TestRunnerDatasetSchema),
            }),
            status: z.enum([
              "idle",
              "running",
              "pausing",
              "paused",
              "completed",
              "stopped",
              "error",
            ]),
            collection: HoppRESTCollectionSchema,
            collectionType: z.enum(["my-collections", "team-collections"]),
            collectionID: z.optional(z.string()),
            resultCollection: z.optional(TestRunnerResultCollectionSchema),
            iterationResults: z.optional(
              z.array(
                z
                  .object({
                    iteration: z.number(),
                    resultCollection: z.optional(
                      TestRunnerResultCollectionSchema
                    ),
                    meta: TestRunnerMetaSchema,
                  })
                  .strict()
              )
            ),
            selectedIteration: z.optional(z.number()),
            selectedRequestRefIds: z.optional(z.array(z.string())),
            environmentID: z.string().nullable().optional(),
            environmentName: z.optional(z.string()),
            testRunnerMeta: TestRunnerMetaSchema,
            request: z.nullable(
              z.union([
                HoppRESTRequest,
                HoppGQLRequest,
              ])
            ),
            response: z.nullable(HoppRESTResponseSchema),
            testResults: z.optional(z.nullable(HoppTestResultSchema)),
            isDirty: z.boolean(),
            inheritedProperties: z.optional(HoppInheritedPropertySchema),
          }),
          z.object({
            request: HoppRESTRequest,
            debugRequest: HoppRESTRequest.optional(),
            sentRequest: HoppRESTRequest.optional(),
            type: z.literal("request"),
            savedRevision: z.string().optional(),
            isDirty: z.boolean(),
            saveContext: z.optional(HoppTabSaveContextSchema),
            response: z.optional(z.nullable(HoppRESTResponseSchema)),
            testResults: z.optional(z.nullable(HoppTestResultSchema)),
            requestModePreference: z
              .optional(z.enum(["debug", "design", "cases", "load", "settings"]).catch("debug")),
            responseTabPreference: z.optional(z.string()),
            optionTabPreference: z.optional(z.enum(validRestOperations)),
            inheritedProperties: z.optional(HoppInheritedPropertySchema),
            cancelFunction: z.optional(z.function()),
          }),
          z.object({
            type: z.literal("example-response"),
            response: HoppRESTRequestResponse,
            saveContext: z.optional(HoppTabSaveContextSchema),
            isDirty: z.boolean(),
            inheritedProperties: z.optional(HoppInheritedPropertySchema),
          }),
          z.object({
            type: z.literal("gql-request"),
            savedRevision: z.string().optional(),
            request: HoppGQLRequest,
            debugRequest: HoppGQLRequest.optional(),
            sentRequest: HoppGQLRequest.optional(),
            requestModePreference: z.enum(["design", "debug"]).optional(),
            isDirty: z.boolean(),
            cursorPosition: z.optional(z.number()),
            saveContext: z.optional(HoppTabSaveContextSchema),
            response: z
              .optional(z.nullable(z.array(GQLTabResponseEventSchema)))
              ,
            responseTabPreference: z.optional(z.string()),
            optionTabPreference: z.optional(
              z.enum([
                "query",
                "headers",
                "variables",
                "authorization",
                "preRequestScript",
                "tests",
              ])
            ),
            testResults: z.optional(z.nullable(HoppTestResultSchema)),
            inheritedProperties: z.optional(HoppInheritedPropertySchema),
          }),
          z.object({
            type: z.literal("gql-example-response"),
            response: z.nullable(HoppGQLRequestResponse),
            saveContext: z.optional(HoppTabSaveContextSchema),
            isDirty: z.boolean(),
            inheritedProperties: z.optional(HoppInheritedPropertySchema),
          }),
        ]),
      })
    ),
  })
  .strict()
