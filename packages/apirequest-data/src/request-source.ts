import { z } from "zod"

// 来源是可选的追溯信息。执行器只使用本资源的配置，来源丢失或变更不改变执行内容。
const id = z.string().min(1).max(512)
const base = { requestID: id, revision: z.string().regex(/^[a-f0-9]{64}$/) }
export const RequestSourceSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("debug") }),
  z.object({ ...base, kind: z.literal("example"), exampleID: id }),
  z.object({
    ...base,
    kind: z.literal("mock"),
    serverID: id,
    ruleID: id,
    step: z.number().int().nonnegative(),
    protocol: z.enum(["client", "upstream"]),
  }),
])
export type RequestSource = z.infer<typeof RequestSourceSchema>
