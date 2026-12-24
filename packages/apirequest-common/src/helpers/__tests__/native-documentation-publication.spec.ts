import { describe, expect, it, vi } from "vitest"
import { getDefaultRESTRequest } from "@apirequest/data"
import {
  configurations,
  localPublicationCatalog,
  previewLocalPublication,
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
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (_command: string, { action }: { action: { type: string; scope: string; key: string; value: unknown } }) => {
    const key = action.scope + ":" + action.key
    if (action.type === "get") return local.values.get(key)
    if (action.type === "remove") return local.values.delete(key)
    local.values.set(key, structuredClone(action.value))
  },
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
vi.mock("~/modules/dioc", () => ({
  getService: () => ({
    getEnvironmentVariable: (id: string) => ({ key: "x", currentValue: id }),
    getSecretEnvironmentVariable: (id: string) => ({ key: "secret", value: id, initialValue: "initial" }),
  }),
}))
vi.mock("~/services/current-environment-value.service", () => ({ CurrentValueService: class {} }))
vi.mock("~/services/secret-environment.service", () => ({ SecretEnvironmentService: class {} }))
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
      body: { contentType: "multipart/form-data", body: [
        { key: "hidden", active: false, value: "disabled-body" },
        { key: "image", active: true, isFile: true, value: ["local-file"] },
        { key: "public", active: true, value: "example-body" },
      ] },
      responses: {
        example: {
          name: "Example",
          code: 201,
          status: "已创建 <订单>",
          description: "Example-only description",
          body: "{}",
          headers: [],
          originalRequest: { ...getDefaultRESTRequest(), endpoint: "https://sample.test/?key=example" },
        },
      },
      endpoint: "https://example.test/<<prefix>>/<<API_KEY>>",
      description: '<script>alert("test")</script>',
    }
    local.collections.push({
      _ref_id: "root",
      name: "Workspace",
      auth: { authType: "bearer", token: "<<PRIVATE_AUTH>>" },
      headers: [{ key: "X-Parent", value: "shared", active: true }],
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
    const preview = previewLocalPublication(input)
    expect(preview.html).not.toContain("https://sample.test/?key=example")
    expect(preview.html).toContain("X-Parent: shared")
    expect(preview.html).toContain("example-body")
    expect(preview.html).not.toContain("Example-only description")
    expect(preview.html).not.toMatch(/disabled-body|local-file|PRIVATE_AUTH/)
    const saved = await saveLocalPublication("id", input, false)
    expect(saved.publicationHTML).toBe(preview.html)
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
    expect(document.getElementById("doc-item-include")?.textContent).toContain(
      "201 · 已创建 <订单> · Example"
    )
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
    await expect(refreshLocalPublicationSnapshot(saved)).resolves.toMatchObject({ changed: true })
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
      { key: "API_KEY", secret: false, uses: [{ id: "include" }] },
      {
        key: "prefix",
        secret: false,
        uses: [{ id: "include" }],
      },
    ])
    expect(linked.publicationHTML).toContain("/default/&lt;&lt;API_KEY&gt;&gt;")
    expect(linked.publicationHTML).not.toContain("private")
    const cleared = await saveLocalPublication(
      "one-collection",
      { ...input, requestIDs: ["include"], environmentID: null },
      true
    )
    expect(cleared.environmentID).toBeNull()
    expect(cleared.publicationHTML).toContain("/&lt;&lt;prefix&gt;&gt;/")

    const override = await saveLocalPublication(
      "one-collection",
      {
        ...input,
        requestIDs: ["include"],
        variableSettings: [
          {
            key: "prefix",
            value: "published-example",
          },
        ],
      },
      true
    )
    expect(override.publicationHTML).toContain("/published-example/")
    expect(override.variableSettings).toEqual([
      {
        key: "prefix",
        value: "published-example",
      },
    ])
    publicRequest.description = "After variable refresh"
    await expect(refreshLocalPublicationSnapshot(override)).resolves.toMatchObject({ changed: true })
    const withOverride = await publishedDocumentation("one-collection")
    if (typeof withOverride === "string") throw new Error("Expected HTML")
    expect(withOverride.html).toContain("/published-example/")
    expect(withOverride.html).toContain("After variable refresh")
  })
})

it("protects old desktop snapshots and compares actual published content without storing hidden fields", async () => {
  const { updateLocalDocument } = await import("../native-workbench-config")
  const request = {
    ...getDefaultRESTRequest(), _ref_id: "orders", name: "Orders",
    endpoint: "https://private.test/orders?secret=hidden", description: "Original <script>",
  }
  local.collections.push({ _ref_id: "api", name: "API", requests: [request], folders: [] })
  const doc = await saveLocalPublication("history", {
    title: "Orders", requestIDs: ["orders"], options: { shareHistory: false, channelIDs: ["test"] },
  }, false)
  expect(doc.revisions[0].deliveries).toMatchObject([{ status: "pending", channelID: "test" }])
  await expect(publishedDocumentation(doc.id, "history/1")).rejects.toThrow()
  expect(await refreshLocalPublicationSnapshot(doc)).toEqual({ requestCount: 1, revision: 1, changed: false })
  request.endpoint = "https://private.test/orders?secret=changed"
  request.description = "Updated"
  expect(await refreshLocalPublicationSnapshot(doc)).toEqual({ requestCount: 1, revision: 2, changed: true })
  await updateLocalDocument(doc.id, current => { current.options = { shareHistory: true, channelIDs: [] } })
  const page = await publishedDocumentation(doc.id, "history/2/1")
  if (typeof page === "string") throw new Error("Expected HTML")
  expect(page.html).toContain("Original &lt;script&gt;")
  expect(page.html).toContain("Updated")
  const comparison = new DOMParser().parseFromString(page.html, "text/html").querySelector("section")!
  expect(Array.from(comparison.children, cell => cell.textContent)).toEqual([
    "Orders", "Orders",
    "请求", "GET https://private.test/orders?secret=hidden", "GET https://private.test/orders?secret=changed",
    "说明", "Original <script>", "Updated",
  ])
  expect(page.html).toContain("<details><summary>")
  expect(page.html).not.toContain("<details open")
  const full = await publishedDocumentation(doc.id, "history/2")
  if (typeof full === "string") throw new Error("Expected HTML")
  expect(full.html).toContain("<details><summary>")
  // The request shares the document title. Only the request should be expandable.
  expect(full.html.match(/<summary>Orders<\/summary>/g)).toHaveLength(1)
  expect(full.html).toContain("<b>请求</b><pre>GET https://private.test/orders?secret=changed</pre>")
  expect(full.html).not.toContain("<details open")
  expect(page.html).not.toMatch(/deliveries|eventId/)
  await expect(publishedDocumentation(doc.id, "history/3")).rejects.toThrow()
  await updateLocalDocument(doc.id, current => { current.options = { shareHistory: false, channelIDs: [] } })
  await expect(publishedDocumentation(doc.id, "history/2/1")).rejects.toThrow()
})

it("distinguishes desktop folder renames from replacing a same-named folder", async () => {
  const child = { _ref_id:"invoice-id", name:"开票", requests:[{ ...getDefaultRESTRequest(),_ref_id:"invoice-request",name:"申请发票" }], folders:[] }
  local.collections.push({ _ref_id:"billing-id", name:"财务", requests:[], folders:[child] })
  const input = { title:"账单",requestIDs:["invoice-request"],options:{shareHistory:true,channelIDs:[]} }
  await saveLocalPublication("billing",{ ...input, options: { shareHistory: false, channelIDs: [] } },false)
  child.name = "发票"
  const saved = await saveLocalPublication("billing",input,true)
  expect(saved.options).toEqual(input.options)
  const rename = await publishedDocumentation("billing","history/2/1")
  if (typeof rename === "string") throw new Error("Expected HTML")
  expect(rename.html).toContain("开票 → 发票")
  expect(rename.html).not.toContain("改名")
  expect(rename.html).not.toContain("目录信息")
  child._ref_id = "new-invoice-id"
  await saveLocalPublication("billing",{ ...input, options: undefined },true)
  const replacement = await publishedDocumentation("billing","history/3/2")
  if (typeof replacement === "string") throw new Error("Expected HTML")
  expect(replacement.html).toContain("新增 · 发票")
  expect(replacement.html).toContain("移除 · 发票")
  expect(replacement.html).not.toContain("改名")
})

it("returns device-local values only in tool reads and checks the variable key", async () => {
  const variables = [
    { key: "x", initialValue: "default", currentValue: "", secret: false },
    { key: "secret", initialValue: "", currentValue: "", secret: true },
    { key: "renamed", initialValue: "", currentValue: "", secret: true },
  ]
  local.environments.splice(0, local.environments.length, { id: "env", name: "Demo", variables })
  local.globals.splice(0, local.globals.length, ...variables)
  const result = await configurations("environment", { includeRequests: false })
  for (const id of ["env", "Global"]) {
    expect(result.find(row => row.id === id)?.data.variables).toEqual([
      { ...variables[0], currentValue: id },
      variables[1],
      variables[2],
    ])
  }
  expect((await configurations("environment"))[0].data.variables).toEqual(variables)
  expect(variables[1].currentValue).toBe("")
})

it("only includes nested request content with request access", async () => {
  const requests = [{ ...getDefaultRESTRequest(), endpoint: "/private?x=1", testScript: "check()" }]
  local.collections.splice(0, local.collections.length, {
    _ref_id: "folder", variables: [], folders: [], requests,
  })
  const [limited] = await configurations("collection", { includeRequests: false })
  const [full] = await configurations("collection", { includeRequests: true })
  expect(limited.data.requests).toBe(1)
  expect(full.data.requests).toEqual(requests)
})

it("follows complete desktop folders after saving without rewriting the published page", async () => {
  const { applyConfig } = await import("../native-workbench-config")
  const request = { ...getDefaultRESTRequest(), _ref_id: "old-ref", id: "old-id", name: "Existing" }
  const folder = { _ref_id: "follow", name: "Follow", folders: [], requests: [request] }
  local.collections.push(folder)
  const doc = await saveLocalPublication("follow-doc", {
    title: "Follow", requestIDs: ["old-id"],
  }, false)
  expect(doc.followFolderIDs).toEqual(["follow"])
  const plan = { id: "plan", config: { selectedRequestIDs: ["old-id"], selectedCaseIDs: ["a"] } }
  local.values.set("workbench.request-cases", { "old-ref": [{ id: "a" }] })
  await applyConfig({ entity: "automation", operation: "create", id: "plan" }, undefined, plan)
  folder.requests.push({ ...request, _ref_id: "new-ref", id: "new-id", name: "New API" })
  local.values.set("workbench.request-cases", {
    "old-ref": [{ id: "a" }, { id: "b" }], "new-ref": [{ id: "c" }],
  })
  const current = (await configurations("automation"))[0].data
  expect(current.config).toMatchObject({
    selectedRequestIDs: ["old-id", "new-id"], selectedCaseIDs: ["a", "b", "c"],
  })
  const snapshot = (await configurations("documentation")).find(item => item.id === doc.id)!.data
  expect(snapshot.publicationHTML).not.toContain("New API")
  expect(await refreshLocalPublicationSnapshot(snapshot)).toMatchObject({ requestCount: 2 })
  expect((await configurations("documentation")).find(item => item.id === doc.id)!.data.publicationHTML).toContain("New API")
  await applyConfig({ entity: "automation", operation: "update", id: "plan" }, current, plan)
  expect((await configurations("automation"))[0].data.config).toMatchObject({
    selectedCaseIDs: ["a"], followSelection: { folderIDs: [], requestIDs: [] },
  })
})
