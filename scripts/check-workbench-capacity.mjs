import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"

const require = createRequire(new URL("../packages/apirequest-backend/package.json", import.meta.url))
const { capacityDefaults, dataLimits, allowsZeroCapacity } = require("@apirequest/data")
const source = path => readFileSync(new URL("../packages/" + path, import.meta.url), "utf8")
for (const controller of ["workbench-mcp/mcp", "capacity/capacity"]) {
  const code = source("apirequest-backend/src/" + controller + ".controller.ts")
  for (const [, path, decorators] of code.matchAll(/@Get\(([^)]*)\)((?:\s*@\w+\([^)]*\))*)/g)) {
    assert.match(decorators, /@CapacityRate\('(workspaceReads|batchReads)'\)/, "Missing read policy " + path)
  }
}
const settings = source("apirequest-common/src/components/workbench/ServiceCapacity.vue")
const keys = [...settings.matchAll(/\[\s*"(\w+)",\s*"[^"]+",\s*"[^"]+"\s*,?\s*\]/g)].map(match => match[1])
assert.deepEqual(keys.sort(), Object.keys({...capacityDefaults,...dataLimits}).sort(), "Every setting needs exactly one field")

const native = source("apirequest-common/src/helpers/native-workbench-mcp.ts")
const desktop = native.match(/const desktopDefaults = \{([^}]+)\}/)?.[1]
assert.ok(desktop)
for (const [, key] of desktop.matchAll(/^\s*(\w+):/gm)) {
  assert.ok(Object.hasOwn(capacityDefaults, key), "Missing shared setting " + key)
}
for (const key of [
  "workspaceReads", "batchReads", "externalMcp", "relayRequests", "relayTimeoutSeconds",
  "relayBodyMiB", "loadMaxRequests", "loadMaxDurationSeconds", "loadMaxAttempts", "automationMaxIterations",
]) {
  assert.equal(capacityDefaults[key], 0, key + " should be unlimited by default")
  assert.ok(allowsZeroCapacity(key), key)
}
for (const key of [
  "proposalHistoryLimit", "mcpResourceOffset",
  "mcpReasonChars", "mcpNameChars", "mcpCaseCount", "mcpDeleteFolders",
  "notificationChannels", "historyExcludedRequests", "searchQueryChars", "scheduleVariables",
  "scheduleValueChars", "workspaceImportEntries", "mockRuleCount", "mockConditions",
  "mockSteps", "mockResponseChars", "captureRuleCount", "mcpConfigMiB",
  "mockStepTimes", "mockSseEvents", "scheduleIntervalMinutes", "searchResultSize",
  "caseSearchResults", "pathSuggestions",
]) {
  assert.ok(!Object.hasOwn(capacityDefaults, key), "Retired setting " + key)
}
console.log(keys.length + " capacity settings checked")
