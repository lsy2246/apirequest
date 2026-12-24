import { afterEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue"
import type { HoppCollection } from "@apirequest/data"
import AutomationCaseSelector from "../AutomationCaseSelector.vue"

vi.mock("~/composables/i18n", () => ({ useI18n: () => (key: string) => key }))

const collections = [
  {
    id: "root",
    name: "Models",
    folders: [],
    requests: [
      { id: "gpt", name: "gpt-5", type: "REST", method: "POST" },
      { id: "claude", name: "claude-5", type: "REST", method: "POST" },
    ],
  },
] as unknown as HoppCollection[]
const cases = {
  gpt: [
    { id: "gpt-normal", name: "Normal" },
    { id: "gpt-error", name: "Error" },
  ],
  claude: [{ id: "claude-normal", name: "Normal" }],
}
let app: App | undefined

function mountSelector() {
  const selected = ref<string[]>([])
  const target = document.createElement("div")
  document.body.append(target)
  app = createApp(
    defineComponent({
      setup: () => () =>
        h(AutomationCaseSelector, {
          collections,
          cases,
          modelValue: selected.value,
          "onUpdate:modelValue": (ids: string[]) => (selected.value = ids),
        }),
    })
  )
  app.mount(target)
  return { target, selected }
}

function search(target: HTMLElement, value: string) {
  const input = target.querySelector<HTMLInputElement>('input[type="search"]')!
  input.value = value
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ""
})

it("selects only matching cases from the filtered select-all control", async () => {
  const { target, selected } = mountSelector()
  search(target, "gpt")
  await nextTick()
  expect(target.querySelector('[data-testid="automation-case-selection-count"]')?.textContent?.replace(/\s+/g, " ").trim()).toBe(
    "automation_cases.select_filtered · 0 / 2"
  )
  target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click()
  await nextTick()
  expect(selected.value).toEqual(["gpt-normal", "gpt-error"])
})

it("keeps folder selection within the matching cases", async () => {
  const { target, selected } = mountSelector()
  search(target, "gpt")
  await nextTick()
  target
    .querySelector<HTMLInputElement>('[data-node-key="folder:root"]')!
    .click()
  await nextTick()
  expect(selected.value).toEqual(["gpt-normal", "gpt-error"])
})

it("collapses and re-expands filtered results", async () => {
  const { target } = mountSelector()
  search(target, "gpt")
  await nextTick()
  const rows = () =>
    target.querySelectorAll('[data-testid="case-tree"] li').length
  expect(rows()).toBeGreaterThan(1)
  Array.from(target.querySelectorAll("button"))
    .find((button) => button.textContent === "automation_cases.collapse_all")!
    .click()
  await nextTick()
  expect(rows()).toBe(1)
  Array.from(target.querySelectorAll("button"))
    .find((button) => button.textContent === "automation_cases.expand_all")!
    .click()
  await nextTick()
  expect(rows()).toBeGreaterThan(1)
})

it("shows an already followed folder as checked before browsing and allows deselection", async () => {
  const selected = ref(["gpt-normal", "gpt-error", "claude-normal"])
  const target = document.createElement("div")
  document.body.append(target)
  app = createApp(defineComponent({
    setup: () => () => h(AutomationCaseSelector, {
      collections, cases, remote: true, planEditor: true, modelValue: selected.value,
      followSelection: { folderIDs: ["root"], requestIDs: ["gpt", "claude"] },
      "onUpdate:modelValue": (ids: string[]) => (selected.value = ids),
    }),
  }))
  app.mount(target)
  const folder = target.querySelector<HTMLInputElement>('[data-node-key="folder:root"]')!
  expect(folder.checked).toBe(true)
  expect(target.querySelector('[title="automation_cases.help"]')).not.toBeNull()
  folder.click()
  await nextTick()
  expect(selected.value).toEqual([])
  expect(folder.checked).toBe(false)
  expect(target.querySelector('[title="automation_cases.help"]')).toBeNull()
})
