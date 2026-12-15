import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, h, nextTick, ref, type App } from "vue"
import { invokeAction } from "~/helpers/actions"
import RequestModes, { type RequestMode } from "../RequestModes.vue"
vi.mock("~/helpers/actions", () => ({ invokeAction: vi.fn() }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/documentationVisibility", () => ({
  useDocumentationVisibility: () => ({
    isDocumentationVisible: { value: true },
  }),
}))
let app: App
let target: HTMLElement
afterEach(() => {
  app?.unmount()
  target?.remove()
})
it("keeps a single save action outside the tabs in every request mode", async () => {
  const mode = ref<RequestMode>("debug")
  target = document.createElement("div")
  app = createApp({
    setup: () => () =>
      h(RequestModes, { modelValue: mode.value, idPrefix: "request-1" }),
  })
  app.mount(target)
  const save = target.querySelector<HTMLButtonElement>("button:not([role])")!
  expect(save.closest('[role="tablist"]')).toBeNull()
  for (const value of [
    "debug",
    "design",
    "cases",
    "load",
    "settings",
  ] as const) {
    mode.value = value
    await nextTick()
    expect(target.querySelectorAll("button:not([role])")).toHaveLength(1)
    expect(save.textContent?.trim()).toBe("action.save")
    save.click()
  }
  expect(vi.mocked(invokeAction).mock.calls).toEqual(
    Array(5).fill(["request-response.save"])
  )
})

describe("request mode keyboard navigation", () => {
  it("activates adjacent and boundary tabs with one tab stop", async () => {
    const mode = ref("debug")
    target = document.createElement("div")
    document.body.append(target)
    app = createApp({
      setup: () => () =>
        h(RequestModes, {
          modelValue: mode.value as "debug",
          idPrefix: "request-1",
          "onUpdate:modelValue": (value: string) => {
            mode.value = value
          },
        }),
    })
    app.mount(target)
    const tabs = Array.from(
      target.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    )
    tabs[0].focus()
    const press = async (key: string) => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      )
      await nextTick()
      expect(tabs.filter((tab) => tab.tabIndex === 0)).toHaveLength(1)
      expect(document.activeElement?.getAttribute("aria-selected")).toBe("true")
      expect(document.activeElement?.getAttribute("aria-controls")).toBe(
        "request-1-panel"
      )
    }
    await press("ArrowRight")
    expect(mode.value).toBe("design")
    await press("End")
    expect(mode.value).toBe("settings")
    await press("ArrowRight")
    expect(mode.value).toBe("debug")
    await press("ArrowLeft")
    expect(mode.value).toBe("settings")
    await press("Home")
    expect(mode.value).toBe("debug")
  })
})
