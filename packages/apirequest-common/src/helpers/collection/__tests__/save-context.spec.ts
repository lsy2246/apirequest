import { expect, it, vi } from "vitest"
import {
  moveFolderSaveContexts,
  resolveSaveContextOnCollectionReorder,
} from "../collection"

const { getTabsRefTo } = vi.hoisted(() => ({ getTabsRefTo: vi.fn() }))
vi.mock("~/modules/dioc", () => ({ getService: () => ({ getTabsRefTo }) }))
vi.mock("~/services/tab/workspace-tabs", () => ({
  WorkspaceTabsService: class {},
}))
vi.mock("~/newstore/collections", () => ({
  cascadeParentCollectionForProperties: vi.fn(),
}))

function bindTabs(...paths: (string | null)[]) {
  const tabs = paths.map((folderPath) => ({
    value: {
      document: {
        type: "request",
        isDirty: false,
        request: { responses: { ok: {} } },
        saveContext:
          folderPath === null
            ? null
            : { originLocation: "user-collection", folderPath },
      },
    },
  }))
  getTabsRefTo.mockImplementation((select) =>
    tabs.filter(({ value }) => select(value))
  )
  return {
    tabs,
    paths: () =>
      tabs.map(({ value }) => value.document.saveContext?.folderPath ?? null),
  }
}

it("moves a folder and its descendants once even when the destination shifts", () => {
  const { paths } = bindTabs(null, "1", "1/0", "2", "2/0", "10/0", "0/1")
  expect(moveFolderSaveContexts("1", "2", 1)).toBe("1/1")
  expect(paths()).toEqual([null, "1/1", "1/1/0", "1", "1/0", "9/0", "0/1"])
})

it("moves to root without leaving stale paths in the old parent", () => {
  const { paths } = bindTabs("1/0", "1/0/2", "1/1/0", "10/0")
  moveFolderSaveContexts("1/0", "", 11)
  expect(paths()).toEqual(["11", "11/2", "1/0/0", "10/0"])
})

it("detaches only deleted folders and moves later siblings with their children", () => {
  const { paths, tabs } = bindTabs("1", "1/3", "10/3", "0/3", null)
  resolveSaveContextOnCollectionReorder({
    lastIndex: 1,
    newIndex: -1,
    folderPath: "",
  })
  expect(paths()).toEqual([null, null, "9/3", "0/3", null])
  expect(tabs.map(({ value }) => value.document.isDirty)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ])
  expect(tabs[2].value.document.request.responses).toEqual({ ok: {} })
})

it("preserves nested paths when sorting within a folder", () => {
  const { paths } = bindTabs("0/1/2", "0/2/3", "0/3/0", "0/4", "1/1")
  resolveSaveContextOnCollectionReorder({
    lastIndex: 1,
    newIndex: 4,
    folderPath: "0",
  })
  expect(paths()).toEqual(["0/3/2", "0/1/3", "0/2/0", "0/4", "1/1"])
  resolveSaveContextOnCollectionReorder({
    lastIndex: 3,
    newIndex: 1,
    folderPath: "0",
  })
  expect(paths()).toEqual(["0/1/2", "0/2/3", "0/3/0", "0/4", "1/1"])
})
