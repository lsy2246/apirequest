import { afterEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, reactive, type App } from "vue"
import RequestOptions from "../RequestOptions.vue"
import { getDefaultRESTRequest } from "~/helpers/rest/default"

const scripts = vi.hoisted(() => ({
  ready: new Map<string, () => void>(),
  mounts: new Map<string, number>(),
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/helpers/actions", () => ({ defineActionHandler: vi.fn() }))
vi.mock("../Body.vue", () => ({ __esModule: true, default: { template: "<div>body content</div>" } }))
vi.mock("../Headers.vue", () => ({ __esModule: true, default: { template: "<div>headers content</div>" } }))
vi.mock("../RequestVariables.vue", () => ({ __esModule: true, default: { template: "<div>variables content</div>" } }))
vi.mock("../PreRequestScript.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { __esModule: true, default: defineComponent({
    emits: ["ready"],
    setup(_, { emit }) {
      scripts.mounts.set("pre", (scripts.mounts.get("pre") ?? 0) + 1)
      scripts.ready.set("pre", () => emit("ready"))
      return () => h("textarea", { "data-script": "pre" })
    },
  }) }
})
vi.mock("../Tests.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { __esModule: true, default: defineComponent({
    emits: ["ready"],
    setup(_, { emit }) {
      scripts.mounts.set("post", (scripts.mounts.get("post") ?? 0) + 1)
      scripts.ready.set("post", () => emit("ready"))
      return () => h("textarea", { "data-script": "post" })
    },
  }) }
})

let app: App | undefined
afterEach(() => {
  app?.unmount()
  scripts.ready.clear()
  scripts.mounts.clear()
})

async function mountOptions(environment?: { name: string }) {
  const target = document.createElement("div")
  const request = getDefaultRESTRequest()
  const doc = { type: "request", request, isDirty: false }
  app = createApp(RequestOptions, {
    modelValue: request, optionTab: "bodyParams",
    variableEnvironment: environment && reactive({
      document: doc,
      get name() { return environment.name },
    }),
  })
  app.component("EnvironmentsSelector", {
    props: ["requestDocument"],
    template: '<div data-environment>{{requestDocument.request.name}}</div>',
  })
  app.component("HoppSmartTabs", defineComponent({
    props: ["modelValue", "renderInactiveTabs"],
    emits: ["update:modelValue"],
    setup(props, { emit, slots }) {
      return () => h("div", { "data-active": props.modelValue }, [
        ...["params", "bodyParams", "preRequestScript", "tests", "requestVariables"].map(id =>
          h("button", { "data-tab": id, onClick: () => emit("update:modelValue", id) }, id)),
        slots.default?.(),
      ])
    },
  }))
  app.component("HoppSmartTab", {
    props: ["label", "id"],
    template: '<section><span :data-label="id">{{label}}</span><slot/></section>',
  })
  app.component("HttpParameters", { template: "<div>parameters content</div>" })
  app.mount(target)
  await vi.dynamicImportSettled()
  await nextTick()
  const click = async (id: string) => {
    target.querySelector<HTMLButtonElement>(`[data-tab="${id}"]`)!.click()
    await vi.dynamicImportSettled()
    await nextTick()
  }
  return { target, click, active: () => target.firstElementChild?.getAttribute("data-active") }
}

it("places environment selection inside Variables and shows only an explicit override on the tab", async () => {
  const environment = reactive({ name: "" })
  const { click, target } = await mountOptions(environment)
  const label = () => target.querySelector('[data-label="requestVariables"]')?.textContent
  expect(label()).toBe("tab.variables")
  expect(target.querySelector("[data-environment]")).toBeNull()
  await click("requestVariables")
  expect(target.querySelector("[data-environment]")).not.toBeNull()
  expect(target.textContent).toContain("variables content")
  environment.name = "Sandbox"
  await nextTick()
  expect(label()).toBe("tab.variables · Sandbox")
  environment.name = ""
  await nextTick()
  expect(label()).toBe("tab.variables")
})

it("keeps the current panel until the requested script editor is ready", async () => {
  const { click, active } = await mountOptions()
  expect(active()).toBe("bodyParams")
  await click("preRequestScript")
  expect(active()).toBe("bodyParams")
  scripts.ready.get("pre")!()
  await nextTick()
  expect(active()).toBe("preRequestScript")
})

it("ignores a late editor readiness event after the user selects another panel", async () => {
  const { target, click, active } = await mountOptions()
  await click("preRequestScript")
  await click("tests")
  scripts.ready.get("post")!()
  await nextTick()
  expect(active()).toBe("tests")
  scripts.ready.get("pre")!()
  await nextTick()
  expect(active()).toBe("tests")
  const editor = target.querySelector<HTMLTextAreaElement>('[data-script="pre"]')!
  editor.value = "draft and cursor stay in the existing editor"
  await click("preRequestScript")
  await click("params")
  await click("preRequestScript")
  expect(active()).toBe("preRequestScript")
  expect(target.querySelector('[data-script="pre"]')).toBe(editor)
  expect(editor.value).toBe("draft and cursor stay in the existing editor")
  expect(scripts.mounts.get("pre")).toBe(1)
})
