import { invoke } from "@tauri-apps/api/core";
import { platform } from "~/platform";
import { workbenchMcpAPI } from "~/helpers/workbench-mcp";

import { createWorkbenchCloud, defaultConnection, type Connection, type Reply, type HTTP, type Remote } from "@apirequest/data"

export { defaultConnection, type Connection, type Remote }
const native = () =>
  Boolean(platform.localDesktop || import.meta.env.VITE_WORKBENCH_NATIVE)
export async function bridge<T>(action: string, body: unknown = {}) {
  return native()
    ? invoke<T>("workbench_cloud", { action, body })
    : workbenchMcpAPI<T>(`data/${action}`, body)
}
async function http(input: HTTP) {
  return bridge<Reply>("http", input)
}
const { failure, readCloud, writeCloud, testCloud } = createWorkbenchCloud(http)
export { readCloud, writeCloud, testCloud }
const tokenURL = "https://oauth2.googleapis.com/token"
const bytes64 = (bytes: Uint8Array) => {
  let s = ""
  for (const byte of bytes) s += String.fromCharCode(byte)
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}
export async function authorizeGoogle(
  c: Connection,
  signal?: AbortSignal,
  onOpen?: (url: string) => void
) {
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(c.clientId))
    throw new Error("请填写桌面应用的 Google OAuth Client ID")
  const verifier = bytes64(crypto.getRandomValues(new Uint8Array(48))),
    challenge = bytes64(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(verifier)
        )
      )
    )
  const flow = await bridge<{ id: string; redirectUri: string }>("oauth/start")
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth")
  auth.search = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: flow.redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.file",
    access_type: "offline",
    prompt: "consent",
    state: flow.id,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString()
  let completed = false
  try {
    onOpen?.(auth.href)
    await platform.kernelIO.openExternalLink({ url: auth.href })
    const deadline = Date.now() + 290000
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("已取消 Google 授权")
      const result = await bridge<{
        pending: boolean
        code?: string
        error?: string
      }>("oauth/poll", { id: flow.id })
      if (result.error) throw new Error(result.error)
      if (result.code) {
        const response = await http({
          provider: "google",
          url: tokenURL,
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: c.clientId,
            ...(c.clientSecret ? { client_secret: c.clientSecret } : {}),
            code: result.code,
            redirect_uri: flow.redirectUri,
            code_verifier: verifier,
            grant_type: "authorization_code",
          }).toString(),
        })
        if (response.status !== 200) failure(response)
        const data = JSON.parse(response.body)
        if (!data.access_token || !data.refresh_token)
          throw new Error("Google 未授予离线访问权限，请重新连接并允许授权")
        const connected = {
          ...c,
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresAt: Date.now() + Number(data.expires_in ?? 3600) * 1000,
          account: "",
        }
        const about = await http({
          provider: "google",
          url: "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
          method: "GET",
          headers: { Authorization: `Bearer ${connected.accessToken}` },
        })
        const account =
          about.status === 200
            ? JSON.parse(about.body).user?.emailAddress
            : undefined
        if (!account) throw new Error("无法确认 Google 账号，请重新连接")
        connected.account = account
        Object.assign(c, connected)
        completed = true
        return
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new Error("Google 授权超时，请重新连接")
  } finally {
    if (!completed)
      await bridge("oauth/poll", { id: flow.id, cancel: true }).catch(() => {})
  }
}
