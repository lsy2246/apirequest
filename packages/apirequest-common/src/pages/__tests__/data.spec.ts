import { expect, it, vi } from "vitest"
import { createApp, nextTick } from "vue"
import Data from "../data.vue"
import { importRows } from "~/helpers/data-tables"
const api = vi.hoisted(() => vi.fn())
vi.mock("~/helpers/workbench-mcp", () => ({
  workbenchMcpAPI: api,
  workbenchSchedulesAvailable: () => true,
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => () => "数据" }))
it("旧表与空目录可见，设置和建表均使用同一目录", async () => {
  const meta = {
    id: "t",
    name: "任务",
    code: "videos",
    fields: [{ name: "state", type: "text" }],
    version: 1,
    folder: "视频",
    ttlHours: 0,
  }
  api.mockImplementation(async (_, c) => {
    if (c.op === "catalog")
      return { tables: [meta], folders: ["视频", "空目录"] }
    if (c.op === "find")
      return { items: [{ id: "sample123", state: "queued" }], total: 1 }
    if (c.op === "history")
      return Array.from({ length: 28 }, (_, i) => ({
        id: i,
        action: "历史记录" + i,
        source: "owner",
        changed: [],
        time: 0,
      })).slice(c.offset, c.offset + c.limit)
    if (c.op === "usage") return { bytes: 1024 }
    throw Error("意外写入")
  })
  const root = document.createElement("div")
  const app = createApp(Data)
  try {
    app.mount(root)
    await vi.waitFor(() => expect(root.textContent).toContain("queued"))
    const click = (name: string) =>
      Array.from(root.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === name)!
        .click()
    expect(root.textContent).toContain("空目录")
    click("变更历史")
    await vi.waitFor(() => expect(root.textContent).toContain("历史记录24"))
    expect(root.textContent).not.toContain("历史记录25")
    click("下一页")
    await vi.waitFor(() => expect(root.textContent).toContain("历史记录27"))
    expect(root.textContent).not.toContain("最近 100")
    click("表设置")
    await vi.waitFor(() => expect(root.textContent).toContain("1.0 KiB"))
    expect(root.textContent).not.toMatch(
      /脚本访问权限|生成 Mock|脚本示例|保存完整变更历史/
    )
    expect(root.textContent).not.toMatch(/10,000|256 个|多文件/)
    expect(
      root.querySelector('button[aria-label="新记录保留时间"]')?.textContent
    ).toContain("永久保留")
    expect(root.querySelector('button[aria-label="文件夹"]')).toBeTruthy()
    const dialog = root.querySelector("dialog")!
    dialog.showModal = vi.fn()
    click("复制表结构")
    await nextTick()
    expect(dialog.querySelector('button[aria-label="文件夹"]')).toBeTruthy()
    expect(dialog.textContent).not.toContain("模板")
    click("新建文件夹")
    await nextTick()
    expect(dialog.textContent).toContain("上级文件夹")
  } finally {
    app.unmount()
  }
})
it("未归类的表排在文件夹后，切换文件夹和搜索不会生成根目录", async () => {
  const table = {
    id: "free",
    name: "未归类表",
    code: "free",
    fields: [],
    folder: "",
    version: 1,
    ttlHours: 0,
  }
  api.mockImplementation(async (_, c) => {
    if (c.op === "catalog")
      return {
        tables: [
          table,
          {
            ...table,
            id: "inside",
            code: "inside",
            name: "已归类表",
            folder: "素材",
          },
        ],
        folders: ["素材", "素材/视频"],
      }
    if (c.op === "find") return { items: [], total: 0 }
    if (c.op === "usage") return { bytes: 0 }
    throw Error("意外写入")
  })
  const root = document.createElement("div")
  const app = createApp(Data)
  try {
    app.mount(root)
    const names = () =>
      Array.from(
        root.querySelectorAll("aside button span"),
        (el) => el.textContent
      )
    await vi.waitFor(() =>
      expect(names()).toEqual(["素材", "已归类表", "视频", "未归类表"])
    )
    const click = (name: string) =>
      Array.from(root.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === name)!
        .click()
    click("素材")
    await nextTick()
    expect(names()).toEqual(["素材", "未归类表"])
    const search = root.querySelector<HTMLInputElement>("aside input")!
    search.value = "未归类"
    search.dispatchEvent(new Event("input"))
    await nextTick()
    expect(names()).toEqual(["未归类表"])
    click("表设置")
    await nextTick()
    expect(
      root.querySelector('form.settings [aria-label="文件夹"]')?.textContent
    ).toBe("不放入文件夹")
    const dialog = root.querySelector("dialog")!
    dialog.showModal = vi.fn()
    for (const label of ["复制表结构", "＋ 新建表"]) {
      click(label)
      await nextTick()
      expect(
        dialog.querySelector('button[aria-label="文件夹"]')?.textContent
      ).toBe("不放入文件夹")
    }
    click("新建文件夹")
    await nextTick()
    expect(
      dialog.querySelector('button[aria-label="上级文件夹"]')?.textContent
    ).toBe("无上级文件夹")
    expect(root.textContent).not.toContain("根目录")
  } finally {
    app.unmount()
  }
})

it("CSV 保留精确小数，拒绝未知字段", () => {
  const fields = [
    { name: "amount", type: "decimal" },
    { name: "active", type: "boolean" },
  ]
  expect(importRows("amount,active\n1.000001,false", true, fields)).toEqual([
    { amount: "1.000001", active: false },
  ])
  expect(() => importRows('[{"version":1}]', false, fields)).toThrow("未知字段")
})

it("支持解析超过 500 条的导入文件", () => {
  const input = JSON.stringify(Array.from({ length: 1001 }, (_, n) => ({ n })))
  expect(
    importRows(input, false, [{ name: "n", type: "integer" }])
  ).toHaveLength(1001)
})
