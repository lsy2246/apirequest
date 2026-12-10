import { getDefaultRESTRequest } from "@apirequest/data"
import { shallowRef } from "vue"
import { afterEach, expect, it, vi } from "vitest"
import { runRESTRequest$ } from "~/helpers/RequestRunner"
import type { HoppRequestDocument } from "~/helpers/tab/document"
import type { HoppTab } from "~/services/tab"

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock("~/helpers/backend-request", () => ({ executeBackendRequest: execute }))
vi.mock("~/newstore/history", () => ({}))

afterEach(() => {
  vi.unstubAllEnvs()
  execute.mockReset()
})

it.each([false, true])("respects the inherited auth switch on scripted Web requests (%s)", async (active) => {
  vi.stubEnv("VITE_WORKBENCH_WEB", "true")
  execute.mockResolvedValue({ scriptError: "test stopped after request preparation" })
  const inheritedAuth = { authType: "bearer", authActive: true, token: "fixture" } as const
  const tab = shallowRef<HoppTab<HoppRequestDocument>>({
    id: "test-tab",
    document: {
      type: "request",
      isDirty: false,
      request: {
        ...getDefaultRESTRequest(),
        preRequestScript: "console.log('fixture')",
        auth: { authType: "inherit", authActive: active },
      },
      inheritedProperties: {
        auth: { parentID: "parent", parentName: "Parent", inheritedAuth },
        headers: [],
        variables: [],
        scripts: [],
      },
    },
  })

  await runRESTRequest$(tab, { isolatedEnvs: true })[1]
  expect(execute.mock.calls[0][0].draft.auth).toEqual(
    active ? inheritedAuth : { authType: "inherit", authActive: false }
  )
})
