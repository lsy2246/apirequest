import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getDefaultRESTRequest, getDefaultGQLRequest } from "@apirequest/data"
import { translatePublishedRequest, getPublishedDocBySlugREST, getPublishedDocOutline, getPublishedDocSection } from "../PublishedDocs"
vi.mock("~/helpers/backend/GQLClient", () => ({ runGQLQuery: vi.fn() }))
vi.mock("~/helpers/backend/operation", () => ({ backendOperation: vi.fn() }))
const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  delete window.__WORKBENCH_PUBLISHED_DOCUMENT__
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("public document startup request", () => {
  it("reuses a matching response once and fetches fresh content on the next load", async () => {
    vi.stubEnv("VITE_BACKEND_API_URL", "https://example.test/v1/")
    const url = "https://example.test/v1/published-docs/example/current/outline"
    window.__WORKBENCH_PUBLISHED_DOCUMENT__ = {
      outline: {
        url,
        response: Promise.resolve(new Response(JSON.stringify({ title: "Prefetched" }))),
      },
      section: {
        url: "https://example.test/v1/published-docs/example/current/sections/request",
        response: Promise.resolve(new Response(JSON.stringify({ type: "request" }))),
      },
    }
    expect(await getPublishedDocOutline("example", "current")()).toEqual({
      _tag: "Right",
      right: { title: "Prefetched" },
    })
    expect(await getPublishedDocSection("example", "current", "request")()).toEqual({
      _tag: "Right",
      right: { type: "request" },
    })
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ title: "Refreshed" }))
    )
    expect(await getPublishedDocOutline("example", "current")()).toEqual({
      _tag: "Right",
      right: { title: "Refreshed" },
    })
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(url)
  })

  it("ignores a response for another publication", async () => {
    vi.stubEnv("VITE_BACKEND_API_URL", "https://example.test/v1")
    window.__WORKBENCH_PUBLISHED_DOCUMENT__ = {
      outline: {
        url: "https://example.test/v1/published-docs/other/current/outline",
        response: Promise.resolve(new Response(JSON.stringify({ title: "Other" }))),
      },
    }
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ title: "Expected" }))
    )
    expect(await getPublishedDocOutline("example", "current")()).toEqual({
      _tag: "Right",
      right: { title: "Expected" },
    })
    expect(window.__WORKBENCH_PUBLISHED_DOCUMENT__?.outline).toBeUndefined()
  })
})
describe("public documentation error classification", () => {
  it.each([
    [404, "not_found"],
    [410, "not_found"],
    [401, "unauthorized"],
    [403, "unauthorized"],
    [429, "load_failed"],
    [500, "load_failed"],
    [503, "load_failed"],
  ])("classifies HTTP %s as %s", async (status, kind) => {
    fetchMock.mockResolvedValue({ ok: false, status })
    expect(await getPublishedDocBySlugREST("example")()).toEqual({
      _tag: "Left",
      left: `published_docs/${kind}`,
    })
  })
  it("recovers from a network failure on the next request", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Offline"))
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ title: "Recovered" }),
    })
    expect(await getPublishedDocBySlugREST("example", "v1")()).toEqual({
      _tag: "Left",
      left: "published_docs/load_failed",
    })
    expect(await getPublishedDocBySlugREST("example", "v1")()).toEqual({
      _tag: "Right",
      right: { title: "Recovered" },
    })
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/published-docs/example/v1")
    )
  })
  it("treats an unreadable response as a retryable load failure", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError("Invalid JSON")
      },
    })
    expect(await getPublishedDocBySlugREST("example")()).toMatchObject({
      left: "published_docs/load_failed",
    })
  })
})

it("REST 和 GraphQL 的公开示例只含响应，打开调试时使用接口定义", () => {
  for (const definition of [getDefaultRESTRequest(), getDefaultGQLRequest()]) {
    const response = { name: "ok", code: 200, headers: [], status: "OK", body: "{}" }
    const request = translatePublishedRequest({ ...definition, responses: { ok: response } })
    expect(request.responses.ok).toMatchObject(response)
    expect(definition).toMatchObject(request.responses.ok.originalRequest)
  }
})
