/* eslint-disable vue/one-component-per-file -- Multiple component stubs mount the real editor. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, type App } from "vue"
import { newRequestCase } from "@apirequest/data"
import AutomationSchedule from "../AutomationSchedule.vue"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  scheduling: true,
  native: true,
  caseData: {} as Record<string, unknown[]>,
  tree: [] as any[],
  catalogTree: [] as any[],
  catalog: vi.fn(),
}))
vi.mock("~/platform", () => ({
  platform: {
    get localDesktop() {
      return mocks.native
    },
  },
}))
vi.mock("~/helpers/remote-collections", () => ({
  buildRemoteCollectionTree: () => mocks.catalogTree,
}))
vi.mock("~/helpers/service-capacity", () => ({
  readServiceCapacity: async () => ({
    values: {
      automationMaxIterations: 1000,
      automationMaxDelaySeconds: 60,
    },
  }),
}))
vi.mock("../NotificationChannelPicker.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return {
    default: defineComponent({
      setup: (_, { expose }) => {
        expose({ validate: async () => true })
        return () => h("div")
      },
    }),
  }
})
vi.mock("~/composables/workbenchRequestCases", async () => {
  const { ref } = await import("vue")
  return {
    useWorkbenchRequestCases: () => ({
      cases: ref(mocks.caseData),
      ready: Promise.resolve(),
    }),
  }
})
vi.mock("~/helpers/workbench-mcp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/helpers/workbench-mcp")>()),
  workbenchMcpAPI: (path: string, ...args: unknown[]) =>
    path === "request-cases/catalog"
      ? mocks.catalog(path, ...args)
      : mocks.api(path, ...args),
  workbenchSchedulesAvailable: () => mocks.scheduling,
}))
vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))
vi.mock("~/composables/workbenchCollections", async () => {
  const { ref } = await import("vue")
  return {
    useWorkbenchCollections: () => ({
      collections: ref(mocks.tree),
    }),
  }
})
vi.mock("~/newstore/collections", () => ({
  isRootRequestCollection: () => false,
}))
vi.mock("~/newstore/environments", () => ({ environments$: {} }))
vi.mock("~/composables/stream", async () => {
  const { ref } = await import("vue")
  return {
    useReadonlyStream: () =>
      ref([{ id: "env", name: "Environment", variables: [] }]),
  }
})
vi.mock("dioc/vue", () => ({ useService: () => ({}) }))
vi.mock("~/services/current-environment-value.service", () => ({
  CurrentValueService: class {},
}))
vi.mock("~/services/secret-environment.service", () => ({
  SecretEnvironmentService: class {},
}))
vi.mock("../Select.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return {
    default: defineComponent({
      props: {
        modelValue: { type: String, default: "" },
        options: { type: Array, required: true },
        label: { type: String, default: "" },
      },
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
            props.options.map((option: any) =>
              h("option", { value: option.value }, option.label)
            )
          ),
    }),
  }
})

const apps: App[] = []
function mount(props = {}) {
  const target = document.createElement("div")
  const app = createApp(AutomationSchedule, props)
  app.component(
    "RouterLink",
    defineComponent({
      setup:
        (_, { slots }) =>
        () =>
          h("a", slots.default?.()),
    })
  )
  app.component(
    "HoppSmartModal",
    defineComponent({
      props: { title: { type: String, default: "" } },
      setup:
        (props, { slots }) =>
        () =>
          h("section", { role: "dialog" }, [
            h("h2", props.title),
            slots.body?.(),
            slots.footer?.(),
          ]),
    })
  )
  for (const name of ["HoppButtonPrimary", "HoppButtonSecondary"])
    app.component(
      name,
      defineComponent({
        props: { label: { type: String, default: "" }, loading: Boolean },
        setup: (props) => () => h("button", props.label),
      })
    )
  app.mount(target)
  apps.push(app)
  return target
}
const plan = {
  id: "plan",
  name: "Plan",
  collectionID: "nested",
  requestID: "request",
  config: { iterations: 3, delay: 250 },
}
async function submit(target: HTMLElement) {
  target
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
}
async function choose(target: HTMLElement, label: string, value: string) {
  const select = target.querySelector<HTMLSelectElement>(
    `select[aria-label="${label}"]`
  )!
  select.value = value
  select.dispatchEvent(new Event("change"))
  await nextTick()
}
beforeEach(() => {
  mocks.tree = [
    {
      id: "group",
      name: "Group",
      requests: [],
      folders: [
        {
          id: "nested",
          name: "Nested",
          requests: [{ id: "request", name: "Request", method: "GET" }],
          folders: [],
        },
      ],
    },
    {
      id: "other-group",
      _ref_id: "local-group",
      name: "Other group",
      requests: [
        {
          id: "other",
          _ref_id: "local-request",
          name: "Other request",
          method: "GET",
        },
        { id: "empty", name: "No cases", method: "GET" },
      ],
      folders: [],
    },
  ]
  mocks.catalogTree = mocks.tree
  mocks.native = true
  mocks.caseData = {
    request: [
      { ...newRequestCase(), id: "case-first", name: "First case" },
      { ...newRequestCase(), id: "case-second", name: "Second case" },
    ],
    other: [{ ...newRequestCase(), id: "case-other", name: "Other case" }],
  }
  mocks.scheduling = true
  mocks.api.mockResolvedValue({})
  mocks.catalog.mockImplementation(async () => ({
    index: { requests: [] },
    cases: mocks.caseData,
    revisions: {},
  }))
})
afterEach(() => {
  apps.splice(0).forEach((app) => app.unmount())
  vi.clearAllMocks()
})

async function tickCheckbox(target: HTMLElement, label: string) {
  const input = target.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )!
  expect(input).toBeTruthy()
  input.checked = !input.checked
  input.dispatchEvent(new Event("change", { bubbles: true }))
  await nextTick()
}
async function expandAll(target: HTMLElement) {
  Array.from(target.querySelectorAll("button"))
    .find((button) => button.textContent === "automation_cases.expand_all")!
    .click()
  await nextTick()
}

describe("hierarchical automation plan editor", () => {
  it("opens saved plan cases from the current server catalog when the navigation tree and browser store are empty", async () => {
    mocks.native = false
    mocks.caseData = {}
    mocks.tree = mocks.tree.map((folder) => ({
      ...folder,
      requests: [],
      folders: folder.folders.map((child: any) => ({ ...child, requests: [] })),
    }))
    const entry = { ...newRequestCase(), id: "saved-case", name: "Saved case" }
    mocks.catalog.mockResolvedValueOnce({
      index: { requests: [] },
      cases: { request: [entry] },
      revisions: {},
    })
    const target = mount({
      plan: {
        ...plan,
        config: {
          ...plan.config,
          selectedRequestIDs: ["request"],
          selectedCaseIDs: [entry.id],
        },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.catalog).toHaveBeenCalledWith(
      "request-cases/catalog",
      {
        selectedRequestIDs: ["request"],
        scope: { type: "selection", caseIDs: ["saved-case"] },
      },
      expect.any(AbortSignal)
    )
    expect(target.querySelector('[data-testid="automation-case-selection-count"]')?.textContent?.trim()).toBe("1 / 1")
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config).toMatchObject({
      selectedCaseIDs: ["saved-case"],
      selectedRequestIDs: ["request"],
    })
    expect(mocks.api.mock.calls[0][1].config.requestCases).toBeUndefined()
  })

  it("shows a retry when the case catalog fails", async () => {
    mocks.native = false
    mocks.catalog.mockRejectedValueOnce(new Error("offline"))
    mocks.catalog.mockResolvedValueOnce({
      index: { requests: [] },
      cases: {},
      revisions: {},
    })
    const target = mount({ plan })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(target.textContent).toContain("offline")
    expect(target.querySelector('[data-testid="automation-case-selector"]')).toBeNull()
    Array.from(target.querySelectorAll("button"))
      .find((button) => button.textContent === "action.retry")!
      .click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(target.querySelector('[data-testid="automation-case-selector"]')).toBeTruthy()
  })

  it("allows editing and shows cases before verification, preserving edits when server selection changes", async () => {
    mocks.native = false
    const saved = {
      ...plan,
      config: { ...plan.config, selectedRequestIDs: ["request"], selectedCaseIDs: ["case-first"] },
    }
    const updated = {
      ...saved,
      config: { ...saved.config, iterations: 9, delay: 400, selectedCaseIDs: ["case-second"] },
    }
    let confirm!: (value: { plan: typeof updated }) => void
    const verifyPlan = vi.fn(() => new Promise<{ plan: typeof updated }>((resolve) => {
      confirm = resolve
    }))
    let finishCases!: () => void
    mocks.catalog.mockImplementation(async (_, { scope }) => {
      if (scope.caseIDs.includes("case-second"))
        await new Promise<void>((resolve) => { finishCases = resolve })
      return {
        index: { requests: [] },
        cases: {
          request: (mocks.caseData.request as { id: string }[]).filter(({ id }) =>
            scope.caseIDs.includes(id)
          ),
        },
        revisions: { request: 1 },
      }
    })
    const target = mount({ plan: saved, verifyPlan })
    const dialog = target.querySelector('[role="dialog"]')
    expect(verifyPlan).toHaveBeenCalledOnce()
    expect(mocks.catalog).toHaveBeenCalledOnce()
    expect(dialog?.textContent).toContain("state.loading")
    const iterations = target.querySelector<HTMLInputElement>('input[name="iterations"]')!
    expect(iterations).toBeTruthy()
    expect(iterations.matches(":disabled")).toBe(false)
    iterations.value = "6"
    iterations.dispatchEvent(new Event("input"))
    await vi.waitFor(() => expect(target.querySelector('[data-testid="automation-case-selector"]')).toBeTruthy())
    const selector = target.querySelector('[data-testid="automation-case-selector"]')
    expect(target.textContent).not.toContain("state.loading")
    await submit(target)
    expect(mocks.api).not.toHaveBeenCalled()

    confirm({ plan: updated })
    await vi.waitFor(() => expect(mocks.catalog).toHaveBeenCalledTimes(2))
    expect(iterations.value).toBe("6")
    expect(target.querySelector<HTMLInputElement>('input[name="delay"]')!.value).toBe("400")
    expect(target.querySelector('[data-testid="automation-case-selector"]')).toBe(selector)
    expect(target.querySelector('[role="dialog"]')).toBe(dialog)
    expect(mocks.catalog.mock.calls.map(([, { scope }]) => scope.caseIDs)).toEqual([
      ["case-first"],
      ["case-second"],
    ])
    await submit(target)
    expect(mocks.api).not.toHaveBeenCalled()
    finishCases()
    await vi.waitFor(() => expect(target.querySelector('[data-testid="automation-case-selection-count"]')?.textContent?.trim()).toBe("1 / 2"))
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config).toMatchObject({
      selectedCaseIDs: ["case-second"], iterations: 6, delay: 400,
    })
  })

  it("reuses a prepared catalog without sending a second catalog request", async () => {
    mocks.native = false
    const target = mount({
      plan,
      initialCatalog: Promise.resolve({ index: { requests: [] }, cases: mocks.caseData, revisions: {} }),
    })
    await vi.waitFor(() => expect(target.querySelector('[data-testid="automation-case-selector"]')).toBeTruthy())
    expect(mocks.catalog).not.toHaveBeenCalled()
  })

  it("preserves case and schedule edits while a failed verification is retried", async () => {
    mocks.native = false
    const saved = {
      ...plan,
      config: { ...plan.config, selectedRequestIDs: ["request"], selectedCaseIDs: ["case-first"] },
    }
    let confirm!: (value: unknown) => void
    let reject!: (cause: Error) => void
    const verifyPlan = vi.fn()
      .mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
      .mockImplementationOnce(() => new Promise((resolve) => { confirm = resolve }))
    const target = mount({ plan: saved, verifyPlan })
    await vi.waitFor(() => expect(target.querySelector('[data-testid="automation-case-selector"]')).toBeTruthy())
    const selector = target.querySelector('[data-testid="automation-case-selector"]')
    await tickCheckbox(target, "automation_cases.select_loaded")
    await choose(target, "workbench_schedule.rule", "daily")
    await choose(target, "workbench_schedule.environment", "env")
    reject(new Error("offline"))
    await vi.waitFor(() => expect(target.textContent).toContain("offline"))
    expect(target.querySelector('[data-testid="automation-case-selector"]')).toBe(selector)
    await submit(target)
    expect(mocks.api).not.toHaveBeenCalled()
    Array.from(target.querySelectorAll("button"))
      .find((button) => button.textContent === "action.retry")!.click()
    confirm({ plan: { ...saved, config: { ...saved.config, selectedCaseIDs: ["case-second"] } },
      schedule: { rule: { type: "interval", minutes: 60 }, environmentID: "" } })
    await vi.waitFor(() => expect(target.textContent).not.toContain("offline"))
    await submit(target)
    expect(mocks.api.mock.calls[0][1]).toMatchObject({
      environmentID: "env",
      rule: { type: "daily" },
      config: { selectedCaseIDs: ["case-first", "case-second", "case-other"] },
    })
  })

  it("discards a stale catalog response when verified selection starts a newer request", async () => {
    mocks.native = false
    const saved = { ...plan, config: { ...plan.config, selectedRequestIDs: ["request"], selectedCaseIDs: ["case-first"] } }
    let finish!: (value: unknown) => void
    mocks.catalog.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    mocks.catalog.mockResolvedValueOnce({ index: { requests: [] }, cases: { request: [mocks.caseData.request[1]] }, revisions: { request: 2 } })
    const target = mount({
      plan: saved,
      verifyPlan: async () => ({ plan: { ...saved, config: { ...saved.config, selectedCaseIDs: ["case-second"] } } }),
    })
    await vi.waitFor(() => expect(target.querySelector('[data-testid="automation-case-selector"]')).toBeTruthy())
    finish({ index: { requests: [] }, cases: { request: [mocks.caseData.request[0]] }, revisions: { request: 1 } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await submit(target)
    expect(mocks.api.mock.calls[0][1]).toMatchObject({
      caseRevisions: { request: 2 }, config: { selectedCaseIDs: ["case-second"] },
    })
  })

  it("keeps unopened folders out of the empty state until their cases are loaded", async () => {
    mocks.native = false
    mocks.catalogTree = [{ id: "empty", name: "Empty Folder", requests: [], folders: [] }]
    const empty = { index: { requests: [] }, cases: {}, revisions: {} }
    mocks.catalog.mockResolvedValueOnce(empty).mockResolvedValueOnce({
      ...empty, coverage: { folderIDs: ["empty"], requestIDs: [] },
    })
    const target = mount()
    const arrow = () => target.querySelector<HTMLButtonElement>('button[aria-label="Empty Folder"]')
    await vi.waitFor(() => expect(arrow()?.getAttribute("aria-expanded")).toBe("false"))
    expect(mocks.catalog).toHaveBeenCalledOnce()
    expect(target.textContent).not.toContain("automation_cases.no_cases")
    expect(target.textContent).not.toContain("automation_cases.load_folder")
    arrow()!.click()
    await vi.waitFor(() => expect(target.textContent).toContain("automation_cases.no_cases"))
    expect(mocks.catalog).toHaveBeenLastCalledWith(
      "request-cases/catalog", { selectedRequestIDs: [], scope: { type: "folder", collectionID: "empty" } },
      expect.any(AbortSignal)
    )
  })

  it("keeps the arrow and shows partial selection before a folder finishes loading", async () => {
    mocks.native = false
    mocks.catalogTree = [mocks.tree[0].folders[0]]
    const [selected] = mocks.caseData.request
    mocks.catalog.mockResolvedValueOnce({
      index: { requests: [] }, cases: { request: [selected] }, revisions: { request: 1 },
    })
    let finish!: () => void
    mocks.catalog.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      return {
        index: { requests: [] }, cases: mocks.caseData, revisions: { request: 1 },
        coverage: { folderIDs: ["nested"], requestIDs: ["request"] },
      }
    })
    const target = mount({
      plan: { ...plan, config: { ...plan.config, selectedRequestIDs: ["request"], selectedCaseIDs: ["case-first"] } },
    })
    const arrow = () => target.querySelector<HTMLButtonElement>('button[aria-label="Nested"]')!
    const checkbox = () => target.querySelector<HTMLInputElement>('input[aria-label="Nested"]')!
    await vi.waitFor(() => expect(checkbox()?.indeterminate).toBe(true))
    expect(checkbox().checked).toBe(false)
    expect(target.textContent).not.toContain("automation_cases.expand_loaded")

    const icon = arrow().firstElementChild
    arrow().click()
    await nextTick()
    expect(arrow().getAttribute("aria-busy")).toBe("true")
    expect(icon).toBe(arrow().firstElementChild)
    expect(icon?.classList.contains("rotate-90")).toBe(true)
    finish()
    await vi.waitFor(() => expect(arrow().getAttribute("aria-busy")).toBe("false"))
    expect(checkbox().indeterminate).toBe(true)
    expect(checkbox().checked).toBe(false)
  })

  it("远端折叠目录全选同时保留原请求和真实用例，重新打开时可取消单个接口", async () => {
    mocks.native = false
    const index = { requests: [
      { id: "other", collectionID: "other-group" },
      { id: "empty", collectionID: "other-group" },
    ] }
    const result = {
      index, cases: { other: mocks.caseData.other }, revisions: { other: 3 },
      coverage: { folderIDs: ["other-group"], requestIDs: ["other", "empty"] },
    }
    mocks.catalog.mockResolvedValueOnce({ index: { requests: [] }, cases: {}, revisions: {} })
      .mockResolvedValueOnce(result)
    const target = mount()
    const group = () => target.querySelector<HTMLInputElement>('input[data-node-key="folder:other-group"]')!
    await vi.waitFor(() => expect(group()).toBeTruthy())
    group().click()
    await vi.waitFor(() => expect(group().checked).toBe(true))
    await submit(target)
    const saved = mocks.api.mock.calls[0][1]
    expect(saved).toMatchObject({
      config: { selectedRequestIDs: ["other", "empty"], selectedCaseIDs: ["case-other"], casesOnly: false },
      caseRevisions: { other: 3, empty: 0 },
    })
    mocks.catalog.mockResolvedValueOnce({ ...result, coverage: { folderIDs: [], requestIDs: ["empty"] } })
      .mockResolvedValueOnce(result)
    const editor = mount({ plan: { ...plan, config: saved.config } })
    const arrow = () => editor.querySelector<HTMLButtonElement>('button[aria-label="Other group"]')!
    await vi.waitFor(() => expect(arrow()).toBeTruthy())
    arrow().click()
    const raw = () => editor.querySelector<HTMLInputElement>('input[data-node-key="request:empty"]')!
    await vi.waitFor(() => expect(raw().checked).toBe(true))
    await tickCheckbox(editor, "No cases")
    expect(raw().checked).toBe(false)
    await submit(editor)
    expect(mocks.api.mock.calls[1][1].config.selectedRequestIDs).toEqual(["other"])
  })

  it("selects every case in a collapsed folder and saves them as one selection", async () => {
    mocks.native = false
    mocks.catalog.mockResolvedValueOnce({ index: { requests: [] }, cases: {}, revisions: {} })
    let finish!: (result: unknown) => void
    mocks.catalog.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const target = mount()
    const group = () => target.querySelector<HTMLInputElement>('input[data-node-key="folder:group"]')!
    const saveButton = () => target.querySelector<HTMLButtonElement>('button[form="workbench-automation-schedule"]')!
    await vi.waitFor(() => expect(group()).toBeTruthy())
    const status = target.querySelector('[data-testid="automation-case-selector"] [role="status"]')!
    expect(group().disabled).toBe(false)
    expect(group().checked).toBe(false)
    group().click()
    await nextTick()
    expect(group().checked).toBe(false)
    expect(group().matches(":disabled")).toBe(false)
    expect(group().getAttribute("aria-disabled")).toBe("true")
    expect(status.textContent).toContain("automation_cases.selecting_group")
    group().click()
    expect(mocks.catalog).toHaveBeenCalledTimes(2)
    expect(saveButton().disabled).toBe(true)
    expect(mocks.catalog).toHaveBeenLastCalledWith(
      "request-cases/catalog",
      { selectedRequestIDs: [], scope: { type: "folder", collectionID: "group", recursive: true } },
      expect.any(AbortSignal)
    )
    finish({
      index: { requests: [] },
      cases: { request: mocks.caseData.request },
      revisions: { request: 4 },
      coverage: { folderIDs: ["group", "nested"], requestIDs: ["request"] },
    })
    await vi.waitFor(() => expect(group().checked).toBe(true))
    expect(group().indeterminate).toBe(false)
    expect(group().hasAttribute("aria-disabled")).toBe(false)
    expect(target.querySelector('[data-testid="automation-case-selector"] [role="status"]')).toBe(status)
    await submit(target)
    expect(mocks.api.mock.calls[0][1]).toMatchObject({
      caseRevisions: { request: 4 },
      config: { selectedRequestIDs: ["request"], selectedCaseIDs: ["case-first", "case-second"] },
    })
    group().click()
    await nextTick()
    expect(group().checked).toBe(false)
    expect(mocks.catalog).toHaveBeenCalledTimes(2)
  })

  it("selects a matching second-level folder with cases only in an unopened descendant", async () => {
    mocks.native = false
    const nested = mocks.catalogTree[0].folders[0]
    nested.folders = [{ id: "deep", name: "Deep", requests: nested.requests, folders: [] }]
    nested.requests = []
    const empty = { index: { requests: [] }, cases: {}, revisions: {} }
    mocks.catalog.mockImplementation(async (_path, { scope }) =>
      scope.recursive
        ? {
            ...empty,
            cases: { request: mocks.caseData.request },
            revisions: { request: 4 },
            coverage: { folderIDs: ["nested", "deep"], requestIDs: ["request"] },
          }
        : empty
    )
    const target = mount()
    const search = () => target.querySelector<HTMLInputElement>('input[type="search"]')!
    await vi.waitFor(() => expect(search()).toBeTruthy())
    search().value = "Nested"
    search().dispatchEvent(new Event("input"))
    await vi.waitFor(() => expect(mocks.catalog).toHaveBeenCalledTimes(2))
    const row = () => target.querySelector<HTMLInputElement>('[data-node-key="folder:nested"]')!
    const arrow = row().closest("li")!.querySelector("button")!
    arrow.click()
    await nextTick()
    expect(arrow.getAttribute("aria-expanded")).toBe("false")
    expect(row().disabled).toBe(false)
    row().click()
    await vi.waitFor(() => expect(row().checked).toBe(true))
    expect(row().indeterminate).toBe(false)
    expect(arrow.getAttribute("aria-expanded")).toBe("false")
    expect(mocks.catalog).toHaveBeenLastCalledWith(
      "request-cases/catalog",
      { selectedRequestIDs: [], scope: { type: "folder", collectionID: "nested", recursive: true } },
      expect.any(AbortSignal)
    )
    expect(mocks.catalog).toHaveBeenCalledTimes(3)
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config.selectedCaseIDs).toEqual(["case-first", "case-second"])
  })

  it("keeps a previous selection while a failed folder load is retried", async () => {
    mocks.native = false
    mocks.catalog.mockResolvedValueOnce({
      index: { requests: [] }, cases: { other: mocks.caseData.other }, revisions: { other: 3 },
    }).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      index: { requests: [] }, cases: { request: mocks.caseData.request }, revisions: { request: 4 },
      coverage: { folderIDs: ["group", "nested"], requestIDs: ["request"] },
    })
    const target = mount({
      plan: { ...plan, config: { ...plan.config, selectedRequestIDs: ["other"], selectedCaseIDs: ["case-other"] } },
    })
    const group = () => target.querySelector<HTMLInputElement>('input[data-node-key="folder:group"]')!
    await vi.waitFor(() => expect(group()).toBeTruthy())
    group().click()
    await vi.waitFor(() => expect(target.textContent).toContain("offline"))
    expect(group().checked).toBe(false)
    expect(target.querySelector('[data-testid="automation-case-selection-count"]')?.textContent?.trim()).toBe("1 / 1")
    Array.from(target.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "action.retry")!
      .click()
    await vi.waitFor(() => expect(group().checked).toBe(true))
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config.selectedCaseIDs).toEqual([
      "case-other", "case-first", "case-second",
    ])
  })

  it("selects the full request even when its parent folder is still loading", async () => {
    mocks.native = false
    mocks.catalogTree = [mocks.tree[0].folders[0]]
    const row = { id: "request", collectionID: "nested" }
    const initial = {
      index: { requests: [row] }, cases: { request: [mocks.caseData.request[0]] }, revisions: { request: 4 },
    }
    const complete = {
      index: initial.index, cases: { request: mocks.caseData.request }, revisions: { request: 4 },
      coverage: { folderIDs: [], requestIDs: ["request"] },
    }
    let finishFolder!: (result: unknown) => void
    mocks.catalog.mockResolvedValueOnce(initial)
      .mockImplementationOnce(() => new Promise((resolve) => { finishFolder = resolve }))
      .mockResolvedValueOnce(complete)
    const target = mount({
      plan: { ...plan, config: { ...plan.config, selectedRequestIDs: ["request"], selectedCaseIDs: ["case-first"] } },
    })
    const folderArrow = () => target.querySelector<HTMLButtonElement>('button[aria-label="Nested"]')!
    const request = () => target.querySelector<HTMLInputElement>('input[data-node-key="request:request"]')!
    await vi.waitFor(() => expect(folderArrow()).toBeTruthy())
    folderArrow().click()
    await nextTick()
    expect(request().indeterminate).toBe(true)
    request().click()
    await vi.waitFor(() => expect(request().checked).toBe(true))
    expect(request().indeterminate).toBe(false)
    expect(mocks.catalog).toHaveBeenLastCalledWith(
      "request-cases/catalog", { selectedRequestIDs: ["request"], scope: { type: "selection" } },
      expect.any(AbortSignal)
    )
    finishFolder({ ...complete, coverage: { folderIDs: ["nested"], requestIDs: ["request"] } })
    await vi.waitFor(() => expect(folderArrow().getAttribute("aria-busy")).toBe("false"))
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config.selectedCaseIDs).toEqual(["case-first", "case-second"])
  })

  it("keeps Webhook summary and error-detail preferences independently when saving", async () => {
    const target = mount({ plan })
    const toggle = (label: string) =>
      Array.from(
        target.querySelectorAll<HTMLButtonElement>('[role="switch"]')
      ).find((item) => item.textContent?.trim() === label)!
    expect(toggle("automation_webhook.include_details")).toBeUndefined()
    toggle("automation_webhook.enable").click()
    await nextTick()
    expect(
      toggle("automation_webhook.include_details").getAttribute("aria-checked")
    ).toBe("false")
    toggle("automation_webhook.include_details").click()
    await nextTick()
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config.webhook).toEqual({
      enabled: true,
      includeErrorDetails: true,
    })
    toggle("automation_webhook.enable").click()
    await nextTick()
    await submit(target)
    expect(mocks.api.mock.calls[1][1].config.webhook).toEqual({
      enabled: false,
      includeErrorDetails: true,
    })
  })
  it("全选目录时同时保存原始请求和用例，快照只包含真实用例", async () => {
    const target = mount()
    await tickCheckbox(target, "Group")
    await tickCheckbox(target, "Other group")
    await submit(target)
    expect(mocks.api).toHaveBeenCalledOnce()
    expect(mocks.api.mock.calls[0][1]).toMatchObject({
      collectionID: "nested",
      config: {
        casesOnly: false,
        selectedRequestIDs: ["request", "other", "empty"],
        selectedCaseIDs: ["case-first", "case-second", "case-other"],
        requestCases: mocks.caseData,
      },
      rule: null,
    })
  })

  it("部分勾选保留祖先半选状态并允许单独选择无用例接口", async () => {
    const target = mount({ plan })
    await expandAll(target)
    await tickCheckbox(target, "First case")
    expect(
      target.querySelector<HTMLInputElement>('input[aria-label="Group"]')!
        .indeterminate
    ).toBe(true)
    expect(
      target.querySelector<HTMLInputElement>('input[aria-label="Nested"]')!
        .indeterminate
    ).toBe(true)
    expect(
      target.querySelector<HTMLInputElement>('input[aria-label="Request"]')!
        .indeterminate
    ).toBe(true)
    expect(
      target.querySelector<HTMLInputElement>('input[aria-label="No cases"]')!
        .disabled
    ).toBe(false)
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config.selectedCaseIDs).toEqual([
      "case-second",
    ])
  })

  it("searches case names with ancestors and can display only selected cases", async () => {
    const target = mount({ plan })
    const search = target.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!
    search.value = "Other case"
    search.dispatchEvent(new Event("input"))
    await nextTick()
    const tree = target.querySelector('[data-testid="case-tree"]')!
    expect(tree.textContent).toContain("Other group")
    expect(tree.textContent).toContain("Other request")
    expect(tree.textContent).toContain("Other case")
    expect(tree.textContent).not.toContain("First case")
    search.value = ""
    search.dispatchEvent(new Event("input"))
    await nextTick()
    const selectedOnly = target.querySelector<HTMLInputElement>(
      'input[type="checkbox"]'
    )!
    selectedOnly.checked = true
    selectedOnly.dispatchEvent(new Event("change"))
    await nextTick()
    expect(tree.textContent).toContain("First case")
    expect(tree.textContent).not.toContain("Other group")
  })

  it("新建计划自动命名，改名后切换范围不覆盖输入", async () => {
    const target = mount()
    const name = target.querySelector<HTMLInputElement>('input[name="planName"]')!
    expect(target.textContent).not.toContain("workbench_schedule.dimension")
    await tickCheckbox(target, "No cases")
    expect(name.value).toBe("No cases")
    await tickCheckbox(target, "Other request")
    expect(name.value).toBe("Other group")
    name.value = "  网关流量模拟  "
    name.dispatchEvent(new Event("input"))
    await tickCheckbox(target, "Group")
    await submit(target)
    expect(mocks.api.mock.calls[0][1].name).toBe("网关流量模拟")
  })

  it("现有名称可修改，空白名称不保存", async () => {
    const target = mount({ plan })
    const name = target.querySelector<HTMLInputElement>('input[name="planName"]')!
    expect(name.value).toBe("Plan")
    name.value = "   "
    name.dispatchEvent(new Event("input"))
    await submit(target)
    expect(mocks.api).not.toHaveBeenCalled()
    name.value = "新计划"
    name.dispatchEvent(new Event("input"))
    await submit(target)
    expect(mocks.api.mock.calls[0][1]).toMatchObject({
      name: "新计划",
      config: { selectedRequestIDs: ["request"] },
    })
  })

  it("只选无用例接口后重新打开，仍能保存且不伪造用例", async () => {
    const target = mount()
    await tickCheckbox(target, "No cases")
    await submit(target)
    const config = mocks.api.mock.calls[0][1].config
    expect(config).toMatchObject({
      selectedRequestIDs: ["empty"], selectedCaseIDs: [], casesOnly: false, requestCases: {},
    })
    const editor = mount({ plan: { ...plan, config } })
    await expandAll(editor)
    expect(editor.querySelector<HTMLInputElement>('input[aria-label="No cases"]')!.checked).toBe(true)
    await submit(editor)
    expect(mocks.api.mock.calls[1][1].config.selectedRequestIDs).toEqual(["empty"])
  })

  it("does not save an empty selection", async () => {
    const target = mount()
    await submit(target)
    expect(mocks.api).not.toHaveBeenCalled()
    expect(target.textContent).toContain("automation_cases.empty")
  })

  it("hides controls that do not apply to isolated cases", async () => {
    const target = mount({
      plan: {
        ...plan,
        config: {
          ...plan.config,
          keepVariableValues: true,
        },
      },
    })
    expect(target.querySelector('input[name="caseTimeoutMs"]')).toBeNull()
    expect(target.textContent).not.toContain("automation_cases.default_timeout")
    expect(target.textContent).not.toContain(
      "workbench_schedule.keep_variable_values"
    )
    await submit(target)
    const saved = mocks.api.mock.calls[0][1].config
    expect(saved).toMatchObject({
      iterations: 3,
      delay: 250,
      executeScripts: true,
      keepVariableValues: false,
    })
    expect(saved).not.toHaveProperty("caseTimeoutMs")
  })

  it("keeps case definitions, time limits and saved selection when reopened", async () => {
    const first = {
      ...newRequestCase(),
      id: "case-first",
      name: "Timed case",
      timeoutMs: 1234,
    }
    mocks.caseData = {}
    const target = mount({
      plan: {
        ...plan,
        config: {
          ...plan.config,
          selectedCaseIDs: [first.id],
          selectedRequestIDs: ["request"],
          casesOnly: true,
          requestCases: { request: [first] },
        },
      },
    })
    await submit(target)
    expect(mocks.api.mock.calls[0][1].config).toMatchObject({
      selectedCaseIDs: [first.id],
      requestCases: { request: [first] },
    })
  })

  it("preserves execution switches and supports daily and weekly schedules", async () => {
    const target = mount({ plan })
    target
      .querySelectorAll<HTMLButtonElement>('[role="switch"]')
      .forEach((toggle) => toggle.click())
    await nextTick()
    await choose(target, "workbench_schedule.rule", "daily")
    await submit(target)
    expect(mocks.api.mock.calls[0][1]).toMatchObject({
      rule: { type: "daily" },
      config: {
        executeScripts: false,
        stopOnError: true,
        persistResponses: false,
        keepVariableValues: false,
      },
    })
    await choose(target, "workbench_schedule.rule", "weekly")
    await submit(target)
    expect(mocks.api.mock.calls[1][1].rule).toMatchObject({ type: "weekly" })
  })

  it("supports native manual plans with the same case selection", async () => {
    mocks.scheduling = false
    const target = mount({ plan })
    await submit(target)
    expect(mocks.api.mock.calls[0][0]).toBe("configs/automation/plan")
    expect(mocks.api.mock.calls[0][1]).toMatchObject({
      requestID: "request",
      config: { selectedRequestIDs: ["request"], casesOnly: true },
    })
    expect(
      target.querySelector('select[aria-label="workbench_schedule.rule"]')
    ).toBeNull()
  })
})
