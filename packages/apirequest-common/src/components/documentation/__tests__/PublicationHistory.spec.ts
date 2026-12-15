import { afterEach, expect, it, vi } from "vitest"
import { createApp, h, type App, type FunctionalComponent } from "vue"
import Dialog from "../PublicationHistoryDialog.vue"
const api = vi.hoisted(() => vi.fn())
vi.mock("~/helpers/workbench-mcp", () => ({ workbenchMcpAPI: api }))

let app: App
const revisions = [3, 2, 1].map((revision) => ({
  revision,
  trigger: "refresh",
  createdOn: "",
  summary: { added: 0, modified: 1, removed: 0 },
}))
afterEach(() => {
  app?.unmount()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
function mount(props: Record<string, string>) {
  const el = document.createElement("div")
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  document.body.append(el)
  app = createApp(Dialog, { title: "Orders", ...props })
  const modal: FunctionalComponent = (_, { slots }) => h("div", slots.body?.())
  app.component("HoppSmartModal", modal)
  app.mount(el)
  return el
}
it("compares two public versions, shows a full snapshot and never requests management data", async () => {
  const fetch = vi.fn(async (url: string) => ({
    ok: true,
    json: async () =>
      url.endsWith("history")
        ? { revisions }
        : [
            {
              id: "root",
              kind: "document",
              name: "订单接口",
              fields: { 说明: "订单示例", 环境: "测试环境" },
            },
            {
              id: "one",
              name: "API",
              kind: "request",
              fields: { description: "snapshot-" + url.at(-1) },
            },
          ],
  }))
  vi.stubGlobal("fetch", fetch)
  const el = mount({ publicURL: "/published-docs/slug/current" })
  await vi.waitFor(() => expect(el.querySelector("summary")).toBeTruthy())
  expect(el.querySelector("details")!.open).toBe(false)
  expect(el.textContent).not.toContain("snapshot-2")
  el.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("snapshot-2"))
  expect(el.textContent).toContain("snapshot-3")
  const selector = el.querySelector<HTMLButtonElement>(
    'button[aria-label="对比版本"]'
  )!
  async function choose(label: string) {
    selector.focus()
    selector.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    )
    const options = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
    await vi.waitFor(() =>
      expect(options().map((o) => o.textContent)).toEqual([
        "查看全文",
        "与第 2 版对比",
        "与第 1 版对比",
      ])
    )
    options()
      .find((o) => o.textContent === label)!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      )
    await vi.waitFor(() => expect(selector.textContent).toContain(label))
  }
  const first = el.querySelector("details")
  await choose("与第 1 版对比")
  await vi.waitFor(() => expect(el.querySelector("details")).not.toBe(first))
  await vi.waitFor(() => expect(el.querySelector("details")?.open).toBe(false))
  el.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("snapshot-1"))
  await choose("查看全文")
  await vi.waitFor(() => expect(el.querySelector("details")?.open).toBe(false))
  expect(el.querySelector("header")?.textContent).toContain("订单接口")
  expect(el.querySelector("main")?.textContent).not.toContain("订单接口")
  expect(el.querySelector("dl")?.textContent).toContain("订单示例")
  expect(el.querySelector("dl")?.textContent).toContain("测试环境")
  expect(el.querySelector("summary")?.textContent).toContain("API")
  expect(el.textContent).not.toContain("snapshot-1")
  el.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("snapshot-3"))
  expect(api).not.toHaveBeenCalled()
})
it("retries only a failed channel without republishing", async () => {
  api.mockImplementation(async (path: string) => {
    if (path === "automation/notification-channels")
      return [{ id: "one", name: "Team" }]
    if (path.endsWith("/history"))
      return {
        revisions: [
          {
            ...revisions[2],
            deliveries: [
              {
                eventId: "event",
                channelID: "one",
                status: "failed",
                attempts: 3,
              },
            ],
          },
        ],
      }
    return []
  })
  const el = mount({ publicationId: "pub" })
  await vi.waitFor(() => expect(el.textContent).toContain("Team"))
  Array.from(el.querySelectorAll<HTMLButtonElement>("main button"))
    .find((btn) => btn.textContent?.trim() === "重发")!
    .click()
  await vi.waitFor(() =>
    expect(api).toHaveBeenCalledWith("publications/pub/retry", {
      eventId: "event",
      revision: 1,
    })
  )
})

it("collapses a large moved subtree, separates content edits and keeps removals in the old location", async () => {
  const items = (folder: string) =>
    Array.from({ length: 101 }, (_, i) => ({
      id: String(i),
      kind: "request",
      name: "接口" + i,
      fields: { 目录: folder + " / 付款", 说明: i === 100 ? folder : "未改变" },
    }))
  const removed = {
    id: "old",
    kind: "request",
    name: "废弃接口",
    fields: { 目录: "旧目录" },
  }
  api.mockImplementation(async (path: string) => {
    if (path.endsWith("/history")) return { revisions }
    if (path.endsWith("/2")) return [...items("旧目录"), removed]
    if (path.endsWith("/3")) return items("新目录")
    return []
  })
  const el = mount({ publicationId: "pub" })
  await vi.waitFor(() => expect(el.textContent).toContain("101 个接口"))
  expect(el.textContent).not.toContain("仅路径变化")
  expect(el.querySelectorAll("details")).toHaveLength(2)
  const [newDir, oldDir] = Array.from(el.querySelectorAll("details"))
  expect(newDir.textContent).not.toContain("接口0")
  newDir.querySelector("summary")!.click()
  oldDir.querySelector("summary")!.click()
  await vi.waitFor(() => expect(oldDir.textContent).toContain("移除 废弃接口"))
  await vi.waitFor(() => expect(newDir.textContent).toContain("付款"))
  newDir.querySelector("details")!.querySelector("summary")!.click()
  await vi.waitFor(() => expect(newDir.textContent).toContain("修改 接口100"))
  expect(newDir.querySelectorAll("pre")).toHaveLength(0)
  expect(newDir.textContent).toContain("旧目录 / 付款 → 新目录 / 付款")
  expect(newDir.querySelectorAll("details")).toHaveLength(2)
  expect(
    newDir.querySelectorAll("details")[1].querySelector("summary")!.textContent
  ).toContain("接口100")
})

it("aligns fields in display order even when one side adds or removes keys", async () => {
  api.mockImplementation(async (path: string) => {
    if (path.endsWith("/history")) return { revisions }
    if (!path.includes("/history/")) return []
    const fields = path.endsWith("/2")
      ? { 说明: "旧说明", 请求: "GET /pay", 请求头: "Accept" }
      : { 参数: "order_id", 请求: "GET /pay", 说明: "新说明", 其他: "保留" }
    return [{ id: "r", kind: "request", name: "查询支付", fields }]
  })
  const el = mount({ publicationId: "pub" })
  await vi.waitFor(() => expect(el.querySelector("summary")).toBeTruthy())
  el.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.querySelectorAll("dt")).toHaveLength(5))
  const rows = Array.from(el.querySelectorAll("dl > div"))
  expect(
    rows.map((row) => Array.from(row.children, (cell) => cell.textContent))
  ).toEqual([
    ["请求", "GET /pay", "GET /pay"],
    ["参数", "—", "order_id"],
    ["请求头", "Accept", "—"],
    ["说明", "旧说明", "新说明"],
    ["其他", "—", "保留"],
  ])
  expect(rows[1].querySelector(".removed")).toBeNull()
  expect(rows[1].querySelector(".added")?.textContent).toBe("order_id")
  expect(rows[2].querySelector(".added")).toBeNull()
  expect(rows[2].querySelector(".removed")?.textContent).toBe("Accept")
})

it("summarizes a folder rename without counting its metadata as an API", async () => {
  api.mockImplementation(async (path: string) => {
    if (path.endsWith("/history")) return { revisions }
    if (!path.includes("/history/")) return []
    const name = path.endsWith("/3") ? "交易中心" : "订单中心"
    return [
      { id: "f", kind: "folder", name, fields: { 目录: name } },
      { id: "r", kind: "request", name: "查询订单", fields: { 目录: name } },
    ]
  })
  const el = mount({ publicationId: "pub" })
  await vi.waitFor(() =>
    expect(el.textContent).toContain("订单中心 → 交易中心")
  )
  expect(el.textContent).toContain("1 个接口")
  expect(el.textContent).not.toContain("仅路径变化")
  expect(el.querySelectorAll("details")).toHaveLength(0)
  expect(el.textContent).not.toContain("查询订单")
})

it("keeps same-path removal and creation separate under a renamed ancestor", async () => {
  api.mockImplementation(async (path: string) => {
    if (path.endsWith("/history")) return { revisions }
    if (!path.includes("/history/")) return []
    const old = path.endsWith("/2")
    const name = old ? "订单" : "交易"
    const folder = name + " / 支付"
    const leaf = folder + " / 记录"
    return [
      { id: "a", kind: "folder", name, fields: { 目录: name } },
      { id: "b", kind: "folder", name: "支付", fields: { 目录: folder } },
      {
        id: old ? "old" : "new",
        kind: "folder",
        name: "记录",
        fields: { 目录: leaf },
      },
      {
        id: old ? "old-api" : "new-api",
        kind: "request",
        name: old ? "旧接口" : "新接口",
        fields: { 目录: leaf },
      },
    ]
  })
  const el = mount({ publicationId: "pub" })
  await vi.waitFor(() => expect(el.textContent).toContain("订单 → 交易"))
  el.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("支付"))
  expect(el.textContent).not.toMatch(/目录信息|目录说明|移动/)
  el.querySelector("details details")!.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("新增 记录"))
  expect(el.textContent).toContain("移除 记录")
  expect(el.textContent).not.toContain("改名")
  const leaves = el.querySelectorAll("details details details")
  expect(leaves).toHaveLength(2)
  leaves[0].querySelector("summary")!.click()
  await vi.waitFor(() => expect(leaves[0].textContent).toContain("新接口"))
  expect(leaves[0].textContent).not.toContain("旧接口")
})

it("identifies moves by parent ID and preserves actual folder description edits", async () => {
  api.mockImplementation(async (path: string) => {
    if (path.endsWith("/history")) return { revisions }
    if (!path.includes("/history/")) return []
    const old = path.endsWith("/2")
    const name = old ? "订单" : "财务"
    return [
      { id: name, kind: "folder", name, fields: { 目录: name } },
      {
        id: "same",
        kind: "folder",
        name: "账单",
        fields: { 目录: name + " / 账单", 说明: old ? "旧说明" : "新说明" },
      },
    ]
  })
  const el = mount({ publicationId: "pub" })
  await vi.waitFor(() => expect(el.textContent).toContain("财务"))
  el.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("移动 账单"))
  expect(el.textContent).toContain("原位置：订单")
  el.querySelector("details details")!.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("修改 目录说明"))
  el.querySelector("details details details")!.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("旧说明"))
  expect(el.textContent).toContain("新说明")
})

it("shows name changes on the row, only expanding actual content edits", async () => {
  api.mockImplementation(async (path: string) => {
    if (path.endsWith("/history")) return { revisions }
    if (!path.includes("/history/")) return []
    const prefix = path.endsWith("/2") ? "旧" : "新"
    return [
      { id: "root", kind: "document", name: prefix + "文档", fields: {} },
      {
        id: "r",
        kind: "request",
        name: prefix + "接口",
        fields: { 说明: "内容相同" },
      },
      {
        id: "s",
        kind: "request",
        name: prefix + "查询",
        fields: { 说明: prefix + "说明" },
      },
    ]
  })
  const el = mount({ publicationId: "pub" })
  await vi.waitFor(() => expect(el.textContent).toContain("旧文档 → 新文档"))
  expect(el.textContent).toContain("旧接口 → 新接口")
  expect(el.textContent).not.toContain("改名")
  expect(el.querySelectorAll("details")).toHaveLength(1)
  expect(el.querySelector("summary")!.textContent).toContain("旧查询 → 新查询")
  el.querySelector("summary")!.click()
  await vi.waitFor(() => expect(el.textContent).toContain("旧说明"))
  expect(el.textContent).toContain("新说明")
})
