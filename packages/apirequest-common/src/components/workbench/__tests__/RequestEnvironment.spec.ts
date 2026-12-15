import { describe, expect, it } from "vitest"
import {
  designSnapshot,
  designVariables,
  getDefaultRESTRequest,
  HoppRESTRequest,
  HoppRESTResponseOriginalRequest,
  LATEST_RESPONSE_NAME,
} from "@apirequest/data"
import {
  chooseDebugEnvironment,
  debugEnvironmentID,
  requestEnvironment,
} from "~/helpers/request-environment"

const defaults = [
  {
    key: "base",
    initialValue: "https://<<host>>",
    currentValue: "debug-host",
    secret: false,
  },
  {
    key: "host",
    initialValue: "api.example.test",
    currentValue: "",
    secret: false,
  },
  {
    key: "token",
    initialValue: "sensitive",
    currentValue: "sensitive",
    secret: true,
  },
  { key: "unused", initialValue: "private", currentValue: "", secret: false },
]

describe("request environments", () => {
  it("keeps the personal debug selection separate from the saved design and other requests", () => {
    const first = { ...getDefaultRESTRequest(), designEnvironmentID: "a" }
    const second = getDefaultRESTRequest()
    chooseDebugEnvironment(first, "b")
    const saved = HoppRESTRequest.parse(first)
    expect(saved.designEnvironmentID).toBe("a")
    expect(debugEnvironmentID(saved)).toBe("b")
    expect(debugEnvironmentID(second)).toBeUndefined()
    const env = { id: "b", name: "test", variables: defaults }
    expect(requestEnvironment(debugEnvironmentID(saved)!, [env])).toBe(env)
    chooseDebugEnvironment(first, "")
    expect(
      requestEnvironment(debugEnvironmentID(first)!, [env]).variables
    ).toEqual([])
    chooseDebugEnvironment(first)
    expect(debugEnvironmentID(first)).toBeUndefined()
  })
  it("publishes only referenced public initial values and named responses for each request", () => {
    const first = {
      ...getDefaultRESTRequest(),
      endpoint: "<<base>>/orders",
      designEnvironmentID: "a",
      preRequestScript: "hidden-script",
      testScript: "hidden-test",
      headers: [
        {
          key: "Authorization",
          value: "Bearer <<token>>",
          active: true,
          description: "",
        },
      ],
      requestVariables: [{ key: "host", value: "debug-host", active: true }],
    }
    const originalRequest = HoppRESTResponseOriginalRequest.parse(first)
    const response = {
      name: "ok",
      code: 200,
      body: "ok",
      headers: [],
      status: "OK",
      originalRequest,
    }
    first.responses = {
      ok: response,
      [LATEST_RESPONSE_NAME]: { ...response, body: "private" },
    }
    const second = {
      ...first,
      designEnvironmentID: "b",
      designVariables: { host: "example.test", token: "sensitive" },
    }
    const root = {
      folders: [
        {
          data: JSON.stringify({ preRequestScript: "hidden-script" }),
          folders: [],
          requests: [first, second],
        },
      ],
      requests: [],
    }
    const result = designSnapshot(
      root,
      new Map([
        ["a", defaults],
        ["b", defaults],
      ])
    )
    expect(
      result.folders[0].requests.map(
        (r) => r.requestVariables.find((v) => v.key === "base")?.value
      )
    ).toEqual(["https://api.example.test", "https://example.test"])
    expect(JSON.stringify(result)).not.toMatch(
      /debug-host|sensitive|unused|private|designEnvironmentID|hidden-|__workbench_latest/
    )
    expect(result.folders[0].requests[0].responses.ok.body).toBe("ok")
    expect(first.requestVariables[0].value).toBe("debug-host")
    expect(() => designSnapshot(root, new Map())).toThrow("Design environment")
    expect(designVariables(first, [])[0].currentValue).toBe("")
  })
})
