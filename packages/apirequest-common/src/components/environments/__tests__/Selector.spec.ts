import { createApp, h, nextTick } from "vue"
import { expect, it, vi } from "vitest"
import Selector from "../Selector.vue"

vi.mock("~/newstore/environments", async () => {
  const { BehaviorSubject } = await import("rxjs")
  const index = new BehaviorSubject({ type: "NO_ENV_SELECTED" })
  return {
    environments$: new BehaviorSubject([
      { id: "one", name: "Sandbox", variables: [] },
      { id: "two", name: "Production", variables: [] },
    ]),
    globalEnv$: new BehaviorSubject({ variables: [] }),
    selectedEnvironmentIndex$: index,
    setSelectedEnvironmentIndex: (value: { type: string }) => index.next(value),
  }
})
vi.mock("~/composables/i18n", () => ({
  useI18n: () => (key: string, args?: { name: string }) =>
    args ? key + " " + args.name : key,
}))
vi.mock("~/composables/theming", () => ({
  useColorMode: () => ({ value: "light" }),
}))
vi.mock("~/helpers/actions", () => ({ invokeAction: vi.fn() }))
vi.mock("dioc/vue", () => ({
  useService: () => ({ currentWorkspace: { value: { type: "personal" } } }),
}))
vi.mock("~/services/current-environment-value.service", () => ({
  CurrentValueService: class {},
}))
vi.mock("~/services/secret-environment.service", () => ({
  SecretEnvironmentService: class {},
}))
vi.mock("~/services/workspace.service", () => ({ WorkspaceService: class {} }))

it("右上角切换工作区环境，无需逐个接口选择", async () => {
  const app = createApp({ render: () => h("div", [h(Selector)]) })
  app.directive("tippy", {})
  app.component("tippy", {
    template: '<div><slot/><slot name="content" :hide="() => {}"/></div>',
  })
  for (const name of ["HoppSmartTabs", "HoppSmartTab"])
    app.component(name, { template: "<div><slot/></div>" })
  for (const name of [
    "HoppSmartSelectWrapper",
    "HoppButtonSecondary",
    "SmartEnvInput",
    "HoppSmartPlaceholder",
    "IconLucideSearch",
  ])
    app.component(name, () => null)
  app.component("HoppSmartItem", {
    props: ["label"],
    template: "<button>{{label}}</button>",
  })
  const el = document.createElement("div")
  app.mount(el)
  const [global] = Array.from(el.firstElementChild!.children)
  const title = (root: Element) =>
    root.querySelector("button[aria-haspopup]")?.getAttribute("title")
  const choose = async (root: Element, label: string) => {
    Array.from(root.querySelectorAll("button"))
      .find((b) => b.textContent === label)!
      .click()
    await nextTick()
  }
  try {
    await choose(global, "Sandbox")
    expect(
      global.querySelector("button[aria-haspopup]")?.textContent?.trim()
    ).toBe("Sandbox")
    expect(title(global)).toBe("workbench.global_environment · Sandbox")
    await choose(global, "Production")
    expect(title(global)).toBe("workbench.global_environment · Production")
    await choose(global, "environment.no_environment")
    expect(title(global)).toBe("workbench.global_environment · environment.no_environment")
  } finally {
    app.unmount()
  }
})
