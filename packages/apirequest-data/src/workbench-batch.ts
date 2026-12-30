// 外层保持 MCP 的 arguments 对象，七个业务工具只接受 items，内部单项调用不再经过批量入口。
const batchTools = new Set([
  "workbench_list",
  "workbench_get",
  "workbench_propose_change",
  "workbench_execute",
  "workbench_change_status",
  "workbench_task",
  "workbench_cancel",
])
export const isBatchTool = (name: string) => batchTools.has(name)
export const isWriteBatch = (name: string) =>
  [
    "workbench_propose_change",
    "workbench_execute",
    "workbench_cancel",
  ].includes(name)

export const batchInstructions =
  "For workbench_list, workbench_get, workbench_propose_change, workbench_execute, workbench_change_status, workbench_task and workbench_cancel always send {items:[...]} even for one item. Results are in results[] in input order. Each item has success and data or error. Check data.status for approvals: pending has not executed. One decision covers all new pending items. Use a distinct idempotencyKey per write. Reuse it only to recover the same receipt. Retry confirmed failures separately with a new key."

type Item = Record<string, unknown>
type Result = { success: boolean; data?: unknown; error?: string }

export function batchItems(args: Item): unknown[] {
  if (
    Object.keys(args).length !== 1 ||
    !Array.isArray(args.items) ||
    !args.items.length
  )
    throw new Error("Expected {items: [...]} with a non-empty array")
  return args.items
}

// 只读工具并发数有界。混合操作按输入顺序提交，某项失败不回滚前面的结果。
export async function runWorkbenchBatch(
  name: string,
  items: unknown[],
  run: (item: Item) => Promise<unknown>,
  message: (error: unknown) => string,
  signal?: AbortSignal
) {
  const results = new Array<Result>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      signal?.throwIfAborted()
      const index = next++
      const item = items[index]
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        results[index] = { success: false, error: "Expected an item object" }
        continue
      }
      try {
        const data = await run(item as Item)
        // 已经有终态的失败提案仍携带原回执，便于按编号复查。业务对象同名字段不代表提案。
        const receipt = data as {
          change?: unknown
          status?: string
          error?: string
        } | null
        const failed =
          receipt?.change &&
          ["failed", "conflict", "rejected", "revoked", "expired"].includes(
            receipt.status ?? ""
          )
        results[index] = failed
          ? { success: false, data, error: receipt.error || receipt.status }
          : { success: true, data: data ?? null }
      } catch (error) {
        results[index] = { success: false, error: message(error) }
      }
    }
  }
  await Promise.all(
    Array.from(
      { length: isWriteBatch(name) ? 1 : Math.min(4, items.length) },
      worker
    )
  )
  return { results }
}

export type ApprovalGroup = { approvalId?: string; memberIds?: string[] }

// 仅收拢本次新建且需要审批的记录。最后一项作为审批入口，前面各项仍按原编号查询。
// 顺序处理时入口最后落入终态，中断后可从仍待审的入口继续，跳过所有非待审项。
export function groupPending(
  entries: (ApprovalGroup & { id: string; expiresAt: number })[],
  results: Result[]
) {
  if (entries.length < 2) return
  const leader = entries[entries.length - 1]
  leader.memberIds = entries.map(({ id }) => id)
  for (const entry of entries) {
    entry.approvalId = leader.id
    entry.expiresAt = entries[0].expiresAt
  }
  // 回执已在逐项校验时生成，重复的幂等请求也应看到同一审批编号和截止时间。
  const ids = new Set(leader.memberIds)
  for (const { data } of results) {
    const receipt = data as
      (ApprovalGroup & { id: string; status: string; expiresAt: number }) | null
    if (receipt?.status !== "pending" || !ids.has(receipt.id)) continue
    receipt.approvalId = leader.id
    receipt.expiresAt = leader.expiresAt
  }
}
