import { afterEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, KeepAlive, nextTick, ref, type App } from "vue"
import { defineActionHandler, invokeAction } from "../actions"
let app: App | undefined
afterEach(() => app?.unmount())
it("unbinds hidden page actions and restores one handler when the page returns", async () => {
  const visible = ref(true), enabled = ref(true)
  const handler = vi.fn()
  const page = defineComponent({ setup() {
    defineActionHandler("tab.open-new", handler, enabled)
    return () => h("div")
  } })
  app = createApp({ setup: () => () => h(KeepAlive, null, { default: () => visible.value ? h(page) : null }) })
  app.mount(document.createElement("div"))
  invokeAction("tab.open-new")
  expect(handler).toHaveBeenCalledTimes(1)
  visible.value = false
  await nextTick()
  invokeAction("tab.open-new")
  expect(handler).toHaveBeenCalledTimes(1)
  enabled.value = false
  visible.value = true
  await nextTick()
  invokeAction("tab.open-new")
  expect(handler).toHaveBeenCalledTimes(1)
  enabled.value = true
  await nextTick()
  invokeAction("tab.open-new")
  expect(handler).toHaveBeenCalledTimes(2)
})
