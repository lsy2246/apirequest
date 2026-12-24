import { beforeEach, expect, it, vi } from "vitest"
import { newRequestCase } from "@apirequest/data"
import { useWorkbenchRequestCases } from "../workbenchRequestCases"
import { applyConfig } from "~/helpers/native-workbench-config"

const fixtures = vi.hoisted(() => ({
  tree: { value: { state: [] as any[] } },
  plans: [] as any[],
  cases: {} as Record<string, any[]>,
  commit: vi.fn(),
  notify: vi.fn(),
}))
vi.mock("~/kernel/store", () => ({
  NATIVE_STORE_SCOPE: "native",
  Store: {
    get: vi.fn(async (_ns, key) => ({
      _tag: "Right",
      right:
        key === "workbench.request-cases" ? fixtures.cases : fixtures.plans,
    })),
  },
}))
vi.mock("~/platform", () => ({ platform: { localDesktop: true } }))
vi.mock("~/services/persistence", () => ({
  STORE_NAMESPACE: "persistence",
  STORE_KEYS: { REST_COLLECTIONS: "restCollections" },
}))
vi.mock("~/services/workbench-realtime.service", () => ({
  notifyWorkbenchChange: fixtures.notify,
}))
vi.mock("@apirequest/kernel", () => ({ writeDesktopEntries: fixtures.commit }))
vi.mock("~/newstore/collections", () => ({
  restCollectionStore: fixtures.tree,
  setRESTCollections: (state: any[]) => {
    fixtures.tree.value.state = state
  },
}))
vi.mock("~/modules/dioc", () => ({ getService: vi.fn() }))
vi.mock("~/services/current-environment-value.service", () => ({
  CurrentValueService: class {},
}))

beforeEach(() => {
  vi.clearAllMocks()
  fixtures.tree.value.state = [
    {
      _ref_id: "root",
      requests: [],
      folders: [
        { _ref_id: "child", requests: [{ _ref_id: "a" }], folders: [] },
      ],
    },
    { _ref_id: "other", requests: [{ _ref_id: "b" }], folders: [] },
  ]
  fixtures.cases = {
    a: [
      { ...newRequestCase(), id: "a1" },
      { ...newRequestCase(), id: "a2" },
    ],
    b: [{ ...newRequestCase(), id: "b1" }],
  }
  fixtures.plans = [
    {
      id: "mixed",
      collectionID: "child",
      config: {
        selectedRequestIDs: ["a", "b"],
        selectedCaseIDs: ["a1", "b1"],
        requestCases: fixtures.cases,
      },
    },
    {
      id: "single",
      requestID: "a",
      collectionID: "child",
      config: {
        selectedRequestIDs: ["a"],
        selectedCaseIDs: ["a1"],
        followSelection: { folderIDs: ["child"], requestIDs: ["a"] },
      },
    },
  ]
})

it("previews without writes, keeps the tree intact on failure, and commits a nested MCP delete together", async () => {
  const storage = useWorkbenchRequestCases()
  await expect(
    storage.previewDeletion({ kind: "collection", id: "root" })
  ).resolves.toEqual({ cases: 2, plans: 2, schedules: 0 })
  expect(fixtures.commit).not.toHaveBeenCalled()
  const remove = () =>
    applyConfig(
      { entity: "collection", operation: "delete", id: "root" },
      { id: "root" },
      undefined
    )
  fixtures.commit.mockRejectedValueOnce(new Error("disk full"))
  await expect(remove()).rejects.toThrow("disk full")
  expect(fixtures.tree.value.state).toHaveLength(2)
  expect(storage.cases.value.a).toHaveLength(2)
  expect(fixtures.notify).not.toHaveBeenCalled()
  await remove()
  expect(fixtures.tree.value.state).toHaveLength(1)
  const [scope, namespace, writes] = fixtures.commit.mock.calls[1]
  expect([scope, namespace]).toEqual(["native", "persistence"])
  expect(writes.restCollections).toEqual(fixtures.tree.value.state)
  expect(Object.keys(writes["workbench.request-cases"])).toEqual(["b"])
  const [mixed, single] = writes["workbench-native-config.automation"]
  expect(mixed).toMatchObject({
    id: "mixed",
    requestID: "b",
    collectionID: "other",
    config: { selectedCaseIDs: ["b1"], selectedRequestIDs: ["b"] },
  })
  expect(Object.keys(mixed.config.requestCases)).toEqual(["b"])
  expect(single.config).toEqual({ selectedRequestIDs: [], selectedCaseIDs: [] })
  expect(fixtures.notify).toHaveBeenCalledWith("plans")
})

it("links local case keys to selected server IDs and removes only the deleted case snapshot", async () => {
  const { localDeletion } = await import("~/helpers/request-cases/deletion")
  fixtures.tree.value.state[0].folders[0].requests[0].id = "server"
  const plan = {
    id: "plan",
    requestID: "server",
    collectionID: "child",
    config: {
      selectedRequestIDs: ["server"],
      selectedCaseIDs: ["a1", "a2"],
      requestCases: { server: fixtures.cases.a },
    },
  }
  const result = localDeletion(
    fixtures.tree.value.state,
    fixtures.cases,
    [plan],
    { kind: "case", requestID: "a", id: "a1" }
  )
  expect(result.nextPlans[0].config?.selectedCaseIDs).toEqual(["a2"])
  expect(
    result.nextPlans[0].config?.requestCases?.server.map((entry) => entry.id)
  ).toEqual(["a2"])
  expect(result.nextCases.a.map((entry) => entry.id)).toEqual(["a2"])
  expect(result.nextPlans[0].requestID).toBe("server")
  const removed = localDeletion(
    fixtures.tree.value.state,
    fixtures.cases,
    [plan],
    { kind: "request", id: "server" }
  )
  expect(removed.nextCases.a).toBeUndefined()
  expect(removed.nextPlans[0].config?.selectedRequestIDs).toEqual([])
})
