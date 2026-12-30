import {
  HoppRESTReqBody,
  ValidContentTypes,
  parseRawKeyValueEntries,
  rawKeyValueEntriesToString,
} from "@apirequest/data"

export function applyBodyTransition<T extends ValidContentTypes | null>(
  current: HoppRESTReqBody,
  target: T
): HoppRESTReqBody & { contentType: T }
export function applyBodyTransition(
  current: HoppRESTReqBody,
  target: ValidContentTypes | null
): HoppRESTReqBody {
  if (current.contentType === target) return current
  if (target === null) return { contentType: null, body: null }
  if (target === "application/octet-stream") {
    return { contentType: target, body: null }
  }
  if (target === "multipart/form-data") {
    const fields =
      current.contentType === "application/x-www-form-urlencoded"
        ? parseRawKeyValueEntries(current.body)
        : []
    return {
      contentType: target,
      body: fields.map(({ key, value, active }) => ({
        key,
        value,
        active,
        isFile: false,
      })),
    }
  }
  if (target === "application/x-www-form-urlencoded") {
    const body =
      current.contentType === "multipart/form-data"
        ? rawKeyValueEntriesToString(
            current.body.map(({ key, active, value, isFile }) => ({
              key,
              active,
              value: isFile ? "" : value,
            }))
          )
        : ""
    return { contentType: target, body }
  }
  // Text editors share their contents. File and form inputs start a new text body.
  const body =
    typeof current.body === "string" &&
    current.contentType !== "application/x-www-form-urlencoded"
      ? current.body
      : ""
  return { contentType: target, body }
}
