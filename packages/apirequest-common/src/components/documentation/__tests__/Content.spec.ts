/* eslint-disable vue/one-component-per-file */
import {
  getDefaultRESTRequest,
  makeCollection,
  type HoppCollection,
  type HoppRESTRequest,
} from "@apirequest/data"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, type App } from "vue"
import { createMemoryHistory, createRouter } from "vue-router"
import CollectionStructure from "~/components/collections/documentation/CollectionStructure.vue"
import FolderItem from "~/components/collections/documentation/FolderItem.vue"
import RequestItem from "~/components/collections/documentation/RequestItem.vue"
import DocumentationContent from "../Content.vue"

vi.mock("~/helpers/remote-collections", () => ({
  ensureRemoteFolder: vi.fn(),
  isRemoteFolderLoaded: () => true,
  remoteFolderLoading: new Set(),
  usesLazyRemoteCollections: () => false,
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))

const first = { ...getDefaultRESTRequest(), id: "first", name: "First request" }
const second = {
  ...getDefaultRESTRequest(),
  id: "second",
  name: "Second request",
}
const auth = { authType: "none", authActive: true } as const
const folder = (
  id: string,
  name: string,
  folders: HoppCollection[],
  requests: HoppRESTRequest[]
) =>
  makeCollection({
    id,
    name,
    folders,
    requests,
    auth,
    headers: [],
    variables: [],
    description: null,
    preRequestScript: "",
    testScript: "",
  })
const child = folder("child", "Child folder", [], [first, second])
const parent = folder("parent", "Parent folder", [child], [])
const collection = folder("publication-root", "Public API", [parent], [])
const inheritedProperties = {
  auth: { parentID: "", parentName: "", inheritedAuth: auth },
  headers: [],
  variables: [],
  scripts: [],
}
const allItems = [
  { id: "parent", type: "folder" as const, item: parent, inheritedProperties },
  { id: "child", type: "folder" as const, item: child, inheritedProperties },
  { id: first.id, type: "request" as const, item: first, inheritedProperties },
  {
    id: second.id,
    type: "request" as const,
    item: second,
    inheritedProperties,
  },
]

let publication = 0
let path: string
beforeEach(() => {
  // Each test gets its own persisted directory, including across remounts.
  path = `/view/public-api-${++publication}/current`
})
let app: App | undefined
let target: HTMLElement

function unmount() {
  app?.unmount()
  app = undefined
  target?.remove()
}

afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
})

async function mount(url: string, published = true) {
  target = document.createElement("div")
  document.body.appendChild(target)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/view/:id/:version", component: { render: () => null } }],
  })
  await router.push(url)
  app = createApp(
    defineComponent({
      setup: () => () =>
        h(DocumentationContent, {
          collectionData: collection,
          allItems,
          updateUrlOnSelect: published,
        }),
    })
  )
  app.use(router)
  app.component(
    "CollectionsDocumentationCollectionStructure",
    CollectionStructure
  )
  app.component("CollectionsDocumentationFolderItem", FolderItem)
  app.component("CollectionsDocumentationRequestItem", RequestItem)
  app.component(
    "CollectionsDocumentationCollectionPreview",
    defineComponent({
      props: { collection: { type: Object, required: true } },
      setup: (props) => () => h("h1", props.collection.name),
    })
  )
  app.component(
    "CollectionsDocumentationRequestPreview",
    defineComponent({
      props: { request: { type: Object, required: true } },
      setup: (props) => () => h("h2", props.request.name),
    })
  )
  app.mount(target)
  return router
}

function navigationLabel(name: string) {
  return Array.from(
    target.querySelectorAll("main > div:first-child span")
  ).find((item) => item.textContent?.trim() === name)
}

function clickRow(name: string) {
  const row = navigationLabel(name)?.parentElement
  expect(row).toBeDefined()
  row!.click()
}

function requestPages() {
  return Array.from(target.querySelectorAll("main h2")).map(
    (heading) => heading.textContent
  )
}

describe("published documentation content", () => {
  const tool = (label: string) =>
    target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  async function search(value: string) {
    const input = target.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!
    input.value = value
    input.dispatchEvent(new Event("input", { bubbles: true }))
    await nextTick()
  }
  it("searches the full path, expands matches temporarily and locates a hidden request", async () => {
    const router = await mount(path + "?section=second")
    await search("CHILD folder")
    expect(navigationLabel("Second request")).toBeDefined()
    await search("child folder/First")
    expect(navigationLabel("First request")).toBeDefined()
    expect(navigationLabel("Second request")).toBeUndefined()
    expect(requestPages()).toEqual(["Second request"])
    await search("")
    expect(navigationLabel("Child folder")).toBeUndefined()
    await search("nothing")
    expect(target.textContent).toContain("workbench_publications.no_matches")
    tool("workbench_publications.locate_current").click()
    await vi.waitFor(() =>
      expect(navigationLabel("Second request")).toBeDefined()
    )
    expect(router.currentRoute.value.query.section).toBe("second")
  })
  it("can expand or collapse the entire directory and persist it", async () => {
    await mount(path)
    tool("collection.expand_all").click()
    await nextTick()
    expect(navigationLabel("First request")).toBeDefined()
    unmount()
    await mount(path)
    expect(navigationLabel("Second request")).toBeDefined()
    tool("collection.collapse_all").click()
    await nextTick()
    expect(navigationLabel("Child folder")).toBeUndefined()
    clickRow("Parent folder")
    await nextTick()
    expect(navigationLabel("First request")).toBeUndefined()
  })
  it("selects folders and individual requests, and searches only within the selection", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    await mount(path)
    tool("workbench_publications.filter_requests").click()
    const button = (text: string) =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
      ).find((b) => b.textContent?.includes(text))
    const expand = (name: string) =>
      document.querySelector<HTMLButtonElement>(
        `[role="dialog"] button[aria-label="${name}"]`
      )
    const checkbox = (name: string) =>
      Array.from(
        document.querySelectorAll<HTMLLabelElement>('[role="dialog"] label')
      )
        .find((label) => label.textContent?.includes(name))!
        .querySelector("input")!
    await vi.waitFor(() => expect(expand("Parent folder")).toBeTruthy())
    expect(checkbox("Parent folder").checked).toBe(false)
    checkbox("Parent folder").click()
    expand("Parent folder")!.click()
    await nextTick()
    expand("Child folder")!.click()
    await nextTick()
    expect(checkbox("Second request").checked).toBe(true)
    checkbox("First request").click()
    await nextTick()
    expect(checkbox("Parent folder").indeterminate).toBe(true)
    button("workbench_publications.apply")!.click()
    await nextTick()
    expect(navigationLabel("First request")).toBeUndefined()
    expect(navigationLabel("Second request")).toBeDefined()
    await search("first")
    expect(target.textContent).toContain("workbench_publications.no_matches")
    expect(child.requests).toHaveLength(2)
    await search("")
    expect(navigationLabel("First request")).toBeUndefined()
    tool("workbench_publications.filter_requests").click()
    await vi.waitFor(() =>
      expect(button("workbench_publications.clear_filters")).toBeDefined()
    )
    button("workbench_publications.clear_filters")!.click()
    await nextTick()
    tool("collection.expand_all").click()
    await nextTick()
    expect(navigationLabel("First request")).toBeDefined()
  })
  it("opens the current interface as its own page and supports browser history", async () => {
    const router = await mount(`${path}?section=second`)
    expect(requestPages()).toEqual(["Second request"])
    expect(navigationLabel("Child folder")).toBeUndefined()

    clickRow("Parent folder")
    await nextTick()
    clickRow("Child folder")
    await nextTick()
    clickRow("First request")
    await vi.waitFor(() => expect(requestPages()).toEqual(["First request"]))
    expect(router.currentRoute.value.query.section).toBe("first")

    router.back()
    await vi.waitFor(() => expect(requestPages()).toEqual(["Second request"]))
    expect(navigationLabel("Public API")).toBeUndefined()
    target.querySelector<HTMLButtonElement>("main nav button")!.click()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query.section).toBeUndefined()
    )
    expect(requestPages()).toEqual([])
  })

  it("shows the full path and locates a request inside collapsed folders", async () => {
    const router = await mount(`${path}?section=second`)
    const breadcrumb = target.querySelector("main nav")!
    expect(
      Array.from(breadcrumb.querySelectorAll("li"), (item) =>
        item.textContent?.trim()
      )
    ).toEqual([
      "workbench_publications.overview",
      "Parent folder",
      "Child folder",
      "Second request",
    ])
    expect(navigationLabel("Second request")).toBeUndefined()
    target
      .querySelector<HTMLButtonElement>(
        'button[aria-label="workbench_publications.locate_current"]'
      )!
      .click()
    await nextTick()
    expect(
      navigationLabel("Second request")?.parentElement?.getAttribute(
        "aria-current"
      )
    ).toBe("page")
    expect(router.currentRoute.value.query.section).toBe("second")
    breadcrumb.querySelectorAll("button")[2].click()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query.section).toBe("child")
    )
    expect(
      navigationLabel("Child folder")?.parentElement?.getAttribute(
        "aria-current"
      )
    ).toBe("page")
  })

  it("浏览发布路径只切换当前章节，支持逐级选择、键盘跳转和退出", async () => {
    const router = await mount(path + "?section=second&keep=1")
    tool("workbench.request_path").click()
    await nextTick()
    const input = target.querySelector<HTMLInputElement>('input[aria-label="workbench.request_path"]')!
    const type = async (value: string) => {
      input.value = value
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await nextTick()
    }
    const key = async (key: string) => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
      await nextTick()
    }
    expect(input.value).toBe("Parent folder/Child folder/Second request")
    await type("Parent folder/unknown")
    await key("Enter")
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("workbench.path_not_found")
    expect(router.currentRoute.value.query.section).toBe("second")
    await type("")
    target.querySelector<HTMLButtonElement>('button[title="Parent folder"]')!.click()
    await nextTick()
    expect(input.value).toBe("Parent folder/")
    await type("parent folder\\child folder\\fir")
    await key("ArrowDown")
    await key("Enter")
    await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ section: "first", keep: "1" }))
    expect(requestPages()).toEqual(["First request"])
    expect(navigationLabel("First request")).toBeDefined()
    target.querySelector<HTMLButtonElement>('nav [aria-current="page"]')!.click()
    await nextTick()
    target.querySelector<HTMLInputElement>('input[aria-label="workbench.request_path"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await nextTick()
    expect(target.querySelector('nav [aria-current="page"]')?.textContent).toBe("First request")
  })

  it("restores expanded and collapsed directories after reload for each publication", async () => {
    await mount(path)
    expect(navigationLabel("Parent folder")).toBeDefined()
    expect(navigationLabel("Child folder")).toBeUndefined()
    clickRow("Parent folder")
    await nextTick()
    clickRow("Child folder")
    await nextTick()
    expect(navigationLabel("First request")).toBeDefined()
    unmount()

    await mount(`${path}?section=first`)
    expect(navigationLabel("First request")).toBeDefined()
    expect(requestPages()).toEqual(["First request"])
    clickRow("Parent folder")
    await nextTick()
    unmount()

    await mount(path)
    expect(navigationLabel("Child folder")).toBeUndefined()
    clickRow("Parent folder")
    await nextTick()
    expect(navigationLabel("First request")).toBeDefined()
    unmount()

    await mount("/view/another-publication/current")
    expect(navigationLabel("Child folder")).toBeUndefined()
  })

  it("keeps the full document in the snapshot preview", async () => {
    await mount(`${path}?section=first`, false)
    expect(requestPages()).toEqual(["First request", "Second request"])
    expect(navigationLabel("Child folder")).toBeDefined()
  })
})
