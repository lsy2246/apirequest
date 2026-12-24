import { beforeEach, expect, it, vi } from "vitest"
import { right } from "fp-ts/Either"
import type { Environment } from "@apirequest/data"
import { storeSyncDefinition as sync } from "../sync"

const state = vi.hoisted(() => ({
  environments: [] as Environment[],
  create: vi.fn(),
  remove: vi.fn(() => async () => undefined),
  rekey: vi.fn(),
}))
vi.mock("../api", () => ({
  createUserEnvironment: state.create,
  deleteUserEnvironment: state.remove,
}))
vi.mock("~/newstore/environments", () => ({
  environmentsStore: { value: state },
  removeDuplicateEntry: vi.fn(),
}))
vi.mock("~/newstore/settings", () => ({ getSettingSubject: vi.fn() }))
vi.mock("~/modules/dioc", () => ({ getService: () => ({ updateEnvironmentID: state.rekey }) }))
vi.mock("~/lib/sync", () => ({ getSyncInitFunction: vi.fn() }))

const local = (id: string) => ({
  id, name: id,
  variables: [{ key: "url", initialValue: "api", currentValue: "device", secret: false }],
})

beforeEach(() => {
  vi.clearAllMocks()
  state.environments = [local("first"), local("second")]
  state.create.mockImplementation(async (name: string) =>
    right({ createUserEnvironment: { id: "server-" + name } })
  )
})

it("批量导入时按临时 ID 回填重排后的环境，不上传当前值", async () => {
  const result = sync.appendEnvironments!({ envs: [...state.environments] })
  state.environments.reverse()
  await result
  expect(state.environments.map((env) => env.id)).toEqual(["server-second", "server-first"])
  expect(state.rekey).toHaveBeenCalledWith("second", "server-second")
  expect(state.create.mock.calls[0][1]).not.toContain("device")
})

it("创建期间删除环境时只向服务端发送最终 ID", async () => {
  const env = state.environments[1]
  const created = sync.createEnvironment!(env)
  state.environments.pop()
  const deleted = sync.deleteEnvironment!({ envID: env.id, envIndex: 1 })
  await Promise.all([created, deleted])
  expect(state.remove).toHaveBeenCalledExactlyOnceWith("server-second")
  expect(state.rekey).not.toHaveBeenCalled()
  expect(state.environments[0].id).toBe("first")
})

it("复制时只提交刚创建的副本", async () => {
  await sync.duplicateEnvironment!({ envIndex: 0 })
  expect(state.create).toHaveBeenCalledTimes(1)
  expect(state.environments[1].id).toBe("server-second")
})
