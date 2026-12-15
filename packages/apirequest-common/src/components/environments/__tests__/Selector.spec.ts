import { createApp, h, nextTick, reactive } from "vue"
import { expect, it, vi } from "vitest"
import { getDefaultRESTRequest } from "@apirequest/data"
import {
  chooseDebugEnvironment,
  debugEnvironmentID,
} from "~/helpers/request-environment"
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

it("keeps global selection available independently of request debug and design choices", async () => {
  const doc = reactive({
    type: "request" as const,
    request: getDefaultRESTRequest(),
    isDirty: false,
    requestModePreference: "debug" as "debug" | "design",
  })
  const app = createApp({
    render: () =>
      h("div", [h(Selector), h(Selector, { requestDocument: doc })]),
  })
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
  const [global, local] = Array.from(el.firstElementChild!.children)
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
    expect(local.querySelector("button[aria-haspopup]")?.textContent).toContain(
      "workbench.debug_environment"
    )
    expect(title(global)).toBe("workbench.global_environment · Sandbox")
    expect(title(local)).toContain("workbench.follow_global Sandbox")
    expect(debugEnvironmentID(doc.request)).toBeUndefined()
    await choose(local, "Production")
    expect(title(global)).toContain("Sandbox")
    expect(debugEnvironmentID(doc.request)).toBe("two")
    expect(title(local)).toBe("workbench.debug_environment · Production")
    doc.requestModePreference = "design"
    await nextTick()
    await choose(local, "Sandbox")
    await choose(global, "Production")
    expect(title(global)).toContain("Production")
    expect(title(local)).toBe("workbench.design_environment · Sandbox")
    expect(doc.request.designEnvironmentID).toBe("one")
    doc.requestModePreference = "debug"
    await nextTick()
    await choose(global, "environment.no_environment")
    expect(title(local)).toBe("workbench.debug_environment · Production")
    await choose(local, "workbench.follow_global environment.no_environment")
    expect(title(local)).toContain(
      "workbench.follow_global environment.no_environment"
    )
    expect(debugEnvironmentID(doc.request)).toBeUndefined()
    await choose(global, "Sandbox")
    expect(title(local)).toContain("workbench.follow_global Sandbox")
    await choose(local, "environment.no_environment")
    expect(debugEnvironmentID(doc.request)).toBe("")
    expect(title(local)).toBe(
      "workbench.debug_environment · environment.no_environment"
    )
    await choose(global, "Production")
    expect(title(local)).toBe(
      "workbench.debug_environment · environment.no_environment"
    )
    expect(doc.request.designEnvironmentID).toBe("one")
  } finally {
    chooseDebugEnvironment(doc.request)
    app.unmount()
  }
})
