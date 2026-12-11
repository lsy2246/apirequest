import { TestContainer } from "dioc/testing"
import * as E from "fp-ts/Either"
import { expect, it, vi } from "vitest"
import type { InputRequestSettings } from "~/helpers/functional/request-settings"
import { KernelInterceptorNativeStore } from "../store"

const { get, set, onChange } = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  onChange: vi.fn(),
}))

vi.mock("~/kernel/store", () => ({
  Store: {
    init: async () => E.right(undefined),
    get,
    set,
    watch: async () => ({ on: onChange }),
  },
}))

it("keeps the saved defaults and removes host-specific request settings", async () => {
  const defaults: InputRequestSettings = {
    version: "v1",
    security: {
      verifyHost: true,
      verifyPeer: true,
      certificates: {
        ca: [{
          include: true,
          name: "test-ca.pem",
          size: 3,
          lastModified: "2026-01-01T00:00:00.000Z",
          content: Uint8Array.of(1, 2, 3),
        }],
      },
    },
    options: { followRedirects: false },
    proxy: { url: "http://default-proxy.example.test:8080" },
  }
  get.mockResolvedValue(E.right({
    version: "v1",
    domains: {
      "*": defaults,
      "api.example.test:8443": {
        version: "v1",
        security: { verifyPeer: false },
        options: { followRedirects: true },
        proxy: { url: "http://retired-proxy.example.test:8080" },
      },
    },
    lastUpdated: "2026-01-01T00:00:00.000Z",
  }))
  set.mockResolvedValue(E.right(undefined))

  const store = new TestContainer().bind(KernelInterceptorNativeStore)
  await store.whenReady()

  expect(set).toHaveBeenCalledOnce()
  expect(set).toHaveBeenCalledWith(
    "interceptors.native.v1",
    "settings",
    expect.objectContaining({ domains: { "*": defaults } })
  )
  for (const url of ["https://api.example.test:8443/test", "https://other.example.test/"]) {
    const request = {
      id: 1,
      url,
      method: "GET",
      version: "HTTP/1.1",
    } as const
    expect(store.completeRequest(request)).toMatchObject({
      ...request,
      proxy: defaults.proxy,
      security: {
        verifyHost: true,
        verifyPeer: true,
        certificates: { ca: [Uint8Array.of(1, 2, 3)] },
      },
      meta: { options: { followRedirects: false } },
    })
  }
})
