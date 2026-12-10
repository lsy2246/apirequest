import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, reactive, type App } from "vue"
import PublishedDocument from "../_id/_version.vue"

vi.mock("../_id/_version.vue?vue&type=route&index=0&lang.yaml", () => ({
  default: () => {},
}))
const mocks = vi.hoisted(() => ({
  outline: vi.fn(),
  section: vi.fn(),
  convert: vi.fn(),
  content: vi.fn(),
}))
const route = reactive({ params: { id: "audit", version: "v1" }, query: {} as { section?: string } })
vi.mock("~/helpers/backend/queries/PublishedDocs", () => ({
  getPublishedDocOutline: () => mocks.outline,
  getPublishedDocSection: (_: string, __: string, id: string) => () => mocks.section(id),
  publishedOutlineToCollection: mocks.convert,
  collectionFolderToHoppCollection: (folder: unknown) => folder,
  translatePublishedRequest: (request: unknown) => request,
}))
vi.mock("vue-router", () => ({ useRoute: () => route }))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/head", () => ({ usePageHead: vi.fn() }))
vi.mock("~/platform", () => ({ platform: {} }))

const right = <T,>(value: T) => ({ _tag: "Right", right: value })
const outline = { title: "Public API", updatedOn: "revision-1" }
const directory = { id: "parent", name: "Public API", folders: [], requests: [] }
const section = (id: string, updatedOn = outline.updatedOn) => right({
  updatedOn, type: "request", request: { id, name: id }, ancestors: [],
})

let app: App | undefined
let target: HTMLElement
beforeEach(() => {
  vi.resetAllMocks()
  route.query = {}
  vi.spyOn(console, "error").mockImplementation(() => {})
  mocks.convert.mockReturnValue(directory)
  mocks.outline.mockResolvedValue(right(outline))
  mocks.section.mockImplementation(async (id: string) => section(id))
})
afterEach(() => {
  app?.unmount()
  vi.restoreAllMocks()
})

function mount() {
  target = document.createElement("div")
  app = createApp(PublishedDocument)
  app.component("DocumentationSkeleton", {
    render: () => h("span", { id: "loading" }, "Loading"),
  })
  app.component("DocumentationHeader", { render: () => null })
  app.component("DocumentationContent", defineComponent({
    props: ["collectionData", "allItems", "sectionPending", "displayedSectionId"],
    setup: (props, { slots }) => () => {
      mocks.content(props.collectionData, props.allItems)
      return h("section", {
        id: "content",
        "aria-busy": props.sectionPending,
        "data-section": props.displayedSectionId,
      }, slots["section-state"]?.())
    },
  }))
  app.component("HoppButtonSecondary", defineComponent({
    props: ["label"],
    setup: (props) => () => h("button", props.label),
  }))
  app.mount(target)
}

describe("published document navigation", () => {
  it("opens the directory without loading any interface body", async () => {
    mount()
    await vi.waitFor(() => expect(mocks.content).toHaveBeenCalledWith(directory, []))
    expect(mocks.section).not.toHaveBeenCalled()
    route.query.section = "first"
    await vi.waitFor(() => expect(mocks.content).toHaveBeenLastCalledWith(
      directory, [expect.objectContaining({ id: "first", type: "request" })]
    ))
    expect(mocks.outline).toHaveBeenCalledTimes(1)
  })

  it("starts a direct link's outline and section together and keeps the directory during navigation", async () => {
    route.query.section = "first"
    let complete!: (value: ReturnType<typeof section>) => void
    mocks.section.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    mount()
    expect(mocks.outline).toHaveBeenCalledTimes(1)
    expect(mocks.section).toHaveBeenCalledWith("first")
    await vi.waitFor(() => expect(mocks.content).toHaveBeenCalledWith(directory, []))
    route.query.section = "second"
    await vi.waitFor(() => expect(mocks.content).toHaveBeenLastCalledWith(
      directory, [expect.objectContaining({ id: "second", type: "request" })]
    ))
    complete(section("first"))
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.content).toHaveBeenLastCalledWith(
      directory, [expect.objectContaining({ id: "second", type: "request" })]
    )
    expect(mocks.outline).toHaveBeenCalledTimes(1)
  })

  it("keeps the rendered section visible until the next section is ready", async () => {
    route.query.section = "first"
    mount()
    await vi.waitFor(() => expect(target.querySelector('#content')?.getAttribute('data-section')).toBe('first'))

    let complete!: (value: ReturnType<typeof section>) => void
    mocks.section.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    route.query.section = "second"
    await vi.waitFor(() => expect(target.querySelector('#content')?.getAttribute('aria-busy')).toBe('true'))
    expect(target.querySelector('#content')?.getAttribute('data-section')).toBe('first')
    expect(target.querySelector("#loading")).toBeNull()
    expect(mocks.content).toHaveBeenLastCalledWith(
      directory, [expect.objectContaining({ id: "first" })]
    )

    complete(section("second"))
    await vi.waitFor(() => expect(target.querySelector('#content')?.getAttribute('data-section')).toBe('second'))
    expect(mocks.content).toHaveBeenLastCalledWith(
      directory, [expect.objectContaining({ id: "second" })]
    )
    expect(target.querySelector("#loading")).toBeNull()
  })

  it("refreshes the outline when the publication is updated between reads", async () => {
    route.query.section = "first"
    mocks.outline.mockResolvedValueOnce(right(outline))
      .mockResolvedValueOnce(right({ ...outline, updatedOn: "revision-2" }))
    mocks.section.mockResolvedValue(section("first", "revision-2"))
    mount()
    await vi.waitFor(() => expect(mocks.content).toHaveBeenLastCalledWith(
      directory, [expect.objectContaining({ id: "first" })]
    ))
    expect(mocks.outline).toHaveBeenCalledTimes(2)
  })

  it("keeps navigation when an individual interface cannot be loaded", async () => {
    route.query.section = "missing"
    mocks.section.mockResolvedValueOnce({ _tag: "Left", left: "published_docs/not_found" })
    mount()
    await vi.waitFor(() => expect(target.textContent).toContain("workbench_publications.section_missing"))
    expect(target.querySelector("#content")).not.toBeNull()
    expect(mocks.content).toHaveBeenLastCalledWith(directory, [])
  })
})

describe("public document page failure recovery", () => {
  it("releases loading for malformed outline content and recovers on retry", async () => {
    mocks.convert.mockImplementationOnce(() => { throw new Error("Invalid directory") })
    mount()
    await vi.waitFor(() =>
      expect(target.querySelector("button")?.textContent).toBe("action.retry")
    )
    expect(target.querySelector("#loading")).toBeNull()
    expect(target.textContent).toContain("workbench.load_failed_description")
    target.querySelector("button")!.click()
    await vi.waitFor(() => expect(target.querySelector("#content")).not.toBeNull())
    expect(target.querySelector("button")).toBeNull()
  })

  it.each(["not_found", "unauthorized"])("does not suggest a transient retry for %s", async (reason) => {
    mocks.outline.mockResolvedValue({ _tag: "Left", left: `published_docs/${reason}` })
    mount()
    await vi.waitFor(() => expect(target.querySelector("#loading")).toBeNull())
    expect(target.textContent).toContain(
      reason === "not_found" ? "documentation.publish.not_found" : "profile.no_permission"
    )
    expect(target.querySelector("button")).toBeNull()
  })
})
