import { v4 as uuid } from "uuid"
import { cloneDeep } from "lodash-es"
import type { MockRule } from "./rules"

// 路由只携带一次性标识，请求与响应内容留在当前页面内存中。
let pending: { server: string; token: string; rules: MockRule[] } | undefined
export function queueRules(server: string, rules: MockRule[]) {
  const token = uuid()
  pending = { server, token, rules: cloneDeep(rules) }
  return token
}
export function takeRules(server: string, token: string) {
  if (!pending || pending.server !== server || token !== pending.token) return
  const { rules } = pending
  pending = undefined
  return rules
}
