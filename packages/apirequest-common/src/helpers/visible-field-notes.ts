import {
  parseRawKeyValueEntries,
  type HoppRESTRequest,
  type HoppGQLRequest,
  type FieldNote,
} from "@apirequest/data"
// 文档仅展示当前表单中已启用字段的说明。
export function visibleFieldNotes(
  req: HoppRESTRequest | HoppGQLRequest
): (FieldNote & { area: string })[] {
  if (!("endpoint" in req) || !req.documentation?.body?.length) return []
  const body = req.body
  const fields =
    body.contentType === "multipart/form-data"
      ? body.body
      : body.contentType === "application/x-www-form-urlencoded"
        ? parseRawKeyValueEntries(body.body)
        : []
  const keys = new Set(fields.filter((field) => field.active).map((field) => field.key))
  return req.documentation.body
    .filter((note) => note.description && keys.has(note.key))
    .map(({ key, description }) => ({ key, description, area: "请求体" }))
}
