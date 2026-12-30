// 全局规则逐表计算。禁用自动执行不影响显式的手动预览。
export function tablePolicy(input) {
  if (input == null)
    return { enabled: false, days: 30, count: 0, miB: 0, overrides: {} }
  const rule = (r) => {
    if (
      !r ||
      typeof r.enabled !== "boolean" ||
      ![r.days, r.count, r.miB].every(Number.isSafeInteger) ||
      r.days < 0 ||
      r.count < 0 ||
      r.miB < 0 ||
      !Number.isSafeInteger(r.days * 86400000) ||
      !Number.isSafeInteger(r.miB * 1048576) ||
      !(r.days || r.count || r.miB)
    )
      throw Error("保留天数、条数和容量应为非负整数，至少设置一项")
    return { enabled: r.enabled, days: r.days, count: r.count, miB: r.miB }
  }
  if (
    !input.overrides ||
    Array.isArray(input.overrides) ||
    typeof input.overrides !== "object"
  )
    throw Error("无效的单表规则")
  return {
    ...rule(input),
    overrides: Object.fromEntries(
      Object.entries(input.overrides).map(([k, v]) => [
        k,
        v === null ? null : rule(v),
      ])
    ),
  }
}
export function tableCutoff(policy, id, at, auto) {
  const rule = Object.hasOwn(policy.overrides, id)
    ? policy.overrides[id]
    : policy
  if (!rule || (auto && !rule.enabled)) return null
  return {
    date: rule.days
      ? new Date(Math.max(0, at - rule.days * 86400000)).toISOString()
      : "",
    count: rule.count,
    bytes: rule.miB * 1048576,
  }
}
