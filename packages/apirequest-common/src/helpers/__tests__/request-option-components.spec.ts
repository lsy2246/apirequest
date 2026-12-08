import { beforeEach, expect, it, vi } from "vitest"
import { getRequestOptionComponent, prepareRequestOption, requestOptionLoaders } from "../request-option-components"

const editor = vi.hoisted(() => ({ init: vi.fn() }))
vi.mock("@guolao/vue-monaco-editor", () => ({ loader: { init: editor.init } }))

beforeEach(() => vi.restoreAllMocks())

it("prepares only the restored option panel and awaits its component", async () => {
  let finish!: (value: never) => void
  const body = vi.spyOn(requestOptionLoaders, "bodyParams").mockImplementation(
    () => new Promise((resolve) => { finish = resolve })
  )
  const scripts = vi.spyOn(requestOptionLoaders, "preRequestScript")
  let ready = false
  const preparation = prepareRequestOption("bodyParams")!.then(() => { ready = true })
  await Promise.resolve()
  expect(ready).toBe(false)
  expect(body).toHaveBeenCalledOnce()
  expect(scripts).not.toHaveBeenCalled()
  const component = { render: () => null }
  finish({ default: component } as never)
  await preparation
  expect(ready).toBe(true)
  expect(getRequestOptionComponent("bodyParams")).toBe(component)
})

it("does not load extra components for the already bundled parameters panel", async () => {
  const body = vi.spyOn(requestOptionLoaders, "bodyParams")
  await prepareRequestOption("params")
  await prepareRequestOption()
  expect(body).not.toHaveBeenCalled()
})

it("prepares the editor runtime before restoring a script panel", async () => {
  const component = { render: () => null }
  vi.spyOn(requestOptionLoaders, "tests").mockResolvedValue({ default: component } as never)
  vi.spyOn(requestOptionLoaders, "scriptEditor").mockResolvedValue({ default: component } as never)
  let finish!: () => void
  editor.init.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
  let ready = false
  const preparation = prepareRequestOption("tests").then(() => { ready = true })
  await vi.dynamicImportSettled()
  expect(ready).toBe(false)
  finish()
  await preparation
  expect(ready).toBe(true)
  expect(getRequestOptionComponent("scriptEditor")).toBe(component)
})
