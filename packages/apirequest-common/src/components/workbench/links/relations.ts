import type { RequestCase, HoppRESTRequest } from "@apirequest/data"
import { namedExamples } from "@apirequest/data"
import type { SavedWorkbenchPlan } from "~/helpers/workbench-mcp"
import type { RuleServer } from "~/helpers/mockServer/rules"
export function planWithCase(
  plan: SavedWorkbenchPlan,
  requestID: string,
  caseID: string,
  include: boolean
) {
  const config = plan.config
  if (!config?.selectedCaseIDs)
    throw new Error("请在原计划中确认按目录运行的范围")
  const selected = new Set(config.selectedCaseIDs)
  if (include) selected.add(caseID)
  else selected.delete(caseID)
  // 桌面工作台保留既有请求范围，用例选择按 ID 保存。
  const ids = new Set(
    config.selectedRequestIDs ?? Object.keys(config.requestCases ?? {})
  )
  if (plan.requestID) ids.add(plan.requestID)
  if (include) ids.add(requestID)
  return {
    ...plan,
    config: {
      ...config,
      selectedCaseIDs: [...selected],
      selectedRequestIDs: [...ids],
    },
  }
}

export async function relationships(
  request: HoppRESTRequest,
  cases: RequestCase[],
  servers: RuleServer[]
) {
  const examples = namedExamples(request.responses)
  const ids = new Set([request.id, request._ref_id].filter(Boolean))
  const upstream = [
    ...examples.map(([, sample]) => sample.source),
    ...cases.map((entry) => entry.source),
  ]
  const rules = servers.flatMap((server) =>
    server.rules
      .filter(
        (rule) =>
          (rule.source && ids.has(rule.source.requestID)) ||
          upstream.some(
            (origin) =>
              origin?.kind === "mock" &&
              origin.serverID === server.id &&
              origin.ruleID === rule.id
          )
      )
      .map((rule) => ({ rule, server }))
  )
  return { rules }
}
