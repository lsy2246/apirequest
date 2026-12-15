import { expect, it } from "vitest"
import { makeCollection, type HoppCollection } from "@apirequest/data"
import {
  listFolderPaths,
  searchFolders,
  exactFolder,
} from "~/helpers/collection/paths"

function folder(name: string, folders: HoppCollection[] = []) {
  return makeCollection({
    name,
    folders,
    requests: [],
    headers: [],
    variables: [],
    description: null,
    auth: { authType: "none", authActive: true },
    preRequestScript: "",
    testScript: "",
  })
}

const entries = listFolderPaths([
  folder("A", [folder("退款")]),
  folder("B", [
    folder("记录"),
    folder("支付", [folder("退款"), folder("流水")]),
  ]),
])

it("finds nested empty folders and keeps their actual tree coordinates", () => {
  expect(
    searchFolders(entries, " 退款 ").map((x) => [x.label, x.path])
  ).toEqual([
    ["A/退款", "0/0"],
    ["B/支付/退款", "1/1/0"],
  ])
  expect(searchFolders(entries, "支付/流").map((x) => x.path)).toEqual([
    "1/1/1",
  ])
  expect(searchFolders(entries, "b").map((x) => x.path)).toEqual(["1"])
})

it("accepts complete Windows or slash paths and never guesses a partial or ambiguous target", () => {
  expect(exactFolder(entries, " b\\支付\\流水 ")?.path).toBe("1/1/1")
  expect(exactFolder(entries, "/B/支付/")?.path).toBe("1/1")
  expect(exactFolder(entries, "退款")).toBeUndefined()
  expect(exactFolder(entries, "A/未知")).toBeUndefined()
  expect(
    exactFolder(listFolderPaths([folder("A"), folder("A")]), "A")
  ).toBeUndefined()
})
