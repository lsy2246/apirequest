import { describe, expect, it } from "vitest"
import { SELECTED_ENV_INDEX_SCHEMA } from "~/services/persistence/validation-schemas"
import {
  HoppRESTRequest,
  HoppGQLRequest,
  HoppCollection,
  Environment,
  GlobalEnvironment,
  getDefaultRESTRequest,
  getDefaultGQLRequest,
  makeCollection,
} from "@apirequest/data"

describe("current data formats", () => {
  it("rejects the retired team environment selection", () => {
    expect(
      SELECTED_ENV_INDEX_SCHEMA.safeParse({ type: "NO_ENV_SELECTED" }).success
    ).toBe(true)
    expect(
      SELECTED_ENV_INDEX_SCHEMA.safeParse({
        type: "TEAM_ENV",
        teamID: "old",
        teamEnvID: "old",
        environment: { v: 2, id: "old", name: "old", variables: [] },
      }).success
    ).toBe(false)
  })
  it("writes requests without a format version and validates their structure", () => {
    const rest = getDefaultRESTRequest(),
      gql = getDefaultGQLRequest()
    expect(rest.endpoint).toBe("")
    expect(gql.url).toBe("")
    expect(gql.query).toBe("")
    expect(gql.variables).toBe("{}")
    expect(HoppRESTRequest.parse(rest)).toEqual(rest)
    expect(HoppGQLRequest.parse(gql)).toEqual(gql)
    expect(rest).not.toHaveProperty("v")
    expect(gql).not.toHaveProperty("v")
    expect(HoppRESTRequest.safeParse({ name: "old", method: "GET" }).success).toBe(false)
  })
  it("validates mixed collections and a single shape for environment variables", () => {
    const coll = makeCollection({
      name: "fixture",
      folders: [],
      requests: [getDefaultRESTRequest(), getDefaultGQLRequest()],
      auth: { authType: "inherit", authActive: true },
      headers: [],
      variables: [],
      description: null,
      preRequestScript: "",
      testScript: "",
    })
    expect(HoppCollection.parse(coll)).toEqual(coll)
    expect(coll).not.toHaveProperty("v")
    expect(Environment.safeParse({ id: "env", name: "env", variables: [] }).success).toBe(true)
    expect(GlobalEnvironment.parse({ variables: [] })).toEqual({ variables: [] })
    const oldRows = [{ key: "baseURL", value: "https://example.test", secret: false }]
    expect(Environment.safeParse({ id: "env", name: "env", variables: oldRows }).success).toBe(false)
    expect(GlobalEnvironment.safeParse({ variables: oldRows }).success).toBe(false)
  })
})
