import { describe, expect, it } from "vitest"
import {
  convertRequestSettings,
  requestSettingsSchema,
} from "../functional/request-settings"

describe("proxy request settings", () => {
  it("sends the saved proxy URL with its embedded credentials", () => {
    const url = "socks5://name%40company:p%40ss%3A@localhost:1080"
    expect(convertRequestSettings({ proxy: { url } }).proxy).toEqual({ url })
  })

  it("leaves a proxy without an address disabled", () => {
    expect(convertRequestSettings({ proxy: { url: "" } }).proxy).toBeUndefined()
  })

  it("reads certificate bytes from the same JSON format that it saves", () => {
    const file = { name: "ca.pem", size: 2, lastModified: "2026-12-11", content: [65, 10] }
    const saved = JSON.stringify({ security: { certificates: { ca: [file] } } })
    const input = requestSettingsSchema.parse(JSON.parse(saved))
    expect(convertRequestSettings(input).security?.certificates?.ca).toEqual([
      Uint8Array.from([65, 10]),
    ])
  })
})
