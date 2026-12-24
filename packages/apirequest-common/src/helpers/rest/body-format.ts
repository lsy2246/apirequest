import type { HoppRESTReqBody } from "@apirequest/data"

type Format = HoppRESTReqBody["contentType"]

function emptyBody(contentType: Format): HoppRESTReqBody {
  if (contentType === null) return { contentType, body: null }
  if (contentType === "multipart/form-data") return { contentType, body: [] }
  if (contentType === "application/octet-stream")
    return { contentType, body: null }
  return { contentType, body: "" }
}

// 切换时一次替换完整正文，避免临时出现“表单 + null”并被写入调试及示例快照。
// 仅在当前编辑器内暂存不同类型的输入，切换接口或替换草稿时释放。
export function createBodyPicker() {
  let selected: HoppRESTReqBody | undefined
  const drafts = new Map<string, HoppRESTReqBody>()
  function group(format: Format) {
    return format === "multipart/form-data" ||
      format === "application/octet-stream" ||
      format === "application/x-www-form-urlencoded"
      ? format
      : "text"
  }
  return (current: HoppRESTReqBody, format: Format) => {
    if (current.contentType === format) return current
    if (selected !== current) drafts.clear()
    if (current.contentType) drafts.set(group(current.contentType), current)
    const previous = format && drafts.get(group(format))
    selected =
      previous && previous.contentType === format
        ? previous
        : previous &&
            typeof previous.body === "string" &&
            format &&
            group(format) === "text"
          ? ({ ...previous, contentType: format } as HoppRESTReqBody)
          : emptyBody(format)
    return selected
  }
}
