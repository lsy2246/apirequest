import { createApp, nextTick } from "vue"
import { expect, it, vi } from "vitest"
import TableCleanup from "../TableCleanup.vue"

const api = vi.hoisted(() => vi.fn())
vi.mock("~/helpers/data-tables", () => ({ tablesAPI: api }))
vi.mock("~/helpers/workbench-history-results", () => ({
  formatBytes: (n: string) => n + " B",
}))

it("单表清理需要独立确认，变更规则或切换表时旧预览失效", async () => {
  const preview = {
    id: "one",
    at: 100,
    version: 2,
    revision: 1,
    count: 5,
    bytes: 45,
  }
  api.mockImplementation(async (c) => {
    if (c.op === "tables")
      return [
        { id: "one", code: "orders", name: "订单" },
        { id: "two", code: "returns", name: "退货" },
      ]
    if (c.op === "retention")
      return {
        revision: 1,
        values: { enabled: false, days: 30, count: 0, miB: 0, overrides: {} },
      }
    if (c.op === "cleanupPreview") return preview
    if (c.op === "cleanup") return 5
    if (c.op === "saveRetention") return { values: c.values, revision: 2 }
    throw Error("未知命令")
  })
  const root = document.createElement("div"),
    app = createApp(TableCleanup)
  try {
    app.mount(root)
    const click = (text: string) =>
      Array.from(root.querySelectorAll("button"))
        .find((btn) => btn.textContent?.includes(text))!
        .click()
    const select = async (i: number, value: string) => {
      const control = root.querySelectorAll("select")[i]
      control.value = value
      control.dispatchEvent(new Event("change"))
      await nextTick()
    }
    const details = root.querySelector("details")!
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    await vi.waitFor(() => expect(root.textContent).toContain("订单"))
    await select(0, "one")
    click("预览手动清理")
    await vi.waitFor(() => expect(root.textContent).toContain("确认永久删除"))
    await select(0, "two")
    expect(root.textContent).not.toContain("确认永久删除")
    await select(1, "exclude")
    click("保存规则")
    await vi.waitFor(() => expect(root.textContent).toContain("规则已保存"))
    expect(api).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "saveRetention",
        values: expect.objectContaining({ overrides: { two: null } }),
      })
    )
    expect(api).not.toHaveBeenCalledWith(
      expect.objectContaining({ op: "cleanup" })
    )
    await select(0, "one")
    click("预览手动清理")
    await vi.waitFor(() => expect(root.textContent).toContain("确认永久删除"))
    click("确认永久删除")
    expect(api).toHaveBeenCalledWith({
      op: "cleanup",
      preview,
      table: "orders",
    })
  } finally {
    app.unmount()
  }
})
