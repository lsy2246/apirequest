import { TestContainer } from "dioc/testing"
import { beforeEach, expect, it, vi } from "vitest"
import * as E from "fp-ts/Either"
import { NativeKernelInterceptorService } from ".."
import { KernelInterceptorNativeStore } from "../store"
import { CookieJarService } from "~/services/cookie-jar.service"

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock("~/kernel/relay", () => ({ Relay: { execute } }))
vi.mock("~/components/settings/Native.vue", () => ({ default: {} }))
vi.mock("~/components/settings/InterceptorErrorPlaceholder.vue", () => ({
  default: {},
}))
vi.mock("~/modules/i18n", () => ({ getI18n: () => (key: string) => key }))

const request = {
  id: 1,
  url: "https://example.test/",
  method: "GET",
  version: "HTTP/1.1",
} as const
function start() {
  const container = new TestContainer()
  container.bindMock(KernelInterceptorNativeStore, {
    whenReady: async () => {},
    completeRequest: (req) => req,
  })
  container.bindMock(CookieJarService, { applyCookiesToRequest: vi.fn() })
  return container.bind(NativeKernelInterceptorService).execute(request)
}

beforeEach(() => execute.mockReset())

it("never starts a relay cancelled during preparation", async () => {
  const run = start()
  await run.cancel()
  expect(await run.response).toEqual(E.left("cancellation"))
  expect(execute).not.toHaveBeenCalled()
})

it("propagates cancellation to the active relay once", async () => {
  const { promise, resolve } = Promise.withResolvers<unknown>()
  const cancel = vi.fn(async () => resolve(E.left({ kind: "abort" })))
  execute.mockReturnValue({ response: promise, cancel })
  const run = start()
  await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
  await run.cancel()
  await run.cancel()
  expect(cancel).toHaveBeenCalledOnce()
  expect(await run.response).toEqual(E.left("cancellation"))
})
