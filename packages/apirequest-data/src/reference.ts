import { z } from "zod"

// 表单字段说明沿用接口的文档数据，已有记录保持原样。
export const FieldNotes = z.array(z.object({
  key: z.string(),
  description: z.string().optional(),
}))
export type FieldNote = z.infer<typeof FieldNotes>[number]
export const Reference = z.object({
  body: FieldNotes.optional(),
  path: FieldNotes.optional(),
})
export type Reference = z.infer<typeof Reference>
