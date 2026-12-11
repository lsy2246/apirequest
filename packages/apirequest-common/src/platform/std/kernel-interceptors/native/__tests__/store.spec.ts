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

it("restores the current network settings without rewriting them", async () => {
  const defaults: InputRequestSettings = {
    security: {
      verifyHost: true,
      verifyPeer: true,
      certificates: {
        ca: [{
          include: true,
          name: "test-ca.pem",
          size: 3,
          lastModified: "2026-01-01T00:00:00.000Z",
          content: [1, 2, 3],
        }],
      },
    },
    options: { followRedirects: false },
    proxy: { url: "http://default-proxy.example.test:8080" },
  }
  get.mockResolvedValue(E.right(defaults))

  const store = new TestContainer().bind(KernelInterceptorNativeStore)
  await store.whenReady()

  expect(get).toHaveBeenCalledWith("interceptors.native.v1", "requestSettings")
  expect(set).not.toHaveBeenCalled()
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
