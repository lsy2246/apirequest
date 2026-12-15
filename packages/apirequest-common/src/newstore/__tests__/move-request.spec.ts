import { expect, it, vi } from "vitest"
import { getDefaultRESTRequest, makeCollection } from "@apirequest/data"

const tabs = vi.hoisted(() => ({ getTabsRefTo: vi.fn() }))
vi.mock("~/modules/dioc", () => ({ getService: () => tabs }))
vi.mock("~/modules/i18n", () => ({ getI18n: () => (key: string) => key }))
vi.mock("~/services/tab/workspace-tabs", () => ({
  WorkspaceTabsService: class {},
}))
vi.mock("~/services/secret-environment.service", () => ({
  SecretEnvironmentService: class {},
}))
vi.mock("~/services/current-environment-value.service", () => ({
  CurrentValueService: class {},
}))

it("moves the saved request while retaining unsaved edits and fixing sibling and example positions", async () => {
  const { moveRESTRequest, restCollectionStore, setRESTCollections } =
    await import("../collections")
  const request = { ...getDefaultRESTRequest(), id: "saved", name: "Before" }
  const sibling = { ...getDefaultRESTRequest(), id: "sibling" }
  const destination = makeCollection({
    name: "目标",
    folders: [],
    requests: [getDefaultRESTRequest()],
    headers: [],
    variables: [],
    auth: { authType: "inherit", authActive: true },
    description: null,
    preRequestScript: "target()",
    testScript: "",
  })
  const source = makeCollection({
    ...destination,
    _ref_id: "src",
    name: "来源",
    requests: [request, sibling],
    preRequestScript: "",
    folders: [destination],
  })
  setRESTCollections([source])
  const tab = (requestIndex: number, exampleID?: string) => ({
    value: {
      document: {
        type: exampleID ? "example-response" : "request",
        isDirty: true,
        request: { ...request, name: "Unsaved" },
        saveContext: {
          originLocation: "user-collection",
          folderPath: "0",
          requestIndex,
          requestRefID: requestIndex ? sibling._ref_id : request._ref_id,
          exampleID,
        },
      },
    },
  })
  const opened = [tab(0), tab(0, "example"), tab(1)]
  tabs.getTabsRefTo.mockImplementation((predicate) =>
    opened.filter((item) => predicate(item.value))
  )
  moveRESTRequest("0", 0, "0/0")
  expect(
    restCollectionStore.value.state[0].requests.map((req) => req.id)
  ).toEqual(["sibling"])
  expect(
    restCollectionStore.value.state[0].folders[0].requests[1]
  ).toMatchObject({ id: "saved", name: "Before" })
  expect(opened[0].value.document).toMatchObject({
    isDirty: true,
    request: { name: "Unsaved" },
    inheritedProperties: { scripts: [{ parentName: "目标" }] },
    saveContext: {
      folderPath: "0/0",
      requestIndex: 1,
      requestRefID: request._ref_id,
    },
  })
  expect(opened[1].value.document.saveContext).toMatchObject({
    folderPath: "0/0",
    requestIndex: 1,
    exampleID: "example",
  })
  expect(opened[2].value.document.saveContext).toMatchObject({
    folderPath: "0",
    requestIndex: 0,
  })
})
