import { afterEach, expect, it, vi } from "vitest"
import { createApp, nextTick, type App } from "vue"
import LoadingRows from "../LoadingRows.vue"

vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
let app: App | undefined
afterEach(() => { app?.unmount(); app = undefined; vi.useRealTimers() })

it("keeps the same static rows visible throughout loading", async () => {
  vi.useFakeTimers()
  const target = document.createElement("div")
  app = createApp(LoadingRows, { kind: "automation" })
  app.mount(target)
  const rows = target.querySelector('[data-testid="loading-rows"]')!
  expect(target.querySelector('[aria-busy="true"]')).toBeTruthy()
  expect(rows.children).toHaveLength(4)
  expect(rows.classList.contains("invisible")).toBe(false)
  await vi.advanceTimersByTimeAsync(150)
  await nextTick()
  expect(rows.classList.contains("invisible")).toBe(false)
  expect(target.querySelector(".workbench-state-loading")).toBeNull()
})

it("shows the placeholder immediately when the next loading stage mounts", () => {
  vi.useFakeTimers()
  app = createApp(LoadingRows)
  app.mount(document.createElement("div"))
  app.unmount()
  const target = document.createElement("div")
  app = createApp(LoadingRows)
  app.mount(target)
  expect(target.querySelector('[data-testid="loading-rows"]')?.classList.contains("invisible")).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
