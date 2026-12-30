import { createApp, h, KeepAlive, nextTick, type App, type VNode } from "vue"
import { createMemoryHistory, createRouter, RouterView } from "vue-router"
import { afterEach, expect, it, vi } from "vitest"
import Settings from "../settings.vue"

const api = vi.hoisted(() => vi.fn())
vi.mock("~/helpers/workbench-mcp", () => ({
  workbenchMcpAPI: api,
  workbenchSchedulesAvailable: () => true,
}))
vi.mock("~/platform", () => ({
  platform: { platformFeatureFlags: {} },
  isLocalWorkbench: () => true,
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("@composables/head", () => ({ usePageHead: vi.fn() }))
vi.mock("@composables/theming", () => ({
  useColorMode: () => ({ preference: "system" }),
}))
vi.mock("~/composables/ai-experiments", () => ({
  useAIExperiments: () => ({ shouldEnableAIFeatures: false }),
  useAIExperimentsSupport: () => false,
}))
vi.mock("@helpers/actions", () => ({ invokeAction: vi.fn() }))
vi.mock("~/newstore/settings", () => ({ toggleSetting: vi.fn() }))
vi.mock("@composables/settings", () => ({ useSetting: () => false }))
vi.mock("~/components/settings/WorkbenchNavigation.vue", () => ({
  default: { render: () => null },
}))
vi.mock("~/components/workbench/DataSync.vue", () => ({
  default: { render: () => null },
}))
vi.mock("~/components/workbench/ServiceCapacity.vue", () => ({
  default: { render: () => null },
}))
vi.mock("~/components/settings/Cleanup.vue", () => ({
  default: { render: () => null },
}))

const root = document.createElement("div")
let app: App
const panel = (id: string) =>
  root.querySelector<HTMLElement>("#prefs-panel-" + id)!
async function mount() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/settings", component: Settings },
      { path: "/other", component: { render: () => null } },
    ],
  })
  await router.push("/settings")
  app = createApp(() =>
    h(RouterView, null, {
      default: ({ Component }: { Component: VNode }) =>
        h(KeepAlive, null, { default: () => Component }),
    })
  )
  app.use(router)
  app.config.warnHandler = () => {}
  app.mount(root)
  await nextTick()
  return router
}
afterEach(() => {
  app?.unmount()
  vi.restoreAllMocks()
  api.mockReset()
})

it("慢请求期间保留原面板，切换后晚到的结果不再抢焦点", async () => {
  let finish!: (value: unknown[]) => void
  api.mockResolvedValueOnce({ siteURL: "https://example.org" })
  api.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const router = await mount()
  expect(api).toHaveBeenCalledTimes(1)
  await router.push("/settings?tab=notifications")
  expect(panel("general").style.display).not.toBe("none")
  expect(panel("notifications").style.display).toBe("none")
  await router.push("/settings?tab=cleanup")
  finish([])
  await nextTick()
  await nextTick()
  expect(panel("cleanup").style.display).not.toBe("none")
  await router.push("/settings?tab=notifications")
  expect(panel("notifications").style.display).not.toBe("none")
  expect(api).toHaveBeenCalledTimes(2)
})

it("首次读取失败后能切换到错误提示", async () => {
  api
    .mockResolvedValueOnce({ siteURL: "" })
    .mockRejectedValueOnce(Error("读取失败"))
  const router = await mount()
  await router.push("/settings?tab=notifications")
  await vi.waitFor(() => {
    expect(panel("notifications").style.display).not.toBe("none")
    expect(panel("notifications").textContent).toContain("读取失败")
  })
})

it("缓存命中时复查设置，确认离开后丢弃草稿，取消离开则保留", async () => {
  api.mockResolvedValue({ siteURL: "https://example.org" })
  const router = await mount()
  const field = () =>
    panel("general").querySelector("input[type=url]") as HTMLInputElement
  const original = field()
  await router.push("/other")
  await router.push("/settings")
  await vi.waitFor(() => expect(field().disabled).toBe(false))
  expect(field()).toBe(original)
  expect(api).toHaveBeenCalledTimes(2)
  field().value = "https://draft.example.org"
  field().dispatchEvent(new Event("input"))
  await nextTick()
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true)
  await router.push("/other")
  expect(field().value).toContain("draft")
  await router.push("/other")
  expect(confirm).toHaveBeenCalledTimes(2)
  await router.push("/settings")
  await vi.waitFor(() => expect(field().value).toBe("https://example.org"))
})
