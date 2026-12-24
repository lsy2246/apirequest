import { HoppCollection } from "@apirequest/data"
import { beforeEach, describe, expect, it } from "vitest"

import { getService } from "~/modules/dioc"
import { CurrentValueService } from "~/services/current-environment-value.service"
import { SecretEnvironmentService } from "~/services/secret-environment.service"
import { translateToPersonalCollectionFormat } from "~/lib/sync/collections/import"
import {
  flushLocalStoresForCollectionTree,
  populateLocalStoresFromVariables,
  promoteInitialValueForImport,
  stripClientLocalValuesForWire,
} from "../clientLocalVariables"

const ENTITY_ID = "entity-1"

describe("stripClientLocalValuesForWire", () => {
  it("导出只保留初始值，移除设备当前值", () => {
    const result = stripClientLocalValuesForWire([
      {
        key: "token",
        initialValue: "example",
        currentValue: "should-be-stripped",
        secret: true,
      },
    ])

    expect(result).toEqual([
      {
        key: "token",
        initialValue: "example",
        currentValue: "",
        secret: false,
      },
    ])
  })

  it("clears currentValue for non-secret variables (per-user, client-local) but keeps initialValue", () => {
    const result = stripClientLocalValuesForWire([
      {
        key: "host",
        initialValue: "https://api.example.com",
        currentValue: "https://my-laptop.local",
        secret: false,
      },
    ])

    expect(result).toEqual([
      {
        key: "host",
        initialValue: "https://api.example.com",
        currentValue: "",
        secret: false,
      },
    ])
  })

  it("preserves extra fields on each variable (forward-compatible with future schemas)", () => {
    const input = [
      {
        key: "x",
        initialValue: "v",
        currentValue: "c",
        secret: false,
        // hypothetical future field
        description: "the X variable",
      },
    ]

    const [out] = stripClientLocalValuesForWire(input)
    expect(out.description).toBe("the X variable")
    expect(out.currentValue).toBe("")
  })

  it("returns an empty array for empty input", () => {
    expect(stripClientLocalValuesForWire([])).toEqual([])
  })
})

describe("populateLocalStoresFromVariables", () => {
  let secretService: SecretEnvironmentService
  let currentValueService: CurrentValueService

  beforeEach(() => {
    secretService = getService(SecretEnvironmentService)
    currentValueService = getService(CurrentValueService)
    secretService.secretEnvironments.delete(ENTITY_ID)
    currentValueService.environments.delete(ENTITY_ID)
  })

  it("writes non-secret currentValue entries to CurrentValueService", () => {
    populateLocalStoresFromVariables(ENTITY_ID, [
      {
        key: "host",
        initialValue: "https://api.example.com",
        currentValue: "https://staging.example.com",
        secret: false,
      },
    ])

    expect(currentValueService.getEnvironment(ENTITY_ID)).toEqual([
      {
        key: "host",
        currentValue: "https://staging.example.com",
        varIndex: 0,
        isSecret: false,
      },
    ])
  })

  it("preserves an explicit empty currentValue for non-secrets", () => {
    populateLocalStoresFromVariables(ENTITY_ID, [
      {
        key: "host",
        initialValue: "https://api.example.com",
        currentValue: "",
        secret: false,
      },
    ])

    expect(currentValueService.getEnvironment(ENTITY_ID)).toEqual([
      {
        key: "host",
        currentValue: "",
        varIndex: 0,
        isSecret: false,
      },
    ])
  })

  it("preserves the variable index for mixed secret + non-secret entries", () => {
    populateLocalStoresFromVariables(ENTITY_ID, [
      {
        key: "host",
        initialValue: "init-host",
        currentValue: "cur-host",
        secret: false,
      },
      {
        key: "token",
        initialValue: "init-token",
        currentValue: "cur-token",
        secret: true,
      },
      {
        key: "version",
        initialValue: "v1",
        currentValue: "v2",
        secret: false,
      },
    ])

    expect(secretService.getSecretEnvironment(ENTITY_ID)).toBeUndefined()
    expect(currentValueService.getEnvironment(ENTITY_ID)).toEqual([
      {
        key: "host",
        currentValue: "cur-host",
        varIndex: 0,
        isSecret: false,
      },
      {
        key: "token",
        currentValue: "cur-token",
        varIndex: 1,
        isSecret: false,
      },
      {
        key: "version",
        currentValue: "v2",
        varIndex: 2,
        isSecret: false,
      },
    ])
  })

  it("is a no-op when entityId is empty", () => {
    populateLocalStoresFromVariables("", [
      {
        key: "token",
        initialValue: "init",
        currentValue: "cur",
        secret: true,
      },
    ])

    expect(currentValueService.getEnvironment("")).toBeUndefined()
  })

  it("clears stored current values when variables is empty", () => {
    // First populate with secrets + non-secrets
    populateLocalStoresFromVariables(ENTITY_ID, [
      { key: "s", initialValue: "v", currentValue: "v", secret: true },
      { key: "n", initialValue: "v", currentValue: "v", secret: false },
    ])

    populateLocalStoresFromVariables(ENTITY_ID, [])

    expect(secretService.getSecretEnvironment(ENTITY_ID)).toBeUndefined()
    expect(currentValueService.getEnvironment(ENTITY_ID)).toEqual([])
  })

  it("导入时才将初始值填入空的当前值", () => {
    const variable = { key: "api", initialValue: "a", currentValue: "", secret: false }
    expect(promoteInitialValueForImport([variable])).toEqual([{ ...variable, currentValue: "a" }])
    expect(variable.currentValue).toBe("")
  })
})

describe("collection variables", () => {
  const buildCollection = (
    refId: string,
    variables: HoppCollection["variables"],
    folders: HoppCollection[] = []
  ): HoppCollection => ({
    name: `coll-${refId}`,
    _ref_id: refId,
    folders,
    requests: [],
    auth: { authType: "inherit", authActive: true },
    headers: [],
    variables,
    description: null,
    preRequestScript: "",
    testScript: "",
  })

  it("批量同步保留嵌套目录标识并清除设备当前值", () => {
    const variables = [{ key: "api", initialValue: "initial", currentValue: "local", secret: false }]
    const root = buildCollection("root", variables, [buildCollection("child", variables)])
    const wire = translateToPersonalCollectionFormat(root)
    expect(wire.data._ref_id).toBe("root")
    expect(wire.folders[0]).toMatchObject({
      data: { _ref_id: "child", variables: [{ ...variables[0], currentValue: "" }] },
    })
    expect(JSON.stringify(wire)).not.toContain("local")
    expect(variables[0].currentValue).toBe("local")
  })

  it("删除集合同时清理子目录当前值", () => {
    const values = getService(CurrentValueService)
    const variables = [{ key: "api", initialValue: "", currentValue: "local", secret: false }]
    populateLocalStoresFromVariables("child", variables)
    flushLocalStoresForCollectionTree(buildCollection("root", [], [buildCollection("child", variables)]))
    expect(values.getEnvironment("child")).toBeUndefined()
  })
})
