import type { RelayRequest } from "@apirequest/kernel"

export type RelayHistory = {
  protocol: "REST" | "GQL"
  request: object
  requestID?: string
}
export type WorkbenchRelayRequest = RelayRequest & { history?: RelayHistory }

export async function serializeRelayRequest(request: WorkbenchRelayRequest) {
  const headers = new Headers(request.headers)
  const content = request.content
  let data: string | undefined
  if (content && !["GET", "HEAD"].includes(request.method)) {
    const value = content.content
    const multipart = value instanceof FormData
    const payload = new Response(
      content.kind === "json" && typeof value !== "string"
        ? JSON.stringify(value)
        : (value as BodyInit),
      multipart
        ? undefined
        : { headers: { "content-type": content.mediaType } }
    )
    const blob = await payload.blob()
    if (multipart || !headers.has("content-type")) {
      headers.set(
        "content-type",
        payload.headers.get("content-type") ?? blob.type
      )
    }
    data = await readBase64(blob)
  }

  const upstreamHeaders: Record<string, string> = Object.create(null)
  headers.forEach((value, name) => {
    upstreamHeaders[name] = value
  })
  return {
    url: request.url,
    method: request.method,
    history: request.history,
    headers: upstreamHeaders,
    data,
    timeout: request.meta?.options?.timeout,
    followRedirects: request.meta?.options?.followRedirects,
    security: request.security && {
      verifyHost: request.security.verifyHost,
      verifyPeer: request.security.verifyPeer,
      certificates: await serializeCertificates(
        request.security.certificates
      ),
    },
    proxy: request.proxy && {
      url: request.proxy.url,
      auth: request.proxy.auth,
      certificates: await serializeCertificates(request.proxy.certificates),
    },
  }
}

async function serializeCertificates(
  certificates?: NonNullable<RelayRequest["security"]>["certificates"]
) {
  if (!certificates) return undefined
  const client = certificates.client
  return {
    ca:
      certificates.ca &&
      (await Promise.all(
        certificates.ca.map((bytes: Uint8Array) =>
          readBase64(new Blob([new Uint8Array(bytes)]))
        )
      )),
    client:
      client?.kind === "pem"
        ? {
            kind: "pem",
            cert: await readBase64(new Blob([new Uint8Array(client.cert)])),
            key: await readBase64(new Blob([new Uint8Array(client.key)])),
          }
        : client?.kind === "pfx"
          ? {
              kind: "pfx",
              data: await readBase64(new Blob([new Uint8Array(client.data)])),
              password: client.password,
            }
          : undefined,
  }
}

function readBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
