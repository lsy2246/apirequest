import { createApp, h, nextTick, ref, type App } from "vue"
import { afterEach, expect, it, vi } from "vitest"
import Exclusions from "../Exclusions.vue"

const mocks = vi.hoisted(() => ({ api: vi.fn(), remote: vi.fn() }))
vi.mock("~/helpers/workbench-mcp", () => ({ workbenchMcpAPI: mocks.api }))
vi.mock("~/helpers/remote-collections", () => ({
  usesRemoteCollectionIndex: mocks.remote,
  buildRemoteCollectionTree: (index: { collections: unknown[] }) =>
    index.collections,
}))
vi.mock("~/newstore/collections", () => ({
  isRootRequestCollection: (folder: { id: string }) => folder.id === "root",
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/workbenchCollections", () => ({
  useWorkbenchCollections: () => ({ collections: { value: folders } }),
}))
const folders = [
  {
    id: "models",
    name: "模型验证",
    requests: [],
    folders: [
      {
        id: "images",
        name: "Google / 图片",
        folders: [],
        requests: [
          { id: "1", _ref_id: "ref1", name: "图片编辑", method: "POST" },
          { id: "2", _ref_id: "ref2", name: "图片生成", method: "POST" },
        ],
      },
    ],
  },
  {
    id: "root",
    name: "ROOT",
    folders: [],
    requests: [{ _ref_id: "3", name: "模型列表", method: "GET" }],
  },
]
let app: App
const root = document.createElement("div")
function mount(ids: string[] = []) {
  const model = ref(ids)
  app = createApp(() =>
    h(Exclusions, {
      modelValue: model.value,
      "onUpdate:modelValue": (value: string[]) => (model.value = value),
    })
  )
  document.body.appendChild(root)
  app.mount(root)
  return model
}
const box = (name: string) =>
  root.querySelector<HTMLInputElement>('input[aria-label="' + name + '"]')!
async function toggle(name: string) {
  root
    .querySelector<HTMLButtonElement>('button[aria-label="' + name + '"]')!
    .click()
  await nextTick()
}
afterEach(() => {
  app.unmount()
  root.remove()
  mocks.api.mockReset()
  mocks.remote.mockReset()
})
it("折叠目录显示半选，勾选整组兼容历史标识并保留目录外排除项", async () => {
  const ids = mount(["ref1", "unknown"])
  expect(box("模型验证").indeterminate).toBe(true)
  expect(box("图片编辑")).toBeNull()
  expect(box("模型列表")).toBeTruthy()
  expect(root.textContent).not.toContain("ROOT")
  await toggle("模型验证")
  await toggle("Google / 图片")
  expect(box("图片编辑").checked).toBe(true)
  box("模型验证").click()
  await nextTick()
  expect(new Set(ids.value)).toEqual(
    new Set(["1", "ref1", "2", "ref2", "unknown"])
  )
  expect(box("Google / 图片").checked).toBe(true)
  box("Google / 图片").click()
  await nextTick()
  expect(ids.value).toEqual(["unknown"])
  expect(mocks.api).not.toHaveBeenCalled()
})
it("搜索展开匹配路径，父目录只选择搜索结果，退出搜索恢复折叠", async () => {
  const ids = mount()
  const input = root.querySelector<HTMLInputElement>("input[type=search]")!
  input.value = "编辑"
  input.dispatchEvent(new Event("input"))
  await nextTick()
  expect(box("图片编辑")).toBeTruthy()
  expect(box("图片生成")).toBeNull()
  box("模型验证").click()
  await nextTick()
  expect(ids.value).toEqual(["1", "ref1"])
  input.value = ""
  input.dispatchEvent(new Event("input"))
  await nextTick()
  expect(box("图片编辑")).toBeNull()
  expect(box("模型验证").indeterminate).toBe(true)
})
it("远端索引不完整时不展示残缺目录，重试只读取接口摘要", async () => {
  mocks.remote.mockReturnValue(true)
  mocks.api
    .mockResolvedValueOnce({ lazyRequests: true })
    .mockResolvedValueOnce({ collections: folders })
  mount()
  await vi.waitFor(() =>
    expect(root.querySelector("[role=alert]")).toBeTruthy()
  )
  expect(box("模型验证")).toBeNull()
  root.querySelector("button")!.click()
  await vi.waitFor(() => expect(box("模型验证")).toBeTruthy())
  expect(mocks.api).toHaveBeenCalledTimes(2)
  expect(mocks.api).toHaveBeenLastCalledWith(
    "collections/index",
    undefined,
    expect.any(AbortSignal)
  )
})
it("全选跟随文件夹，取消单项和子目录分别记录例外，搜索不订阅", async () => {
  const follow = ref<import("@apirequest/data").HistoryExclusions>({
    ids: [],
    folders: [],
    except: [],
  })
  document.body.appendChild(root)
  app = createApp(() =>
    h(Exclusions, {
      follow: follow.value,
      "onUpdate:follow": (value) => (follow.value = value!),
    })
  )
  app.mount(root)
  box("模型验证").click()
  await nextTick()
  expect(follow.value.folders).toEqual(["models"])
  expect(follow.value.ids).toEqual([])
  await toggle("模型验证")
  await toggle("Google / 图片")
  box("图片编辑").click()
  await nextTick()
  expect(follow.value.except).toEqual(["1", "ref1"])
  expect(box("模型验证").indeterminate).toBe(true)
  box("Google / 图片").click()
  await nextTick()
  expect(follow.value.except).toEqual([])
  box("Google / 图片").click()
  await nextTick()
  expect(follow.value.blocked).toEqual(["images"])
  const filter = root.querySelector<HTMLInputElement>("input[type=search]")!
  filter.value = "编辑"
  filter.dispatchEvent(new Event("input"))
  await nextTick()
  box("模型验证").click()
  await nextTick()
  expect(follow.value.ids).toEqual(["1", "ref1"])
  expect(follow.value.folders).toEqual(["models"])
})
