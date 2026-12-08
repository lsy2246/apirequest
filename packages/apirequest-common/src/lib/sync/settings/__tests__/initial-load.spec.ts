import { beforeEach, expect, it, vi } from "vitest"
import { BehaviorSubject, Subject } from "rxjs"
import { def } from "../index"

const mocks = vi.hoisted(() => ({ read: vi.fn(), apply: vi.fn() }))
vi.mock("../api", () => ({ getUserSettings: mocks.read }))
vi.mock("../sync", () => ({ settingsSyncer: {
  startStoreSync: vi.fn(), setupSubscriptions: vi.fn(),
} }))
vi.mock("~/platform", () => ({ platform: { auth: {
  localSessionState: { value: "ready" },
  getAuthEventsStream: () => new Subject(),
  getCurrentUserStream: () => new BehaviorSubject({ id: "owner" }),
} } }))
vi.mock("~/helpers/backend/GQLClient", () => ({ runGQLSubscription: vi.fn() }))
vi.mock("~/newstore/settings", () => ({ bulkApplySettings: mocks.apply, getDefaultSettings: vi.fn() }))
vi.mock("~/lib/sync", () => ({ runDispatchWithOutSyncing: (run: () => void) => run() }))
beforeEach(() => vi.clearAllMocks())

it("does not release workspace readiness until the initial settings are applied", async () => {
  let finish!: (value: unknown) => void
  mocks.read.mockReturnValue(new Promise((resolve) => { finish = resolve }))
  let ready = false
  const loading = Promise.resolve(def.initSettingsSync()).then(() => { ready = true })
  await Promise.resolve()
  expect(ready).toBe(false)
  finish({ _tag: "Right", right: { me: { settings: { properties: '{"LANGUAGE":"cn","BG_COLOR":"dark"}' } } } })
  await loading
  expect(mocks.apply).toHaveBeenCalledWith({ LANGUAGE: "cn", BG_COLOR: "dark" })
  expect(ready).toBe(true)
})
