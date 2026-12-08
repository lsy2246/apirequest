import { describe, expect, it } from "vitest"
import type { WorkbenchReportStep } from "~/composables/workbenchReports"
import {
  filterReportTree,
  reportTree,
  reportFolders,
  visibleFolderRows,
} from "../report-tree"

function step(
  name: string,
  fields: Partial<WorkbenchReportStep> = {}
): WorkbenchReportStep {
  return {
    name: "Folder/" + name,
    requestName: name,
    iteration: 1,
    passed: true,
    errors: [],
    ...fields,
  }
}

describe("report request and case tree", () => {
  it("preserves execution order, original names and separates identical labels by request ID", () => {
    const identity = {
      id: "r1",
      name: "Responses · 简单文本",
      caseID: "c1",
      caseName: "Mock · 正常",
    }
    const groups = reportTree([
      step("joined", { sourceRequest: identity }),
      step("joined", { sourceRequest: { ...identity, id: "r2" } }),
      step("joined", {
        sourceRequest: identity,
        iteration: 2,
        passed: false,
        errors: ["ERR_INVALID_URL"],
      }),
    ])
    expect(groups.map((g) => g.name)).toEqual([identity.name, identity.name])
    expect(groups[0].cases.map((c) => c.name)).toEqual([identity.caseName])
    expect(groups[0].cases[0].attempts.map((a) => a.index)).toEqual([0, 2])
    expect(
      filterReportTree(
        groups,
        "invalid_url",
        "failed"
      )[0].cases[0].attempts.map((a) => a.index)
    ).toEqual([2])
    expect(filterReportTree(groups, "invalid_url", "passed")).toEqual([])
  })
  it("reads joined history names without mixing folders, iterations or ambiguous labels", () => {
    const groups = reportTree([
      step("Model · Mock", { name: "1 / Root / API / Model · Mock" }),
      step("Model · Mock", {
        name: "2 / Root / API / Model · Mock",
        iteration: 2,
      }),
      step("Model · Mock", { name: "Root/Other/Model · Mock" }),
      step("Response · 简单文本 · Mock"),
      step("A · B · C"),
    ])
    expect(groups.map((g) => g.name)).toEqual([
      "Model",
      "Model",
      "Response · 简单文本",
      "A · B · C",
    ])
    expect(groups[0].cases[0].attempts).toHaveLength(2)
    expect(groups[2].cases[0].name).toBe("Mock")
    expect(groups[3].cases).toHaveLength(0)
    expect(groups[3].direct?.attempts[0].step.requestName).toBe("A · B · C")
  })
  it("keeps standalone executions and case runs under their own request and group", () => {
    const steps = [
      step("Lookup", { name: "Plan/Service/API/Lookup" }),
      step("Lookup · Valid", {
        name: "Plan/Service/API/Lookup · Valid",
        passed: false,
      }),
      step("Lookup", { name: "Plan/Other/API/Lookup" }),
      step("Lookup", { folderPath: ["Root/Slash", "API"] }),
    ]
    const requests = reportTree(steps, "Plan")
    expect(requests[0].direct?.attempts.map((a) => a.index)).toEqual([0])
    expect(requests[0].cases[0].attempts.map((a) => a.index)).toEqual([1])
    const roots = reportFolders(requests)
    expect(
      visibleFolderRows(roots, () => false).map(
        (r) => r.kind === "folder" && r.name
      )
    ).toEqual(["Service", "Other", "Root/Slash"])
    const filtered = filterReportTree(requests, "Service", "failed")
    expect(filtered).toHaveLength(1)
    expect(filtered[0].direct).toBeUndefined()
    expect(
      visibleFolderRows(reportFolders(filtered), () => true).map((r) => [
        r.kind,
        r.depth,
      ])
    ).toEqual([
      ["folder", 0],
      ["folder", 1],
      ["request", 2],
    ])
  })
})
