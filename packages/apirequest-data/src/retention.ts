import { z } from "zod"

export const retentionKinds = [
  "history",
  "responses",
  "mock",
  "automation",
  "load",
  "capture",
  "ai",
] as const
export const retentionKind = z.enum(retentionKinds)
export type RetentionKind = z.infer<typeof retentionKind>
const requestIDs = z.array(z.string().min(1).max(256))
export const historyContent = z
  .object({
    record: z.boolean(),
    body: z.boolean(),
    attachments: z.boolean(),
  })
  .strict()
  .refine((v) => (v.record ? v.body && v.attachments : v.body || v.attachments))
export type HistoryContent = z.infer<typeof historyContent>
export const historyExclusions = z
  .object({
    ids: requestIDs,
    folders: requestIDs,
    blocked: requestIDs.optional(),
    except: requestIDs,
  })
  .strict()
export type HistoryExclusions = z.infer<typeof historyExclusions>
export function historyDefaults(record = true): HistoryContent {
  return { record, body: true, attachments: true }
}

export const retentionRule = z
  .object({
    content: historyContent.optional(),
    exclusions: historyExclusions.optional(),
    enabled: z.boolean(),
    days: z.number().int().min(0).max(36500),
    count: z.number().int().min(0).max(100000000),
    maxMiB: z.number().int().min(0).max(100000000),
    targetMiB: z.number().int().min(0).max(100000000),
  })
  .strict()
  .refine(
    (r) =>
      (!r.enabled || !!(r.days || r.count || r.maxMiB)) &&
      (!r.maxMiB || (r.targetMiB > 0 && r.targetMiB < r.maxMiB))
  )
export type RetentionRule = z.infer<typeof retentionRule>
export const retentionCriteria = z
  .object({
    kind: retentionKind,
    rule: retentionRule,
    // 缺省代表全部，显式的空选择禁止提交，避免误清整个工作区。
    requestIds: requestIDs.min(1).optional(),
    all: z.boolean().optional(),
    from: z.number().int().positive().optional(),
    before: z.number().int().positive().optional(),
    group: z.string().max(512).optional(),
    status: z.string().max(80).optional(),
    type: z.string().max(40).optional(),
    search: z.string().trim().max(256).optional(),
  })
  .strict()
  .refine(
    (c) =>
      (c.kind === "history" ||
        (!c.requestIds && !c.rule.content && !c.rule.exclusions)) &&
      (!c.rule.maxMiB ||
        ["capture", "history", "responses"].includes(c.kind)) &&
      (!c.from || !c.before || c.before > c.from)
  )
export type RetentionCriteria = z.infer<typeof retentionCriteria>
export type RetentionPolicy = Partial<Record<RetentionKind, RetentionRule>>
export function retentionDefault(kind: RetentionKind): RetentionRule {
  const [days, count] = {
    history: [30, 5000],
    responses: [0, 0],
    mock: [7, 10000],
    automation: [30, 200],
    load: [30, 100],
    capture: [7, 20],
    ai: [90, 1000],
  }[kind]
  return { enabled: false, days, count, maxMiB: 0, targetMiB: 0 }
}

export type RetentionItem = {
  id: string
  time: number
  bytes: number
  group?: string
  status?: string
  type?: string
  name?: string
  protected?: boolean
  version?: string
}
export function eligibleReport(r: {
  automation?: { status?: string }
  status?: string
  load?: { state?: string }
  canResume?: boolean
  recovery?: unknown
}) {
  return (
    !r.canResume &&
    !r.recovery &&
    [
      "completed",
      "passed",
      "failed",
      "stopped",
      "interrupted",
      "error",
      "runner_error",
      "timeout",
      "success",
      "done",
      "limit",
    ].includes(r.automation?.status ?? r.status ?? r.load?.state ?? "")
  )
}
export function captureItem(a: {
  id: string
  date: number
  closedAt?: number
  bytes: number
  count: number
  active: boolean
  name: string
}): RetentionItem {
  return {
    id: a.id,
    name: a.name,
    time: a.closedAt ?? a.date,
    bytes: a.bytes,
    version: JSON.stringify([a.date, a.count, a.bytes, a.name]),
    protected: a.active !== false,
  }
}
export function retentionStats(items: RetentionItem[]) {
  return { count: items.length, bytes: items.reduce((n, r) => n + r.bytes, 0) }
}
export type RetentionStats = ReturnType<typeof retentionStats>
export function planRetention(
  rows: RetentionItem[],
  criteria: RetentionCriteria,
  now = Date.now(),
  automatic = false
) {
  const { rule, kind, group, status, type, search, from, before, all } =
    retentionCriteria.parse(criteria)
  const cutoff = now - rule.days * 86400000
  const buffer = automatic ? (kind === "mock" ? 300000 : 3600000) : 0
  const rank = new Map<string, number>()
  let remain = 0,
    skipped = 0
  const picked: RetentionItem[] = [],
    kept: RetentionItem[] = []
  for (const item of rows
    .slice()
    .sort(
      (a, b) => b.time - a.time || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    )) {
    if (
      (type && type !== item.type) ||
      (group && item.group !== group) ||
      (status && status !== item.status) ||
      (from && item.time < from) ||
      (before && item.time >= before) ||
      (search &&
        ![item.name, item.group, item.id].some((v) =>
          v?.toLowerCase().includes(search.toLowerCase())
        ))
    )
      continue
    if (
      item.protected ||
      !Number.isSafeInteger(item.time) ||
      item.time <= 0 ||
      item.time > now
    ) {
      skipped++
      remain += item.bytes
      continue
    }
    const key = item.group ?? ""
    const position = (rank.get(key) ?? 0) + 1
    rank.set(key, position)
    if (item.time > now - buffer) {
      skipped++
      remain += item.bytes
      continue
    }
    if (
      all ||
      (rule.days && item.time < cutoff) ||
      (rule.count && position > rule.count)
    )
      picked.push(item)
    else {
      remain += item.bytes
      kept.push(item)
    }
  }
  if (rule.maxMiB && remain > rule.maxMiB * 1048576) {
    for (
      let i = kept.length - 1;
      i >= 0 && remain > rule.targetMiB * 1048576;
      i--
    ) {
      picked.push(kept[i])
      remain -= kept[i].bytes
    }
  }
  return {
    picked,
    skipped,
    remaining: rows.length - picked.length,
    samples: picked.slice(-3).map(({ name, time }) => ({
      name: name?.split("?")[0].slice(0, 120),
      time,
    })),
    ...retentionStats(picked),
  }
}
export function sameRetentionItem(a: RetentionItem, b: RetentionItem) {
  return (
    !b.protected &&
    a.id === b.id &&
    a.version === b.version &&
    a.time === b.time &&
    a.bytes === b.bytes &&
    a.group === b.group &&
    a.status === b.status
  )
}
export function retentionBatches(kind: RetentionKind) {
  return kind === "capture"
    ? 1
    : ["mock", "history", "responses"].includes(kind)
      ? 500
      : 50
}
export function retentionDue(
  kind: RetentionKind,
  rule: RetentionRule,
  last: number,
  now = Date.now()
) {
  const today = new Date(now)
  today.setHours(3, 0, 0, 0)
  if (today.getTime() > now) today.setDate(today.getDate() - 1)
  return (
    rule.enabled &&
    (last < today.getTime() ||
      (!!(rule.count || rule.maxMiB) &&
        now - last >= (kind === "mock" ? 60000 : 3600000)))
  )
}

export const retentionPolicy = z.record(retentionKind, retentionRule)
export const retentionRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("settings") }),
  z.object({
    action: z.literal("save"),
    kind: retentionKind,
    rule: retentionRule,
    revision: z.number().int().nonnegative(),
  }),
  z.object({ action: z.literal("stats"), kind: retentionKind }),
  z.object({
    action: z.literal("preview"),
    criteria: retentionCriteria,
    trial: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("mirrors"),
    ids: z.array(z.string().min(1).max(256)).max(500),
  }),
  z.object({
    action: z.literal("step"),
    token: z.string().uuid(),
    waiting: z.array(z.string().uuid()).max(retentionKinds.length).optional(),
  }),
  z.object({ action: z.literal("cancel"), token: z.string().uuid() }),
])
