import { describe, expect, test } from "vitest"
import {
  Environment,
  HoppRESTAuth,
} from "@apirequest/data"
import {
  getEffectiveVariablesForRequest,
  filterNonEmptyEnvironmentVariables,
} from "../environments"
import { getComputedGQLAuthHeaders } from "../EffectiveURL"
import { AggregateEnvironment } from "~/newstore/environments"
import { HoppInheritedProperty } from "../../types/HoppInheritedProperties"

// A GraphQL request that inherits auth from a parent collection resolves `<<var>>` from
// three sources, highest precedence first:
//   request variable > collection variable > environment variable
// `getEffectiveVariablesForRequest` builds that ordered list; the preview and the
// request runner then pass it through `filterNonEmptyEnvironmentVariables`, so an
// empty high-precedence value falls through to a non-empty lower one.
// Tests use Basic auth with username "<<token>>", so the encoded header shows
// which source won.

const collectionAuth: HoppRESTAuth = {
  authType: "basic",
  authActive: true,
  username: "<<token>>",
  password: "pw",
}

const envVar = (key: string, value: string): AggregateEnvironment => ({
  key,
  currentValue: value,
  initialValue: value,
  secret: false,
  sourceEnv: "Test Env",
})

const collectionVar = (
  key: string,
  value: string
): HoppInheritedProperty["variables"] => [
  {
    parentID: "parent-coll",
    parentName: "Parent Coll",
    inheritedVariables: [
      { key, currentValue: value, initialValue: value, secret: false },
    ],
  },
]

// Pass auth via a request-like object so the context stays a real `{ auth, headers }`
// value — keeps working if an auth type starts reading the surrounding request.
const authHeaderFor = async (vars: Environment["variables"]) => {
  const headers = await getComputedGQLAuthHeaders(
    vars,
    { auth: { authType: "inherit", authActive: true }, headers: [] },
    collectionAuth
  )
  return headers.find((h) => h.key === "Authorization")?.value
}

describe("getEffectiveVariablesForRequest", () => {
  test("orders sources request → collection → environment and drops inactive request vars", () => {
    const vars = getEffectiveVariablesForRequest(
      [
        { key: "a", value: "reqA", active: true },
        { key: "b", value: "reqB", active: false },
      ],
      collectionVar("c", "collC"),
      [envVar("d", "envD")]
    )

    expect(vars.map((v) => v.key)).toEqual(["a", "c", "d"])
    expect(vars[0]).toMatchObject({
      key: "a",
      currentValue: "reqA",
      initialValue: "reqA",
      sourceEnv: "RequestVariable",
      secret: false,
    })
  })

  test("treats undefined request and collection inputs as just the environment list", () => {
    const vars = getEffectiveVariablesForRequest(undefined, undefined, [
      envVar("d", "envD"),
    ])

    expect(vars).toEqual([
      expect.objectContaining({ key: "d", currentValue: "envD" }),
    ])
  })
})

describe("inherited collection auth — variable precedence in the preview", () => {
  test("request variable wins over collection and environment", async () => {
    const vars = getEffectiveVariablesForRequest(
      [{ key: "token", value: "request-token", active: true }],
      collectionVar("token", "coll-token"),
      [envVar("token", "env-token")]
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa("request-token:pw")}`)
  })

  test("collection variable wins over environment", async () => {
    const vars = getEffectiveVariablesForRequest(
      [],
      collectionVar("token", "coll-token"),
      [envVar("token", "env-token")]
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa("coll-token:pw")}`)
  })

  test("falls back to the environment variable when nothing else defines the key", async () => {
    const vars = getEffectiveVariablesForRequest(
      [],
      [],
      [envVar("token", "env-token")]
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa("env-token:pw")}`)
  })

  test("raw list: an empty request variable still shadows the env var (first match wins)", async () => {
    const vars = getEffectiveVariablesForRequest(
      [{ key: "token", value: "", active: true }],
      [],
      [envVar("token", "env-token")]
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa(":pw")}`)
  })

  test("filtered list: the empty request variable falls through to the env var (matches runtime)", async () => {
    const vars = filterNonEmptyEnvironmentVariables(
      getEffectiveVariablesForRequest(
        [{ key: "token", value: "", active: true }],
        [],
        [envVar("token", "env-token")]
      )
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa("env-token:pw")}`)
  })

  // Auth/OAuth resolution goes through this same pipeline (see
  // `replaceTemplateStringsInObjectValues` in helpers/auth). An INACTIVE request
  // variable must be dropped, not shadow a real environment variable.
  test("an inactive request variable does not shadow the environment variable", async () => {
    const vars = filterNonEmptyEnvironmentVariables(
      getEffectiveVariablesForRequest(
        [{ key: "token", value: "should-be-ignored", active: false }],
        [],
        [envVar("token", "env-token")]
      )
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa("env-token:pw")}`)
  })

  test("currentValue falls back to initialValue if currentValue is empty", async () => {
    const vars = filterNonEmptyEnvironmentVariables(
      getEffectiveVariablesForRequest(
        [],
        [],
        [
          {
            key: "token",
            currentValue: "",
            initialValue: "fallback-token",
            secret: false,
            sourceEnv: "Test Env",
          },
        ]
      )
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa("fallback-token:pw")}`)
  })

  // Precedence must use the *effective* value (current || initial), not the raw
  // current value. A fully-empty request variable should fall through to a lower
  // env variable that only has an initialValue. The environment inspector relies
  // on this too, so it doesn't flag such a variable as "empty".
  test("empty higher-precedence var falls through to a lower one that only has an initialValue", async () => {
    const vars = filterNonEmptyEnvironmentVariables(
      getEffectiveVariablesForRequest(
        [{ key: "token", value: "", active: true }],
        [],
        [
          {
            key: "token",
            currentValue: "",
            initialValue: "env-init",
            secret: false,
            sourceEnv: "Test Env",
          },
        ]
      )
    )

    expect(await authHeaderFor(vars)).toBe(`Basic ${btoa("env-init:pw")}`)
  })
})
