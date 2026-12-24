import { describe, expect, it } from "vitest"

import {
  mergeScriptVariables,
  nonSecretKeysOf,
  frozenInitialValueForWire,
} from "../scriptEnvWriteback"

describe("nonSecretKeysOf", () => {
  it("includes non-secret keys and excludes secret keys", () => {
    const keys = nonSecretKeysOf([
      { key: "host", secret: false },
      { key: "token", secret: true },
      { key: "region", secret: false },
    ])
    expect([...keys].sort()).toEqual(["host", "region"])
    expect(keys.has("token")).toBe(false)
  })

  it("treats a missing secret flag as non-secret", () => {
    expect(nonSecretKeysOf([{ key: "a" }]).has("a")).toBe(true)
  })

  it("dedupes duplicate keys to a single membership entry", () => {
    const keys = nonSecretKeysOf([
      { key: "x", secret: false },
      { key: "x", secret: false },
    ])
    expect(keys.size).toBe(1)
    expect(keys.has("x")).toBe(true)
  })
})

describe("frozenInitialValueForWire", () => {
  it("keeps a pre-existing non-secret var's own initialValue (default preserved)", () => {
    const existing = new Set(["host"])
    expect(
      frozenInitialValueForWire({ key: "host", initialValue: "prod" }, existing)
    ).toBe("prod")
  })

  it("blanks a key the script created this run (absent from the set)", () => {
    expect(
      frozenInitialValueForWire(
        { key: "created", initialValue: "runtime" },
        new Set()
      )
    ).toBe("")
  })

  it("blanks a key that was secret pre-run and got demoted (absent from the non-secret set)", () => {
    // e.g. pw.env.unset("host"); pw.env.set("host", "x") on a secret `host`.
    // `nonSecretKeysOf` excluded it, so it's treated as created → empty default.
    const existingNonSecret = nonSecretKeysOf([{ key: "host", secret: true }])
    expect(
      frozenInitialValueForWire(
        { key: "host", initialValue: "leaked" },
        existingNonSecret
      )
    ).toBe("")
  })

  it("gives duplicate keys their OWN initialValue (membership, not a value lookup)", () => {
    // The bug this guards against: a Map keyed by name collapsed duplicates
    // last-wins, pushing the wrong default to a shared team env.
    const existing = new Set(["x"])
    expect(
      frozenInitialValueForWire({ key: "x", initialValue: "A" }, existing)
    ).toBe("A")
    expect(
      frozenInitialValueForWire({ key: "x", initialValue: "B" }, existing)
    ).toBe("B")
  })

  it("treats a missing initialValue as empty", () => {
    expect(frozenInitialValueForWire({ key: "host" }, new Set(["host"]))).toBe(
      ""
    )
  })
})

describe("parallel script writeback", () => {
  const row = (key: string, currentValue: string, secret = false) =>
    ({ key, currentValue, initialValue: "", secret })

  it("merges independent changes, additions and deletions from the same snapshot", () => {
    const initial = [row("a", "1"), row("b", "1"), row("old", "1")]
    const first = mergeScriptVariables(initial, [row("a", "2"), initial[1], row("c", "3")], initial)
    expect(mergeScriptVariables(initial, [initial[0], row("b", "2"), initial[2]], first))
      .toEqual([row("a", "2"), row("b", "2"), row("c", "3")])
  })

  it("does not overwrite a concurrent update, deleted key or secret change", () => {
    const initial = [row("id", "1"), row("old", "1"), row("token", "1")]
    const live = [row("id", "2"), row("token", "1", true)]
    const after = initial.map(v => ({ ...v, currentValue: "late" }))
    expect(mergeScriptVariables(initial, after, live)).toBe(live)
  })

  it("preserves duplicate rows and distinct defaults", () => {
    const initial = [row("x", "1"), row("y", "2"), { ...row("x", "3"), initialValue: "default" }]
    const after = [row("x", "4"), ...initial.slice(1)]
    expect(mergeScriptVariables(initial, after, initial)).toEqual(after)
  })
})
