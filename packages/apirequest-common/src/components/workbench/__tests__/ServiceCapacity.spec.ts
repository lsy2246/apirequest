import { capacityDefaults } from "@apirequest/data"
import { createApp, defineComponent, h, nextTick } from "vue"
import { afterEach, expect, it, vi } from "vitest"
import ServiceCapacity from "../ServiceCapacity.vue"
import {
  readServiceCapacity,
  writeServiceCapacity,
} from "~/helpers/service-capacity"

vi.mock("~/helpers/service-capacity", () => ({
  readServiceCapacity: vi.fn(),
  writeServiceCapacity: vi.fn(),
}))
vi.mock("~/helpers/remote-collections", () => ({
  setFolderRequestRate: vi.fn(),
  setDetailBatchSize: vi.fn(),
}))

function view(values: Record<string, number>, revision = 1) {
  const fields = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { default: value }])
  )
  return { values, fields, revision }
}

const root = document.createElement("div")
const tabs = () =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
const active = () => root.querySelector('[aria-selected="true"]')?.textContent
const input = (label: string) =>
  root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
async function fill(label: string, value: string) {
  const el = input(label)
  el.value = value
  el.dispatchEvent(new Event("input"))
  await nextTick()
}

let app: ReturnType<typeof createApp>
async function mount(values: Record<string, number> = capacityDefaults) {
  vi.mocked(readServiceCapacity).mockResolvedValue(view(values))
  const button = defineComponent({
    props: ["label"],
    setup: (props) => () => h("button", props.label),
  })
  app = createApp(ServiceCapacity)
  app.component("HoppButtonPrimary", button)
  app.component("HoppButtonSecondary", button)
  document.body.append(root)
  app.mount(root)
  await vi.waitFor(() => expect(tabs().length).toBeGreaterThan(0))
}

afterEach(() => {
  app.unmount()
  root.remove()
  vi.clearAllMocks()
})

it("shows each field once and separates time settings without a common filter", async () => {
  await mount()
  expect(root.textContent).not.toMatch(/只看常用|全部设置/)
  const labels: string[] = []
  for (const tab of tabs()) {
    tab.click()
    await nextTick()
    expect(active()).toBe(tab.textContent)
    const inputs = root.querySelectorAll('input[type="number"]')
    inputs.forEach((el) => labels.push(el.getAttribute("aria-label")!))
    if (active() === "请求频率") expect(input("计数窗口").value).toBe("10")
    if (active() === "超时时间")
      expect(input("Web 转发超时").placeholder).toBe("不限")
    if (active() === "间隔与时长") expect(input("压测最长时长")).toBeTruthy()
    if (active() === "保留期限") expect(input("待审批有效期")).toBeTruthy()
  }
  expect(new Set(labels).size).toBe(Object.keys(capacityDefaults).length)
})

it("keeps edits across tabs and global searches, saves and restores defaults", async () => {
  const values = {
    workspaceReads: 0,
    relayTimeoutSeconds: 0,
    taskResultMinutes: 60,
  }
  await mount(values)
  vi.mocked(writeServiceCapacity).mockImplementation(
    async (overrides, revision) => ({
      ...view(values, revision + 1),
      values: { ...values, ...overrides },
    })
  )
  await fill("工作台读取", "30")
  tabs()[0].focus()
  tabs()[0].dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
  )
  await nextTick()
  expect(active()).toBe("超时时间")
  await fill("Web 转发超时", "8")
  await fill("搜索全部设置", "工作台读取")
  expect(input("工作台读取").value).toBe("30")
  await fill("搜索全部设置", "")
  expect(active()).toBe("超时时间")
  expect(input("Web 转发超时").value).toBe("8")
  const save = root.querySelector<HTMLButtonElement>('button[type="submit"]')!
  save.click()
  await vi.waitFor(() => expect(save.disabled).toBe(true))
  expect(writeServiceCapacity).toHaveBeenCalledWith(
    { workspaceReads: 30, relayTimeoutSeconds: 8 },
    1,
    expect.anything()
  )
  Array.from(root.querySelectorAll("button"))
    .find((el) => el.textContent === "填入全部默认值")!
    .click()
  await nextTick()
  expect(input("Web 转发超时").value).toBe("")
  save.click()
  await vi.waitFor(() =>
    expect(writeServiceCapacity).toHaveBeenLastCalledWith(
      {},
      2,
      expect.anything()
    )
  )
})

it("omits unavailable categories and reveals invalid inputs on another tab", async () => {
  await mount({ taskResultMinutes: 60, mcpBridgeTimeoutMs: 20000 })
  expect(tabs().map((tab) => tab.textContent)).toEqual(["超时时间", "保留期限"])
  await fill("MCP 桥接请求超时", "-1")
  tabs()[1].click()
  await nextTick()
  root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
  await nextTick()
  expect(active()).toBe("超时时间")
  expect(writeServiceCapacity).not.toHaveBeenCalled()
})
