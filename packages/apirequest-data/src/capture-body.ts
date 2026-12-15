type CaptureHeaders = [string, string][]
type BodyPage = { base64: string; size: number; next: number | null }

export async function decodeCaptureBytes(
  data: Uint8Array,
  headers?: CaptureHeaders
) {
  const encoding = headers
    ?.find(([key]) => key.toLowerCase() === "content-encoding")?.[1]
    .trim()
    .toLowerCase()
  if (encoding !== "gzip" && encoding !== "deflate") return data
  const stream = new Blob([new Uint8Array(data).buffer])
    .stream()
    .pipeThrough(new DecompressionStream(encoding))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

// 传输仍分块读取，显示、查找、复制和对比使用拼接后的完整正文。
export async function readCaptureBody(
  read: (offset: number) => Promise<BodyPage>,
  headers?: CaptureHeaders,
  isCurrent: () => boolean = () => true
) {
  const chunks: string[] = []
  let offset = 0,
    length = 0,
    size = 0
  do {
    if (!isCurrent()) throw new DOMException("Aborted", "AbortError")
    const page = await read(offset)
    if (!isCurrent()) throw new DOMException("Aborted", "AbortError")
    const chunk = atob(page.base64)
    chunks.push(chunk)
    length += chunk.length
    size = page.size
    if (page.next === null) break
    if (page.next !== offset + chunk.length || page.next <= offset)
      throw new Error("Invalid capture body offset")
    offset = page.next
  } while (true)
  const binary = chunks.join("")
  const data = Uint8Array.from(binary, (ch) => ch.charCodeAt(0))
  let text: string | null = null
  try {
    const decoded = await decodeCaptureBytes(data, headers)
    const value = new TextDecoder("utf-8", { fatal: true }).decode(decoded)
    if (!value.includes("\0")) text = value
  } catch {
    // 二进制和未完成的压缩流保留完整原始字节。
  }
  if (!isCurrent()) throw new DOMException("Aborted", "AbortError")
  return {
    text,
    base64: btoa(binary),
    size,
    truncated: length < size,
  }
}
