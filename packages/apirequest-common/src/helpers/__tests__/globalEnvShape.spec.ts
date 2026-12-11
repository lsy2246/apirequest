import { describe, expect, it } from "vitest"
import { GlobalEnvironment } from "@apirequest/data"
describe("GlobalEnvironment", () => {
  it("accepts the current wrapper", () => {
    expect(GlobalEnvironment.parse({ variables: [] })).toEqual({
      variables: [],
    })
  })
  it.each([[], null, undefined, { v: 1, variables: [{ key: "old", value: "", secret: false }] }, { variables: "invalid" }])(
    "rejects unsupported data shapes",
    (value) => {
      expect(() => GlobalEnvironment.parse(value)).toThrow()
    }
  )
})
