import { afterEach, expect, it, vi } from "vitest"
import { createApp, type App } from "vue"
import HeadersRenderer from "../HeadersRenderer.vue"

const mocks = vi.hoisted(() => ({ copy: vi.fn(async () => true) }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/clipboard", () => ({ useClipboard: () => mocks }))

let app: App | undefined

afterEach(() => app?.unmount())

it("copies duplicate response headers as separate lines in their original order", async () => {
  const target = document.createElement("div")
  app = createApp(HeadersRenderer, {
    modelValue: [
      { key: "Content-Type", value: "application/json" },
      { key: "Set-Cookie", value: "a=1" },
      { key: "Set-Cookie", value: "b=2" },
    ],
    isEditable: false,
  })
  app.directive("tippy", {})
  app.component("HoppButtonSecondary", { template: "<button />" })
  app.component("LensesHeadersRendererEntry", { template: "<div />" })
  app.mount(target)

  target.querySelector("button")!.click()

  expect(mocks.copy).toHaveBeenCalledWith("Content-Type: application/json\nSet-Cookie: a=1\nSet-Cookie: b=2")
})
