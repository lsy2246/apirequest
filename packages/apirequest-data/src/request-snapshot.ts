import { workbenchLimit } from "./service-capacity"
import { z } from "zod"

const requestFields = z.array(z.object({ key: z.string(), value: z.string() }))
type RequestField = z.infer<typeof requestFields>[number]

/** Prepared request fields retained with one automation execution. */
export const RequestSnapshotSchema = z.object({
  method: z.string(),
  address: z.string(),
  query: requestFields,
  headers: requestFields,
  body: z
    .union([
      z.object({
        kind: z.enum(["json", "text"]),
        text: z.string(),
        truncated: z.boolean().optional(),
      }),
      z.object({ kind: z.literal("form"), fields: requestFields }),
      z.object({ kind: z.literal("binary") }),
    ])
    .optional(),
})
export type RequestSnapshot = z.infer<typeof RequestSnapshotSchema>
type Variable = {
  key: string
  secret?: boolean
  currentValue?: string
  initialValue?: string
  value?: string
}
type PreparedRequest = {
  method: string
  url: string
  headers: RequestField[]
  query?: RequestField[]
  body?: unknown
  mediaType?: string | null
  auth?: unknown
}
const hidden = "••••••"
const sensitive =
  /authorization|cookie|password|passwd|secret|token|credential|api[-_]?key|private[-_]?key|signature|session[-_]?id/i
const isSensitiveField = (key: string) =>
  sensitive.test(key) &&
  !/^(max(?:[_-]?(?:completion|output|input))?|input|output|total|prompt|completion)[_-]?tokens$/i.test(
    key
  )

export function snapshotRequest(
  input: PreparedRequest,
  variables: readonly Variable[] = []
): RequestSnapshot {
  const secrets = new Set<string>()
  const names = new Set<string>()
  for (const item of variables) {
    if (!item.secret && !isSensitiveField(item.key)) continue
    for (const value of [item.currentValue, item.initialValue, item.value])
      if (value) secrets.add(value)
  }
  if (input.auth && typeof input.auth === "object") {
    const auth = input.auth as Record<string, unknown>
    if (auth.authType === "api-key" && typeof auth.key === "string")
      names.add(auth.key.toLowerCase())
    for (const [key, value] of Object.entries(auth))
      if (
        (isSensitiveField(key) || key === "value") &&
        typeof value === "string" &&
        value
      )
        secrets.add(value)
  }
  const privateKey = (key: string) =>
    isSensitiveField(key) || names.has(key.toLowerCase())
  for (const secret of [...secrets]) {
    try {
      secrets.add(encodeURIComponent(secret))
    } catch {
      // An unpaired surrogate has no URI encoding. Mask the literal value.
    }
  }
  const secretValues = [...secrets].sort((a, b) => b.length - a.length)
  const mask = (text: string) => {
    for (const secret of secretValues) {
      text = text.split(secret).join(hidden)
    }
    return text
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 " + hidden)
      .replace(/\b(?:sk-|apirequest_)[A-Za-z0-9_-]{8,}/g, hidden)
  }
  const fields = (items: RequestField[]) =>
    items.map(({ key, value }) => ({
      key: mask(key),
      value: privateKey(key) ? hidden : mask(value).slice(0, workbenchLimit("snapshotTextChars")),
    }))
  const url = input.url.split("#", 1)[0]
  const sep = url.indexOf("?")
  const address = (sep < 0 ? url : url.slice(0, sep)).replace(
    /^(\w+:\/\/)[^/?#]*@/,
    "$1"
  )
  const pairs: RequestField[] = []
  new URLSearchParams(sep < 0 ? "" : url.slice(sep + 1)).forEach((value, key) =>
    pairs.push({ key, value })
  )
  const snapshot: RequestSnapshot = {
    method: input.method,
    address: mask(address),
    query: fields([...pairs, ...(input.query ?? [])]),
    headers: fields(input.headers),
  }
  const body = input.body
  const mediaType =
    input.mediaType ||
    input.headers.find((h) => h.key.toLowerCase() === "content-type")?.value ||
    ""
  if (body == null) return snapshot
  if (
    body instanceof FormData ||
    body instanceof URLSearchParams ||
    (typeof body === "string" && /x-www-form-urlencoded/i.test(mediaType))
  ) {
    const form = typeof body === "string" ? new URLSearchParams(body) : body
    const items: RequestField[] = []
    form.forEach((value, key) =>
      items.push({ key, value: typeof value === "string" ? value : value.name })
    )
    snapshot.body = { kind: "form", fields: fields(items) }
  } else if (
    body instanceof Blob ||
    ArrayBuffer.isView(body) ||
    body instanceof ArrayBuffer ||
    /octet-stream/i.test(mediaType)
  ) {
    snapshot.body = { kind: "binary" }
  } else {
    let text = typeof body === "string" ? body : ""
    let kind: "text" | "json" = "text"
    if (
      typeof body === "object" ||
      /json/i.test(mediaType) ||
      /^\s*[[{]/.test(text)
    ) {
      try {
        const parsed = typeof body === "string" ? JSON.parse(body) : body
        text = JSON.stringify(
          parsed,
          (key, value) =>
            privateKey(key)
              ? hidden
              : typeof value === "string"
                ? mask(value)
                : value,
          2
        )
        kind = "json"
      } catch {
        if (sensitive.test(text)) text = hidden
      }
    }
    if (kind === "text") text = sensitive.test(text) ? hidden : mask(text)
    snapshot.body = {
      kind,
      text: text.slice(0, workbenchLimit("snapshotTextChars")),
      ...(text.length > workbenchLimit("snapshotTextChars") && { truncated: true }),
    }
  }
  return snapshot
}
