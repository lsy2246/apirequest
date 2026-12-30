import { capacityDefaults, dataLimits } from "@apirequest/data"
import { createApp, defineComponent, h, nextTick } from "vue"
import { afterEach, expect, it, vi } from "vitest"
import ServiceCapacity from "../ServiceCapacity.vue"
import {
  readServiceCapacity,
  writeServiceCapacity,
} from "~/helpers/service-capacity"

// 此处隔离下拉浮层，只验证分类、搜索和草稿联动；浮层和键盘由 Select.spec.ts 覆盖。
vi.mock("../Select.vue", async () => {
  const { h } = await import("vue")
  return {
    default: {
      props: ["options", "modelValue", "label", "disabled"],
      emits: ["update:modelValue"],
      setup(
        props: {
          options: { value: string; label: string }[]
          modelValue: string
          label: string
          disabled: boolean
        },
        { emit }: { emit: (key: string, value: string) => void }
      ) {
        return () =>
          h(
            "select",
            {
              "aria-label": props.label,
              disabled: props.disabled,
              value: props.modelValue,
              onChange: (event: Event) =>
                emit(
                  "update:modelValue",
                  (event.target as HTMLSelectElement).value
                ),
            },
            props.options.map((option) =>
              h("option", { value: option.value }, option.label)
            )
          )
      },
    },
  }
})
const tablesAPI = vi.hoisted(() => vi.fn())
vi.mock("~/helpers/data-tables", () => ({ tablesAPI }))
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
  Array.from(root.querySelectorAll<HTMLOptionElement>("option"))
function changeGroup(index: number) {
  const select = root.querySelector("select")!
  select.selectedIndex = index
  select.dispatchEvent(new Event("change"))
}
const active = () =>
  root.querySelector("select")?.selectedOptions[0]?.textContent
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
  tablesAPI.mockImplementation(async (c) => ({
    values: c.values ?? { ...dataLimits, fileMiB: 60 },
    revision: c.op === "limits" ? 7 : 8,
  }))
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
    changeGroup(tab.index)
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
  expect(new Set(labels).size).toBe(
    Object.keys(capacityDefaults).length + Object.keys(dataLimits).length
  )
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
  changeGroup(1)
  await nextTick()
  expect(active()).toBe("超时时间")
  await fill("Web 转发超时", "8")
  expect(
    input("搜索全部设置").compareDocumentPosition(
      root.querySelector("select")!
    ) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
  await fill("搜索全部设置", "工作台读取")
  expect(root.querySelector("select")!.disabled).toBe(true)
  expect(input("工作台读取").value).toBe("30")
  await fill("搜索全部设置", "")
  expect(root.querySelector("select")!.disabled).toBe(false)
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
  expect(tabs().map((tab) => tab.textContent)).toEqual([
    "超时时间",
    "保留期限",
    "数据表",
  ])
  await fill("MCP 桥接请求超时", "-1")
  changeGroup(1)
  await nextTick()
  root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
  await nextTick()
  expect(active()).toBe("超时时间")
  expect(writeServiceCapacity).not.toHaveBeenCalled()
})

it("数据表支持跨分类搜索、恢复默认值和单独保存，不写入服务容量", async () => {
  await mount()
  await fill("搜索全部设置", "数据表")
  expect(root.querySelectorAll('input[type="number"]')).toHaveLength(Object.keys(dataLimits).length+1)
  expect(input("数据查询每页上限").value).toBe(String(dataLimits.queryRows))
  expect(input("单个附件大小").value).toBe("60")
  await fill("搜索全部设置", "累计上传")
  expect(input("脚本累计上传量").value).toBe("20")
  Array.from(root.querySelectorAll("button"))
    .find((el) => el.textContent === "填入全部默认值")!
    .click()
  await nextTick()
  root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
  await vi.waitFor(() =>
    expect(tablesAPI).toHaveBeenLastCalledWith({
      op: "saveLimits",
      values: dataLimits,
      revision: 7,
    })
  )
  expect(writeServiceCapacity).not.toHaveBeenCalled()
})
it("跨分类保存遇到版本冲突，保留其他草稿并只重试未保存的项目", async () => {
  await mount({ workspaceReads: 0 })
  await fill("工作台读取", "30")
  await fill("搜索全部设置", "单个附件")
  await fill("单个附件大小", "80")
  vi.mocked(writeServiceCapacity)
    .mockRejectedValueOnce(Error("版本冲突"))
    .mockResolvedValueOnce(view({ workspaceReads: 30 }, 2))
  const save = root.querySelector<HTMLButtonElement>('button[type="submit"]')!
  save.click()
  await vi.waitFor(() => expect(root.textContent).toContain("其他设置未保存"))
  expect(writeServiceCapacity).toHaveBeenCalledWith(
    { workspaceReads: 30 },
    1,
    expect.anything()
  )
  expect(input("单个附件大小").value).toBe("80")
  save.click()
  await vi.waitFor(() => expect(save.disabled).toBe(true))
  expect(tablesAPI).toHaveBeenCalledTimes(2)
  expect(writeServiceCapacity).toHaveBeenCalledTimes(2)
})
