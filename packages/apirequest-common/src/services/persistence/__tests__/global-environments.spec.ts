import { beforeEach, expect, it, vi } from "vitest"
import { Subject } from "rxjs"
import * as E from "fp-ts/Either"
import { PersistenceService } from "../index"
import { Store } from "~/kernel/store"
import { setGlobalEnvVariables } from "~/newstore/environments"

vi.mock("~/kernel/store", () => ({ Store: { get: vi.fn(), set: vi.fn() } }))
vi.mock("~/newstore/environments", async (importOriginal) => ({
  ...await importOriginal<typeof import("~/newstore/environments")>(),
  globalEnv$: new Subject(),
  setGlobalEnvVariables: vi.fn(),
}))
vi.mock("~/platform", () => ({ platform: { auth: { localSessionState: undefined } } }))
vi.mock("~/services/tab/workspace-tabs", () => ({
  WorkspaceTabsService: class {},
}))
vi.mock("~/newstore/collections", () => ({
  restCollectionStore: { subject$: new Subject() },
  setRESTCollections: vi.fn(),
}))
vi.mock("~/newstore/history", () => ({
  graphqlHistoryStore: {},
  restHistoryStore: {},
  setGraphqlHistoryEntries: vi.fn(),
  setRESTHistoryEntries: vi.fn(),
  translateToNewGQLHistory: vi.fn(),
  translateToNewRESTHistory: vi.fn(),
}))

beforeEach(() => vi.clearAllMocks())

it("keeps the initial global environment when a browser has no stored snapshot", async () => {
  vi.mocked(Store.get).mockResolvedValue(E.right(undefined))
  const service = Object.assign(Object.create(PersistenceService.prototype), { showErrorToast: vi.fn() })
  await service.setupGlobalEnvsPersistence()
  expect(service.showErrorToast).not.toHaveBeenCalled()
  expect(setGlobalEnvVariables).not.toHaveBeenCalled()
  expect(Store.set).not.toHaveBeenCalled()
})

it("restores a saved global environment", async () => {
  const saved = { v: 2, variables: [{ key: "endpoint", initialValue: "https://example.test", currentValue: "https://example.test", secret: false }] }
  vi.mocked(Store.get).mockResolvedValue(E.right(saved))
  const service = Object.assign(Object.create(PersistenceService.prototype), { showErrorToast: vi.fn() })
  await service.setupGlobalEnvsPersistence()
  expect(setGlobalEnvVariables).toHaveBeenCalledWith(saved)
  expect(service.showErrorToast).not.toHaveBeenCalled()
})
