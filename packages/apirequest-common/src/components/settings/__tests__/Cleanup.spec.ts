import { createApp, h, nextTick, type App } from "vue"
import { beforeEach, afterEach, expect, it, vi } from "vitest"
import Cleanup from "../Cleanup.vue"

const mocks = vi.hoisted(() => ({
  stats: vi.fn(),
  save: vi.fn(),
  prepare: vi.fn(),
  step: vi.fn(),
  cancel: vi.fn(),
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("../../history/Exclusions.vue", () => ({
  default: { render: () => null },
}))
vi.mock("~/helpers/workbench-history-results", () => ({
  historyResultAPI: async () => ({ excludedRequestIds: [] }),
  formatBytes: (v: string) => v + " B",
}))
vi.mock("~/helpers/workbench-mcp", () => ({
  workbenchSchedulesAvailable: () => true,
}))
vi.mock("~/helpers/retention", () => ({
  retentionSettings: async () => ({ rules: {}, revision: 4, capture: true }),
  categoryStats: mocks.stats,
  prepareRetention: mocks.prepare,
  saveRetention: mocks.save,
}))

let app: App
const root = document.createElement("div")
const dialog = () => root.querySelector("dialog")!
const button = (key: string) =>
  Array.from(dialog().querySelectorAll("button")).find((b) =>
    b.textContent?.includes(key)
  )!
beforeEach(async () => {
  vi.clearAllMocks()
  mocks.stats.mockResolvedValue({ count: 4, bytes: 100 })
  mocks.prepare.mockResolvedValue({
    kind: "history",
    count: 2,
    remaining: 2,
    bytes: 50,
    skipped: 1,
    samples: [],
    step: mocks.step,
    cancel: mocks.cancel,
  })
  mocks.step.mockResolvedValue({ removed: 2, processed: 2, remaining: 0 })
  mocks.save.mockResolvedValue({ rules: {}, revision: 5, capture: true })
  app = createApp(Cleanup)
  for (const name of ["HoppButtonPrimary", "HoppButtonSecondary"])
    app.component(name, {
      props: { label: { type: String, default: "" } },
      setup: (p: { label?: string }) => () =>
        h("button", { type: "button" }, p.label),
    })
  document.body.append(root)
  app.mount(root)
  await vi.waitFor(() =>
    expect(root.querySelectorAll(".actions button")).toHaveLength(12)
  )
})
afterEach(() => {
  app.unmount()
  root.remove()
})
it("requires a fresh dry run before enabling a rule, even after edits", async () => {
  root.querySelector<HTMLButtonElement>(".actions button")!.click()
  await nextTick()
  dialog()
    .querySelector<HTMLInputElement>(
      "input[type=checkbox]:not([data-content])"
    )!
    .click()
  await nextTick()
  button("preview_cleanup").click()
  await vi.waitFor(() => expect(button("action.save")).toBeTruthy())
  expect(mocks.prepare).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "history" }),
    expect.anything(),
    false,
    true
  )
  expect(mocks.save).not.toHaveBeenCalled()
  const input = dialog().querySelector<HTMLInputElement>("input[type=number]")!
  input.value = "8"
  input.dispatchEvent(new Event("input"))
  await nextTick()
  button("preview_cleanup").click()
  await vi.waitFor(() => expect(button("action.save")).toBeTruthy())
  button("action.save").click()
  await vi.waitFor(() =>
    expect(mocks.save).toHaveBeenCalledWith(
      "history",
      expect.objectContaining({ days: 8, enabled: true }),
      4
    )
  )
  expect(mocks.step).not.toHaveBeenCalled()
})
it("only deletes after confirmation and releases previews on close", async () => {
  root.querySelectorAll<HTMLButtonElement>(".actions button")[1].click()
  await nextTick()
  button("preview_cleanup").click()
  await vi.waitFor(() => expect(button("confirm_cleanup")).toBeTruthy())
  expect(mocks.step).not.toHaveBeenCalled()
  button("confirm_cleanup").click()
  await vi.waitFor(() => expect(button("action.close")).toBeTruthy())
  expect(mocks.step).toHaveBeenCalledTimes(1)
  button("action.close").click()
  await nextTick()
  expect(mocks.cancel).toHaveBeenCalled()
  expect(dialog()).toBeNull()
  expect(mocks.save).not.toHaveBeenCalled()
})

it("AI 审批筛选传递选中的状态，切换状态不直接执行清理", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  try {
    const actions = root.querySelectorAll<HTMLButtonElement>(".actions button")
    actions[actions.length - 1].click()
    await nextTick()
    const filter = dialog().querySelector<HTMLButtonElement>(
      '[aria-label="action.filter"]'
    )!
    filter.focus()
    filter.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    )
    const options = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
    await vi.waitFor(() => expect(options()).toHaveLength(7))
    const rejected = options().find((el) =>
      el.textContent?.includes("statuses.rejected")
    )!
    rejected.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    )
    await vi.waitFor(() =>
      expect(filter.textContent).toContain("statuses.rejected")
    )
    expect(mocks.prepare).not.toHaveBeenCalled()
    button("preview_cleanup").click()
    await vi.waitFor(() =>
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "ai", status: "rejected" }),
        expect.anything()
      )
    )
    expect(mocks.step).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

const toolbar = () =>
  root.querySelectorAll<HTMLButtonElement>(".cleanup > div:first-child button")
const checks = () =>
  root.querySelectorAll<HTMLInputElement>(".category input[type=checkbox]")

it("previews only ready selections even if AI statistics arrive while the drawer is open", async () => {
  await vi.waitFor(() => expect(toolbar()[0].disabled).toBe(false))
  checks()[0].click()
  await nextTick()
  let finish!: () => void
  const slow = new Promise<void>((resolve) => {
    finish = resolve
  })
  mocks.stats.mockImplementation(async (kind: string) => {
    if (kind === "ai") await slow
    return { count: 2, bytes: 10 }
  })
  toolbar()[0].click()
  await nextTick()
  expect(toolbar()[1].disabled).toBe(true)
  await vi.waitFor(() => expect(toolbar()[1].disabled).toBe(false))
  expect(checks()[6].disabled).toBe(true)
  expect(checks()[0].checked).toBe(true)
  toolbar()[1].click()
  await nextTick()
  finish()
  await vi.waitFor(() => expect(checks()[6].disabled).toBe(false))
  button("preview_cleanup").click()
  await vi.waitFor(() => expect(button("confirm_cleanup")).toBeTruthy())
  expect(mocks.prepare.mock.calls.map(([criteria]) => criteria.kind)).toEqual([
    "history",
    "mock",
    "automation",
    "load",
    "capture",
  ])
  expect(mocks.step).not.toHaveBeenCalled()
})

it("allows select all and refreshes a completed cleanup while another category is pending", async () => {
  await vi.waitFor(() => expect(toolbar()[0].disabled).toBe(false))
  let finish!: () => void
  const slow = new Promise<void>((resolve) => {
    finish = resolve
  })
  mocks.stats.mockImplementation(async (kind: string) => {
    if (kind === "ai") await slow
    return { count: 3, bytes: 10 }
  })
  toolbar()[0].click()
  await vi.waitFor(() => expect(checks()[6].disabled).toBe(true))
  await vi.waitFor(() => expect(checks()[0].disabled).toBe(false))
  checks()[0].click()
  await nextTick()
  expect(checks()[6].checked).toBe(false)
  expect(toolbar()[1].disabled).toBe(false)
  checks()[0].click()
  await nextTick()
  expect(toolbar()[1].disabled).toBe(true)
  checks()[1].click()
  await nextTick()
  toolbar()[1].click()
  await nextTick()
  button("preview_cleanup").click()
  await vi.waitFor(() => expect(button("confirm_cleanup")).toBeTruthy())
  mocks.stats.mockClear()
  button("confirm_cleanup").click()
  await vi.waitFor(() => expect(mocks.stats).toHaveBeenCalledTimes(1))
  expect(mocks.stats).toHaveBeenCalledWith("history", expect.anything())
  expect(checks()[6].disabled).toBe(true)
  finish()
  await vi.waitFor(() => expect(checks()[0].indeterminate).toBe(true))
  expect(checks()[6].checked).toBe(false)
})

it("手动清理只选附件时不清正文，不把指定接口传给其他类别", async () => {
  await vi.waitFor(() => expect(toolbar()[0].disabled).toBe(false))
  checks()[1].click()
  await nextTick()
  checks()[2].click()
  await nextTick()
  toolbar()[1].click()
  await nextTick()
  expect(dialog().querySelector('[aria-label="retention.scope"]')).toBeNull()
  expect(dialog().querySelector("input[type=search]")).toBeNull()
  const part = (key: string) =>
    dialog().querySelector<HTMLInputElement>('[data-content="' + key + '"]')!
  expect(part("body").disabled).toBe(true)
  part("record").click()
  await nextTick()
  part("body").click()
  await nextTick()
  part("attachments").click()
  await nextTick()
  expect(button("preview_cleanup").disabled).toBe(true)
  part("attachments").click()
  const limit = dialog().querySelector<HTMLInputElement>(
    "[data-limit-requests]"
  )!
  limit.click()
  await nextTick()
  expect(button("preview_cleanup").disabled).toBe(true)
  limit.click()
  await nextTick()
  button("preview_cleanup").click()
  await vi.waitFor(() => expect(mocks.prepare).toHaveBeenCalledTimes(2))
  const [first, second] = mocks.prepare.mock.calls.map(([criteria]) => criteria)
  expect(first.kind).toBe("history")
  expect(first.rule.content).toEqual({
    record: false,
    body: false,
    attachments: true,
  })
  expect(second.kind).toBe("mock")
  expect(second.rule.content).toBeUndefined()
  expect(second.requestIds).toBeUndefined()
  expect(mocks.step).not.toHaveBeenCalled()
})
