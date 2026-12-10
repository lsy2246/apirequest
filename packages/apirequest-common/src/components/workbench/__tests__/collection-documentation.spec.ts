/* eslint-disable vue/one-component-per-file */
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue"
import DocumentationPublications from "../DocumentationPublications.vue"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  copy: vi.fn(),
}))
vi.mock("~/helpers/workbench-mcp", () => ({ workbenchMcpAPI: mocks.api }))
vi.mock("~/composables/clipboard", () => ({
  useClipboard: () => ({ copy: mocks.copy }),
}))
vi.mock("~/composables/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}))
vi.mock("~/platform", () => ({ platform: { localDesktop: false } }))
vi.mock("~/newstore/environments", async () => {
  const { of } = await import("rxjs")
  return { environments$: of([{ id: "env-1", name: "Staging" }]) }
})
vi.mock("~/composables/documentationVisibility", () => ({
  useDocumentationVisibility: () => ({ isDocumentationVisible: ref(true) }),
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))

let app: App | undefined
let el: HTMLElement | undefined
afterEach(() => {
  app?.unmount()
  el?.remove()
  vi.resetAllMocks()
})

const root = {
  id: "root",
  name: "Workspace",
  requests: [],
  folders: [
    {
      id: "second",
      name: "Second",
      requests: [],
      folders: [
        {
          id: "third",
          name: "Third",
          folders: [],
          requests: [
            { id: "keep", name: "Include", method: "GET" },
            { id: "omit", name: "Exclude", method: "POST" },
          ],
        },
      ],
    },
  ],
}
const other = {
  id: "other",
  name: "Another collection",
  requests: [{ id: "single", name: "Standalone", method: "GET" }],
  folders: [],
}
const catalog = {
  id: "publication-root",
  name: "",
  folders: [root, other],
  requests: [],
}
const entry = {
  id: "publication",
  title: "Workspace",
  url: "https://example.test/view/slug/current",
  requestCount: 2,
}
const details = {
  ...entry,
  requests: [
    {
      ...root.folders[0].folders[0].requests[0],
      path: ["Workspace", "Second", "Third"],
    },
    { ...other.requests[0], path: ["Another collection"] },
  ],
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function button(label: string) {
  return Array.from(el!.querySelectorAll("button")).find(
    (item) => item.textContent === label
  )!
}

function checkbox(label: string) {
  return Array.from(el!.querySelectorAll("label"))
    .find((item) => item.textContent?.includes(label))
    ?.querySelector("input")!
}

describe("documentation publication", () => {
  it("selects across collections, copies the main link and confirms deletion", async () => {
    mocks.api.mockImplementation(async (path, body) => {
      if (path === "publications") return body ? details : []
      if (path === "publications/scope") return catalog
      if (path === "publications/variables")
        return [
          {
            key: "TS_BASE",
            secret: false,
            uses: ["keep", "single"].map((id) => ({
              id,
              value: body.environmentID
                ? "https://active.example.test"
                : "https://global.example.test",
            })),
          },
        ]
      if (path === "publications/publication")
        return {
          ...details,
          environmentID: "env-1",
          environmentName: "Staging",
          variables: [
            {
              key: "TS_BASE",
              secret: false,
              uses: [
                { id: "keep", value: "https://active.example.test" },
                { id: "single", value: "https://active.example.test" },
              ],
            },
            { key: "API_KEY", secret: true, uses: [{ id: "keep" }] },
          ],
        }
      if (path === "publications/publication/refresh") return true
      if (path === "publications/publication/unpublish") return true
      throw new Error(`Unexpected API path ${path}`)
    })
    el = document.createElement("div")
    document.body.appendChild(el)
    app = createApp(DocumentationPublications)
    const Button = defineComponent({
      props: { label: String, loading: Boolean },
      setup: (props) => () => h("button", props.label),
    })
    app.component("HoppButtonSecondary", Button)
    app.component("HoppButtonPrimary", Button)
    app.component("HoppSmartSpinner", () => null)
    app.component(
      "WorkbenchSelect",
      defineComponent({
        props: ["modelValue", "options", "label"],
        emits: ["update:modelValue"],
        setup:
          (props, { emit }) =>
          () =>
            h(
              "select",
              {
                "aria-label": props.label,
                value: props.modelValue,
                onChange: (event: Event) =>
                  emit(
                    "update:modelValue",
                    (event.target as HTMLSelectElement).value
                  ),
              },
              props.options.map(
                ({ value, label }: { value: string; label: string }) =>
                  h("option", { value }, label)
              )
            ),
      })
    )
    app.component(
      "HoppSmartModal",
      defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            h("div", { role: "dialog" }, [
              ...(slots.body?.() ?? []),
              ...(slots.footer?.() ?? []),
            ]),
      })
    )
    app.mount(el)
    await flush()
    expect(mocks.api.mock.calls.map(([path]) => path)).toEqual([
      "publications",
      "publications/scope",
    ])
    expect(el.textContent).not.toContain("workbench.new_curl")

    button("workbench_publications.new").click()
    await flush()
    expect(mocks.api.mock.calls.map(([path]) => path)).toEqual([
      "publications",
      "publications/scope",
    ])
    const title = el.querySelector<HTMLInputElement>(
      '[role="dialog"] input[type="text"], [role="dialog"] input:not([type])'
    )!
    title.value = "Workspace"
    title.dispatchEvent(new Event("input"))
    const selectAll = checkbox("workbench_publications.select_all")
    expect(selectAll.closest("ul")).toBeNull()
    selectAll.click()
    await nextTick()
    expect(checkbox("Workspace").checked).toBe(true)
    expect(checkbox("Another collection").checked).toBe(true)
    selectAll.click()
    await nextTick()
    expect(checkbox("Workspace").checked).toBe(false)
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Workspace"]'
    )!.click()
    await flush()
    checkbox("Second").click()
    el.querySelector<HTMLButtonElement>('button[aria-label="Second"]')!.click()
    await flush()
    el.querySelector<HTMLButtonElement>('button[aria-label="Third"]')!.click()
    await flush()
    expect(checkbox("Include").checked).toBe(true)
    expect(checkbox("Exclude").checked).toBe(true)
    checkbox("Exclude").click()
    await nextTick()
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Another collection"]'
    )!.click()
    await flush()
    checkbox("Standalone").click()
    await flush()
    expect(checkbox("Third").indeterminate).toBe(true)
    expect(checkbox("Second").indeterminate).toBe(true)
    expect(selectAll.indeterminate).toBe(true)

    const environment = () =>
      el!.querySelector<HTMLSelectElement>(
        'select[aria-label="documentation.publish.environment"]'
      )!
    expect(environment().value).toBe("")
    expect(environment().options[0].textContent).toBe(
      "environment.no_environment"
    )
    environment().value = "env-1"
    environment().dispatchEvent(new Event("change"))
    const variableInput = () =>
      el!.querySelector<HTMLInputElement>(
        'input[aria-label="workbench_publications.variable_override"]'
      )!
    await vi.waitFor(() =>
      expect(variableInput()?.matches(":disabled")).toBe(false)
    )
    expect(variableInput().closest("label")).toBeNull()
    expect(variableInput().value).toBe("")
    expect(variableInput().placeholder).toBe("https://active.example.test")
    variableInput().value = "https://docs.example.test"
    variableInput().dispatchEvent(new Event("input"))
    button("documentation.publish.button").click()
    await flush()
    expect(mocks.api).toHaveBeenCalledWith("publications", {
      title: "Workspace",
      requestIDs: ["keep", "single"],
      environmentID: "env-1",
      variableSettings: [
        { key: "TS_BASE", value: "https://docs.example.test" },
      ],
    })
    const copyButtons = [...el.querySelectorAll("button")].filter(
      (item) => item.textContent === "action.copy_link"
    )
    expect(copyButtons).toHaveLength(1)
    copyButtons[0].click()
    expect(mocks.copy).toHaveBeenLastCalledWith(entry.url)
    expect(el.querySelector("li a")?.getAttribute("href")).toBe(entry.url)

    const refresh = button("workbench_publications.refresh_snapshot")
    refresh.click()
    refresh.click()
    await flush()
    expect(
      mocks.api.mock.calls.filter(([path]) => path.endsWith("/refresh"))
    ).toEqual([["publications/publication/refresh", {}]])
    expect(el.querySelector('[role="dialog"]')).toBeNull()
    expect(el.querySelector("li a")?.getAttribute("href")).toBe(entry.url)
    expect(
      mocks.api.mock.calls.filter(
        ([path, body]) => path === "publications/publication" && !body
      )
    ).toHaveLength(2)

    mocks.api.mockClear()
    button("workbench_publications.settings").click()
    await flush()
    expect(environment().value).toBe("env-1")
    expect(variableInput().matches(":disabled")).toBe(false)
    expect(variableInput().value).toBe("")
    expect(variableInput().placeholder).toBe("https://active.example.test")
    el.querySelector<HTMLButtonElement>(
      '[aria-label="workbench_publications.variable_uses"]'
    )!.click()
    await nextTick()
    const perRequestInput = Array.from(el.querySelectorAll("label"))
      .find((item) =>
        item.textContent?.includes("Workspace / Second / Third / Include")
      )
      ?.querySelector<HTMLInputElement>("input")!
    expect(perRequestInput.value).toBe("")
    expect(perRequestInput.placeholder).toBe("https://active.example.test")
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(mocks.api).not.toHaveBeenCalled()
    environment().value = ""
    environment().dispatchEvent(new Event("change"))
    expect(checkbox("Workspace").indeterminate).toBe(true)
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Another collection"]'
    )!.click()
    await flush()
    expect(checkbox("Standalone").checked).toBe(true)
    await vi.waitFor(() =>
      expect(variableInput()?.matches(":disabled")).toBe(false)
    )
    expect(variableInput().placeholder).toBe("https://global.example.test")
    expect(perRequestInput.placeholder).toBe("https://global.example.test")
    button("action.save").click()
    await flush()
    expect(mocks.api).toHaveBeenCalledWith("publications/publication", {
      title: "Workspace",
      requestIDs: ["keep", "single"],
      environmentID: null,
      variableSettings: [],
    })

    button("action.delete").click()
    await nextTick()
    expect(el.querySelector('[role="dialog"]')?.textContent).toContain(
      entry.url
    )
    expect(mocks.api).not.toHaveBeenCalledWith(
      "publications/publication/unpublish",
      {}
    )
    button("action.cancel").click()
    await nextTick()
    expect(el.querySelector('[role="dialog"]')).toBeNull()
    button("action.delete").click()
    await nextTick()
    el.querySelector<HTMLButtonElement>(
      '[role="dialog"] button:last-child'
    )!.click()
    await flush()
    expect(mocks.api).toHaveBeenCalledWith(
      "publications/publication/unpublish",
      {}
    )
    expect(el.textContent).toContain("workbench_publications.empty")
  })
})
