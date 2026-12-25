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
  vi.unstubAllGlobals()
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
  url: "https://example.test/view/slug",
  requestCount: 2,
  options: { shareHistory: false, channelIDs: [] },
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
    (item) => item.textContent?.trim() === label
  )!
}

function checkbox(label: string) {
  const input = Array.from(el!.querySelectorAll("label"))
    .find((item) => item.textContent?.includes(label))
    ?.querySelector("input")
  if (!input) throw new Error(`Missing checkbox: ${label}`)
  return input
}

describe("documentation publication", () => {
  it("selects across collections, copies the main link and confirms deletion", async () => {
    let options = entry.options
    mocks.api.mockImplementation(async (path, body) => {
      if (path === "publications") return body ? details : []
      if (path === "site-settings") return { siteURL: "https://example.test" }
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
                : "<<TS_BASE>>",
            })),
          },
        ]
      if (path === "publications/publication")
        return {
          ...details,
          options,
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
      if (path === "publications/publication/options") {
        options = body
        return options
      }
      if (path === "publications/publication/refresh")
        return { revision: 2, changed: true }
      if (path === "publications/publication/unpublish") return true
      throw new Error(`Unexpected API path ${path}`)
    })
    el = document.createElement("div")
    document.body.appendChild(el)
    app = createApp(DocumentationPublications)
    const Button = defineComponent({
      props: { label: { type: String, default: "" }, loading: Boolean },
      setup: (props) => () => h("button", props.label),
    })
    app.component("HoppButtonSecondary", Button)
    app.component("HoppButtonPrimary", Button)
    app.component("HoppSmartSpinner", () => null)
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
      "site-settings",
    ])
    const address = el.querySelector<HTMLInputElement>("#publication-slug")!
    address.value = "a.json"
    address.dispatchEvent(new Event("input"))
    await nextTick()
    expect(address.getAttribute("aria-invalid")).toBe("true")
    address.value = "slug"
    address.dispatchEvent(new Event("input"))
    await nextTick()
    expect(el.textContent).toContain("https://example.test/view/slug.json")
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

    await vi.waitFor(() => expect(el!.querySelector("input[placeholder='<<TS_BASE>>']")).not.toBeNull())
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    const environment = el.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="documentation.publish.environment"]')!
    expect(environment.textContent).toContain("environment.no_environment")
    environment.focus()
    environment.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    await vi.waitFor(() => expect(document.querySelector('[role="option"][data-state="checked"]')?.textContent).toContain("environment.no_environment"))
    const staging = Array.from(document.querySelectorAll('[role="option"]')).find(option => option.textContent?.includes("Staging"))!
    staging.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    await vi.waitFor(() => expect(el!.querySelector("input[placeholder='https://active.example.test']")).not.toBeNull())
    const variable = el.querySelector<HTMLInputElement>("input[placeholder='https://active.example.test']")!
    expect(variable.value).toBe("")
    expect(el.textContent).not.toContain("draft.preview")
    variable.value = "https://override.example.test"
    variable.dispatchEvent(new Event("input"))
    await nextTick()
    button("documentation.publish.button").click()
    await flush()
    expect(mocks.api).toHaveBeenCalledWith("publications", {
      slug: "slug",
      environmentID: "env-1",
      variableSettings: [{ key: "TS_BASE", value: "https://override.example.test" }],
      title: "Workspace",
      requestIDs: ["keep", "single"],
    })
    const copyButtons = Array.from(el.querySelectorAll("button")).filter(
      (item) => item.textContent === "action.copy_link"
    )
    expect(copyButtons).toHaveLength(1)
    copyButtons[0].click()
    expect(mocks.copy).toHaveBeenLastCalledWith(entry.url)
    button("复制 JSON 链接").click()
    expect(mocks.copy).toHaveBeenLastCalledWith(entry.url + ".json")
    expect(el.querySelector("li a[download]")).toBeNull()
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
    expect(el.textContent).not.toContain("draft.preview")
    expect(checkbox("Workspace").indeterminate).toBe(true)
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Another collection"]'
    )!.click()
    await flush()
    expect(checkbox("Standalone").checked).toBe(true)
    await vi.waitFor(() => expect(button("action.save").disabled).toBe(false))
    button("action.save").click()
    await flush()
    expect(mocks.api).toHaveBeenCalledWith("publications/publication", {
      environmentID: "env-1",
      variableSettings: [],
      title: "Workspace",
      requestIDs: ["keep", "single"],
    })

    mocks.api.mockClear()
    expect(button("分享与通知")).toBeUndefined()
    button("workbench_publications.settings").click()
    await flush()
    expect(button("分享与通知")).toBeUndefined()
    expect(el.querySelectorAll('[role="dialog"] [role="switch"]')).toHaveLength(
      2
    )
    expect(el.textContent).not.toMatch(
      /历史版本包含后来移除|仅在内容变化时发送摘要/
    )
    expect(checkbox("Workspace").indeterminate).toBe(true)
    const access = el.querySelector<HTMLButtonElement>(
      '[role="dialog"] [role="switch"]'
    )!
    expect(access.getAttribute("aria-checked")).toBe("false")
    access.click()
    await nextTick()
    await vi.waitFor(() => expect(button("action.save").disabled).toBe(false))
    button("action.save").click()
    await flush()
    expect(mocks.api.mock.calls.filter(([path]) => path.endsWith("/options"))).toEqual([
      [
        "publications/publication/options",
        { shareHistory: true, channelIDs: [] },
      ],
    ])
    expect(el.querySelector('[role="dialog"]')).toBeNull()
    button("workbench_publications.settings").click()
    await flush()
    const sharing = el.querySelector<HTMLButtonElement>(
      '[role="dialog"] [role="switch"]'
    )!
    expect(sharing.getAttribute("aria-checked")).toBe("true")
    sharing.click()
    checkbox("Another collection").click()
    await nextTick()
    mocks.api.mockClear()
    await vi.waitFor(() => expect(button("action.save").disabled).toBe(false))
    button("action.save").click()
    await flush()
    expect(mocks.api).toHaveBeenCalledWith("publications/publication", {
      environmentID: "env-1",
      variableSettings: [],
      title: "Workspace",
      requestIDs: ["keep"],
      options: { shareHistory: false, channelIDs: [] },
    })
    expect(
      mocks.api.mock.calls.some(([path]) => path.endsWith("/options"))
    ).toBe(false)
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
