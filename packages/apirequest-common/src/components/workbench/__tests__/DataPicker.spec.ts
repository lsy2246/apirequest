import { createApp, nextTick } from "vue"
import { expect, it, vi } from "vitest"
import DataPicker from "../DataPicker.vue"
const api = vi.hoisted(() => vi.fn())
vi.mock("~/helpers/data-tables", () => ({
  tablesAPI: api,
  types: { text: "文本" },
}))
it("能选择第 101 条记录并在发布前展开完整预览", async () => {
  const text = "字段".repeat(1200) + "全文结束"
  api.mockImplementation(async (c) => {
    if (c.op === "tables")
      return [
        {
          code: "messages",
          name: "消息",
          fields: [{ name: "body", type: "text" }],
        },
      ]
    if (c.op === "limits") return { values: { queryRows: 500 } }
    if (c.op === "find")
      return {
        total: 101,
        items: Array.from(
          { length: Math.min(c.limit, 101 - c.offset) },
          (_, i) => ({ id: "r" + (c.offset + i) })
        ),
      }
    if (c.op === "get" && c.id === "r100") return { body: text }
    throw Error("未知请求")
  })
  const root = document.createElement("div")
  const app = createApp(DataPicker)
  try {
    app.mount(root)
    root.querySelector("dialog")!.showModal = vi.fn()
    const click = (label: string) =>
      Array.from(root.querySelectorAll("button"))
        .find((b) => b.textContent?.includes(label))!
        .click()
    click("插入数据")
    await vi.waitFor(() => expect(root.textContent).toContain("指定记录"))
    const select = root.querySelector<HTMLOptionElement>('option[value="id"]')!
      .parentElement as HTMLSelectElement
    select.value = "id"
    select.dispatchEvent(new Event("change"))
    await vi.waitFor(() => expect(root.textContent).toContain("100 / 101"))
    click("下一页")
    await vi.waitFor(() => expect(root.textContent).toContain("101 / 101"))
    click("刷新预览")
    await vi.waitFor(() => expect(root.textContent).toContain("展开全部"))
    expect(root.textContent).not.toContain("全文结束")
    click("展开全部")
    await nextTick()
    expect(root.textContent).toContain("全文结束")
  } finally {
    app.unmount()
  }
})
