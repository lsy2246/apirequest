import { describe, expect, it, vi } from "vitest"

const fixture = vi.hoisted(() => ({
  selected: {
    id: "mock",
    name: "Mock",
    variables: [
      { key: "TEST_CONFIG", initialValue: "{}", currentValue: "{}", secret: false },
      { key: "TS_KEY", initialValue: "", currentValue: "", secret: true },
    ],
  },
  global: [
    { key: "BASE_URL", initialValue: "https://example.test", currentValue: "", secret: false },
  ],
}))

vi.mock("~/newstore/environments", () => ({
  getCurrentEnvironment: () => fixture.selected,
  getGlobalVariables: () => fixture.global,
}))
vi.mock("~/services/secret-environment.service", () => ({ SecretEnvironmentService: class {} }))
vi.mock("~/services/current-environment-value.service", () => ({ CurrentValueService: class {} }))
vi.mock("~/modules/dioc", () => ({
  getService: (kind: { name: string }) =>
    kind.name === "SecretEnvironmentService"
      ? {
          getSecretEnvironmentVariable: () => ({
            key: "TS_KEY",
            value: "private-token",
            initialValue: "private-token",
          }),
        }
      : {
          getEnvironmentVariable: (_id: string, index: number) =>
            index === 0
              ? { key: "OLD_CONFIG", currentValue: "stale" }
              : undefined,
        },
}))

import { getCombinedEnvVariables } from "../environments"

describe("environment snapshot", () => {
  it("does not apply a stale secret or current value to a different variable", () => {
    const result = getCombinedEnvVariables()
    expect(result.selected[0].currentValue).toBe("{}")
    expect(result.selected[1].currentValue).toBe("private-token")
    expect(result.global[0].currentValue).toBe("")
  })
})
