import { describe, it, expect } from "vitest"
import {
  captureItem,
  eligibleReport,
  planRetention,
  retentionDefault,
  retentionDue,
  retentionKinds,
  retentionCriteria,
  sameRetentionItem,
  type RetentionItem,
} from "@apirequest/data"

describe("record cleanup", () => {
  const day = 86400000,
    now = new Date(2026, 11, 18, 4).getTime(),
    MiB = 1048576
  const item = (id: string, age: number, group?: string): RetentionItem => ({
    id,
    time: now - age * day,
    bytes: 3 * MiB,
    group,
  })
  it("defaults to off, catches up once and enforces a per-service grace period", () => {
    for (const kind of retentionKinds)
      expect(retentionDue(kind, retentionDefault(kind), 0, now)).toBe(false)
    const rule = { ...retentionDefault("mock"), enabled: true, count: 1 }
    expect(retentionDue("mock", rule, now - day, now)).toBe(true)
    expect(retentionDue("mock", rule, now - 59000, now)).toBe(false)
    const rows = [
      item("a", 0, "one"),
      item("b", 0.001, "one"),
      item("c", 4, "two"),
    ]
    expect(planRetention(rows, { kind: "mock", rule }, now, true).count).toBe(0)
    expect(
      planRetention(rows, { kind: "mock", rule }, now).picked.map((r) => r.id)
    ).toEqual(["b"])
  })
  it("combines age and count once per plan, treating completed and failed runs alike", () => {
    const rule = { ...retentionDefault("automation"), enabled: true, count: 1 }
    const rows = [
      { ...item("a", 1, "one"), status: "failed" },
      { ...item("b", 2, "one"), status: "completed" },
      item("c", 31, "one"),
      item("d", 3, "two"),
      item("e", 4),
    ]
    const result = planRetention(rows, { kind: "automation", rule }, now)
    expect(result.picked.map((r) => r.id)).toEqual(["b", "c"])
    expect(result.remaining).toBe(3)
    expect(eligibleReport({ automation: { status: "failed" } })).toBe(true)
    expect(
      eligibleReport({ automation: { status: "failed" }, canResume: true })
    ).toBe(false)
    expect(eligibleReport({ load: { state: "running" } })).toBe(false)
  })
  it("subtracts expired bytes before enforcing the target, protecting active sessions", () => {
    const rule = {
      ...retentionDefault("capture"),
      enabled: true,
      maxMiB: 8,
      targetMiB: 6,
    }
    const active = captureItem({
      id: "live",
      name: "live",
      active: true,
      count: 4,
      date: now - 10 * day,
      bytes: 3 * MiB,
    })
    const rows = [item("a", 1), item("b", 2), item("c", 10), active]
    const result = planRetention(rows, { kind: "capture", rule }, now)
    expect(result.picked.map((r) => r.id)).toEqual(["c", "b"])
    expect(result.bytes).toBe(6 * MiB)
    expect(result.skipped).toBe(1)
    expect(
      retentionCriteria.safeParse({
        kind: "capture",
        rule: { ...rule, targetMiB: 8 },
      }).success
    ).toBe(false)
  })
  it("完整历史和响应分别按容量清理，保留受保护记录", () => {
    const rule = { enabled: true, days: 0, count: 0, maxMiB: 8, targetMiB: 6 }
    const rows = [
      item("old", 4),
      item("new", 2),
      { ...item("star", 6), protected: true },
    ]
    for (const kind of ["history", "responses"] as const) {
      const plan = planRetention(rows, { kind, rule }, now)
      expect(plan.picked.map((r) => r.id)).toEqual(["old"])
      expect(plan.skipped).toBe(1)
    }
    expect(retentionCriteria.safeParse({ kind: "mock", rule }).success).toBe(
      false
    )
  })
  it("restricts previews to a half-open date range and skips protected or changed items", () => {
    const a = item("a", 1),
      b = item("b", 2)
    const result = planRetention(
      [a, b, { ...b, id: "saved", protected: true }],
      {
        kind: "history",
        rule: retentionDefault("history"),
        all: true,
        from: b.time,
        before: a.time,
      },
      now
    )
    expect(result.picked).toEqual([b])
    expect(sameRetentionItem(b, { ...b, protected: true })).toBe(false)
    expect(sameRetentionItem(b, { ...b, version: "2" })).toBe(false)
  })
})
