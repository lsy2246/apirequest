import { beforeEach, describe, expect, it, vi } from "vitest"
import { newRequestCase } from "@apirequest/data"

const mocks = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock("~/platform", () => ({ platform: { localDesktop: false } }))
vi.mock("~/helpers/workbench-mcp", () => ({ workbenchMcpAPI: mocks.api }))
vi.mock("~/kernel/store", () => ({ Store: {} }))
vi.mock("~/services/persistence", () => ({ STORE_NAMESPACE: "unused" }))

beforeEach(() => {
  vi.resetModules()
  mocks.api.mockReset()
})

describe("server-backed web request cases", () => {
  it("reads the server's request cases and saves with its revision", async () => {
    const first = { ...newRequestCase(), id: "case-1", name: "First" }
    mocks.api.mockResolvedValueOnce({ revision: 3, cases: [first] })
    mocks.api.mockResolvedValueOnce({
      revision: 4,
      cases: [{ ...first, name: "Updated" }],
    })
    const { useWorkbenchRequestCases } =
      await import("../workbenchRequestCases")
    const storage = useWorkbenchRequestCases()
    await storage.loadRequest("request-1")
    expect(storage.cases.value["request-1"][0].name).toBe("First")
    await storage.update("request-1", (cases) =>
      cases.map((entry) => ({ ...entry, name: "Updated" }))
    )
    expect(mocks.api).toHaveBeenNthCalledWith(
      1,
      "request-cases/requests/request-1"
    )
    expect(mocks.api).toHaveBeenNthCalledWith(
      2,
      "request-cases/requests/request-1",
      {
        revision: 3,
        cases: [{ ...first, name: "Updated" }],
      }
    )
    expect(storage.cases.value["request-1"][0].name).toBe("Updated")
  })
})
