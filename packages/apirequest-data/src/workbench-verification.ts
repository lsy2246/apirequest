import { isEqual, isMatch } from "lodash"
import { z } from "zod"

const text = z.string().min(1)
export const mockAssertionFields = {
  id: text,
  count: z.number().int().nonnegative(),
  ruleId: text.optional(),
  batchId: text.optional(),
  taskId: text.optional(),
  method: text.optional(),
  path: text.optional(),
  headers: z.record(z.string()).optional(),
  query: z.record(z.unknown()).optional(),
  body: z.unknown().optional(),
  since: z.string().datetime({ offset: true }).optional(),
  waitMs: z.number().int().min(0).max(10000).optional(),
}
const mockAssertion = z.object(mockAssertionFields).strict()
type Log = Record<string, any>

function matches(row: Log, p: z.infer<typeof mockAssertion>) {
  const headers = row.requestHeaders ?? {}
  if (p.ruleId && row.mockMatch?.ruleID !== p.ruleId) return false
  if (p.taskId && row.mockMatch?.taskId !== p.taskId) return false
  if (p.batchId && headers["x-batch-id"] !== p.batchId) return false
  if (p.method && row.requestMethod !== p.method.toUpperCase()) return false
  if (p.path && row.requestPath !== p.path) return false
  if (p.since && !(new Date(row.executedAt).getTime() >= Date.parse(p.since)))
    return false
  if (
    p.headers &&
    Object.entries(p.headers).some(([k, v]) => headers[k.toLowerCase()] !== v)
  )
    return false
  if (p.query && !isMatch(row.requestQuery ?? {}, p.query)) return false
  if (p.body !== undefined) {
    let body = row.requestBody
    if (typeof body === "string" && typeof p.body !== "string") {
      try {
        body = JSON.parse(body)
      } catch {
        return false
      }
    }
    if (p.body && typeof p.body === "object" && !Array.isArray(p.body))
      return (
        !!body &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        isMatch(body, p.body)
      )
    return isEqual(body, p.body)
  }
  return true
}

/** Count distinct matching requests over all pages. Observe the whole window for negative assertions. */
export async function assertMockRequests(
  input: unknown,
  read: (offset: number, limit: number) => Promise<Log[]>
) {
  const params = mockAssertion.parse(input)
  const deadline = Date.now() + (params.waitMs ?? 200)
  const seen = new Set<string>()
  const sample: string[] = []
  let count = 0
  for (;;) {
    for (let offset = 0; ; offset += 50) {
      const page = await read(offset, 50)
      for (const log of page) {
        if (seen.has(log.id)) continue
        seen.add(log.id)
        if (matches(log, params)) {
          count++
          if (sample.length < 10) sample.push(log.id)
        }
      }
      if (page.length < 50) break
    }
    const left = deadline - Date.now()
    if (left <= 0) break
    await new Promise((resolve) => setTimeout(resolve, Math.min(75, left)))
  }
  return {
    passed: count === params.count,
    expected: params.count,
    actual: count,
    sample,
  }
}

export function exportAutomationReport(report: Record<string, any>) {
  const { recovery: _, ...record } = report
  const json = JSON.stringify(
    record,
    (key, value) =>
      ["previousValue", "currentValue", "initialValue"].includes(key)
        ? "••••••"
        : value,
    2
  )
  return {
    fileName: "report-" + record.id + ".json",
    contentType: "application/json",
    json,
  }
}
