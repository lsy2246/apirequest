import { describe, expect, it, vi } from "vitest"
import { getDefaultRESTRequest } from "@apirequest/data"
import {
  localPublicationCatalog,
  localPublicationDetails,
  publishedDocumentation,
  refreshLocalPublicationSnapshot,
  saveLocalPublication,
} from "../native-workbench-config"

const local = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  collections: [] as unknown[],
  environments: [] as unknown[],
  globals: [] as unknown[],
}))
vi.mock("~/kernel/store", () => ({
  Store: {
    get: async (_namespace: string, key: string) => ({
      _tag: "Right",
      right: local.values.get(key),
    }),
    set: async (_namespace: string, key: string, value: unknown) => {
      local.values.set(key, value)
      return { _tag: "Right" }
    },
  },
}))
vi.mock("~/newstore/collections", () => ({
  restCollectionStore: { value: { state: local.collections } },
  setRESTCollections: vi.fn(),
}))
vi.mock("~/newstore/environments", () => ({
  environmentsStore: {
    value: {
      environments: local.environments,
      globals: { variables: local.globals },
    },
  },
}))
vi.mock("~/services/persistence", () => ({
  STORE_KEYS: {},
  STORE_NAMESPACE: "workspace",
}))
vi.mock("~/helpers/clientLocalVariables", () => ({}))
vi.mock("~/modules/dioc", () => ({}))
vi.mock("~/services/current-environment-value.service", () => ({}))
vi.mock("~/services/secret-environment.service", () => ({}))
vi.mock("~/helpers/load-test/runner", () => ({
  LOAD_TEST_LIMITS: { concurrency: 10, requests: 100, durationSeconds: 60 },
}))
vi.mock("~/helpers/rest/default", () => ({}))

describe("native documentation publication", () => {
  it("renders an escaped snapshot across collections with stable request anchors", async () => {
    const publicRequest = {
      ...getDefaultRESTRequest(),
      _ref_id: "include",
      name: "Public",
      endpoint: "https://example.test/<<prefix>>/<<API_KEY>>",
      description: '<script>alert("test")</script>',
    }
    local.collections.push({
      _ref_id: "root",
      name: "Workspace",
      requests: [],
      folders: [
        {
          _ref_id: "child",
          name: "Subgroup",
          folders: [],
          requests: [
            publicRequest,
            {
              ...getDefaultRESTRequest(),
              _ref_id: "exclude",
              name: "Unpublished request",
            },
          ],
        },
      ],
    })
    local.collections.push({
      _ref_id: "other",
      name: "Another collection",
      folders: [],
      requests: [
        {
          ...getDefaultRESTRequest(),
          _ref_id: "other-request",
          name: "Other request",
        },
      ],
    })
    const input = {
      title: "Example",
      requestIDs: ["include", "other-request"],
    }
    expect(localPublicationCatalog().folders.map(({ id }) => id)).toEqual([
      "root",
      "other",
    ])
    const saved = await saveLocalPublication("id", input, false)
    expect(
      localPublicationDetails(saved, "http://127.0.0.1:3000/docs/id").requests
    ).toMatchObject([
      { id: "include", name: "Public", path: ["Workspace", "Subgroup"] },
      {
        id: "other-request",
        name: "Other request",
        path: ["Another collection"],
      },
    ])
    const response = await publishedDocumentation("id")
    expect(typeof response).toBe("object")
    if (typeof response === "string") throw new Error("Expected HTML")
    const document = new DOMParser().parseFromString(response.html, "text/html")
    expect(
      document.querySelector('a[href="#doc-item-include"]')?.textContent
    ).toBe("Public")
    expect(document.getElementById("doc-item-include")?.textContent).toContain(
      '<script>alert("test")</script>'
    )
    expect(document.querySelector("script")).toBeNull()
    expect(document.getElementById("doc-item-other-request")).not.toBeNull()
    expect(document.querySelector("nav")?.textContent).toContain("Workspace")
    expect(document.querySelector("nav")?.textContent).toContain(
      "Another collection"
    )
    expect(document.body.textContent).not.toContain("Unpublished request")

    await expect(
      saveLocalPublication("id", { ...input, requestIDs: ["outside"] }, true)
    ).rejects.toThrow("no longer available")
    expect(await publishedDocumentation("id")).toEqual(response)

    publicRequest.description = "Latest description"
    await expect(refreshLocalPublicationSnapshot(saved)).resolves.toBe(true)
    const refreshed = await publishedDocumentation("id")
    if (typeof refreshed === "string") throw new Error("Expected HTML")
    expect(refreshed.html).toContain("Latest description")
    expect(refreshed.html).toContain('id="doc-item-other-request"')
    expect(refreshed.html).not.toContain("Unpublished request")

    await saveLocalPublication(
      "one-collection",
      { ...input, requestIDs: ["include"] },
      false
    )
    const flattened = await publishedDocumentation("one-collection")
    if (typeof flattened === "string") throw new Error("Expected HTML")
    const single = new DOMParser().parseFromString(flattened.html, "text/html")
    expect(single.querySelector("h1")?.textContent).toBe(input.title)
    expect(single.body.textContent).not.toContain("Workspace")
    expect(single.querySelector("h2")?.textContent).toBe("Subgroup")
    expect(single.getElementById("doc-item-include")).not.toBeNull()

    local.environments.push({
      id: "env-1",
      name: "Staging",
      variables: [
        {
          key: "prefix",
          initialValue: "default",
          currentValue: "staging",
          secret: false,
        },
        {
          key: "API_KEY",
          initialValue: "private",
          currentValue: "private",
          secret: true,
        },
      ],
    })
    local.globals.push({
      key: "prefix",
      initialValue: "global-default",
      currentValue: "",
      secret: false,
    })
    const linked = await saveLocalPublication(
      "one-collection",
      { ...input, requestIDs: ["include"], environmentID: "env-1" },
      true
    )
    expect(linked.environmentName).toBe("Staging")
    expect(
      localPublicationDetails(
        linked,
        "http://127.0.0.1:3000/docs/one-collection",
        true
      ).variables
    ).toEqual([
      { key: "API_KEY", secret: true, uses: [{ id: "include" }] },
      {
        key: "prefix",
        secret: false,
        uses: [{ id: "include", value: "staging" }],
      },
    ])
    expect(linked.publicationHTML).toContain("/staging/&lt;&lt;API_KEY&gt;&gt;")
    expect(linked.publicationHTML).not.toContain("private")
    const cleared = await saveLocalPublication(
      "one-collection",
      { ...input, requestIDs: ["include"], environmentID: null },
      true
    )
    expect(cleared.environmentID).toBeNull()
    expect(cleared.publicationHTML).toContain("/global-default/")

    const override = await saveLocalPublication(
      "one-collection",
      {
        ...input,
        requestIDs: ["include"],
        variableSettings: [
          {
            key: "prefix",
            requests: [{ id: "include", value: "published-example" }],
          },
        ],
      },
      true
    )
    expect(override.publicationHTML).toContain("/published-example/")
    expect(override.variableSettings).toEqual([
      {
        key: "prefix",
        requests: [{ id: "include", value: "published-example" }],
      },
    ])
    publicRequest.description = "After variable refresh"
    await expect(refreshLocalPublicationSnapshot(override)).resolves.toBe(true)
    const withOverride = await publishedDocumentation("one-collection")
    if (typeof withOverride === "string") throw new Error("Expected HTML")
    expect(withOverride.html).toContain("/published-example/")
    expect(withOverride.html).toContain("After variable refresh")
  })
})
