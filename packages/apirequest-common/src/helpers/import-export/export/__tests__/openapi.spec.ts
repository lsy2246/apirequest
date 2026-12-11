import { describe, expect, it } from "vitest"
import {
  makeRESTRequest,
  getDefaultRESTRequest,
  makeCollection,
  makeHoppRESTResponseOriginalRequest,
  HoppCollection,
  HoppRESTRequest,
  HoppRESTRequestResponse,
} from "@apirequest/data"
import * as E from "fp-ts/Either"
import { OpenAPI } from "openapi-types"
import SwaggerParser from "@apidevtools/swagger-parser"
import { hoppCollectionToOpenAPI, hoppCollectionsToOpenAPI } from "../openapi"

function buildCollection(
  overrides: Partial<Parameters<typeof makeCollection>[0]> = {}
) {
  return makeCollection({
    name: "Test Collection",
    requests: [],
    folders: [],
    auth: { authType: "inherit", authActive: true },
    headers: [],
    variables: [],
    description: null,
    preRequestScript: "",
    testScript: "",
    ...overrides,
  } as Parameters<typeof makeCollection>[0])
}

function buildRequest(
  overrides: Partial<Parameters<typeof makeRESTRequest>[0]> = {}
) {
  const base = getDefaultRESTRequest()
  return makeRESTRequest({
    ...base,
    ...overrides,
  } as Parameters<typeof makeRESTRequest>[0])
}

describe("hoppCollectionToOpenAPI", () => {
  it("produces a valid OpenAPI 3.1.0 document structure", () => {
    const collection = buildCollection({ name: "My API" })
    const { doc } = hoppCollectionToOpenAPI(collection)

    expect(doc.openapi).toBe("3.1.0")
    expect(doc.info.title).toBe("My API")
    expect(doc.info.version).toBe("1.0.0")
    expect(doc.paths).toBeDefined()
  })

  it("includes collection description in info", () => {
    const collection = buildCollection({
      name: "My API",
      description: "A test API",
    })
    const { doc } = hoppCollectionToOpenAPI(collection)

    expect(doc.info.description).toBe("A test API")
  })

  it("omits description when null", () => {
    const collection = buildCollection({ description: null })
    const { doc } = hoppCollectionToOpenAPI(collection)

    expect(doc.info.description).toBeUndefined()
  })

  describe("requests and paths", () => {
    it("converts a root-level GET request", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get Users",
            method: "GET",
            endpoint: "https://api.example.com/users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/users"]).toBeDefined()
      expect(doc.paths!["/users"]!.get).toBeDefined()
      expect(doc.paths!["/users"]!.get!.summary).toBe("Get Users")
      expect(doc.paths!["/users"]!.get!.operationId).toBe("Get_Users")
    })

    it("extracts server URL from endpoint", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get Users",
            endpoint: "https://api.example.com/users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.servers).toEqual([{ url: "https://api.example.com" }])
    })

    it("deduplicates server URLs", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get Users",
            endpoint: "https://api.example.com/users",
          }),
          buildRequest({
            name: "Get Posts",
            endpoint: "https://api.example.com/posts",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.servers).toHaveLength(1)
    })

    it("handles relative paths (no server)", () => {
      const collection = buildCollection({
        requests: [buildRequest({ name: "Test", endpoint: "/api/test" })],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.servers).toBeUndefined()
      expect(doc.paths!["/api/test"]).toBeDefined()
    })

    it("converts template variables <<var>> to {var}", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get User",
            endpoint: "https://api.example.com/users/<<id>>",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/users/{id}"]).toBeDefined()
    })

    it("auto-generates path params for template variables without requestVariables", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get User",
            endpoint: "https://api.example.com/users/<<id>>/posts/<<postId>>",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/users/{id}/posts/{postId}"]!.get!
        .parameters as any[]

      const pathParams = params.filter((p: any) => p.in === "path")
      expect(pathParams).toHaveLength(2)
      expect(pathParams).toContainEqual(
        expect.objectContaining({ name: "id", in: "path", required: true })
      )
      expect(pathParams).toContainEqual(
        expect.objectContaining({ name: "postId", in: "path", required: true })
      )
    })

    it("does not duplicate path params already defined in requestVariables", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get User",
            endpoint: "https://api.example.com/users/<<id>>",
            requestVariables: [{ key: "id", value: "123", active: true }],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/users/{id}"]!.get!.parameters as any[]

      const pathParams = params.filter((p: any) => p.in === "path")
      expect(pathParams).toHaveLength(1)
      expect(pathParams[0].example).toBe("123")
    })

    it("deduplicates operationIds for requests with the same name", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get Users",
            method: "GET",
            endpoint: "https://api.example.com/users",
          }),
          buildRequest({
            name: "Get Users",
            method: "POST",
            endpoint: "https://api.example.com/users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/users"]!.get!.operationId).toBe("Get_Users")
      expect(doc.paths!["/users"]!.post!.operationId).toBe("Get_Users_2")
    })

    it("falls back to method_path operationId when name is all special characters", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "!!!",
            method: "GET",
            endpoint: "https://api.example.com/users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/users"]!.get!.operationId).toBe("get_users")
    })

    it("maps multiple HTTP methods to the same path", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get Users",
            method: "GET",
            endpoint: "https://api.example.com/users",
          }),
          buildRequest({
            name: "Create User",
            method: "POST",
            endpoint: "https://api.example.com/users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/users"]!.get).toBeDefined()
      expect(doc.paths!["/users"]!.post).toBeDefined()
    })

    it("includes request description when present", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get Users",
            endpoint: "https://api.example.com/users",
            description: "Fetches all users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/users"]!.get!.description).toBe("Fetches all users")
    })
  })

  describe("parameters", () => {
    it("converts active query params", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Search",
            endpoint: "https://api.example.com/search",
            params: [
              { key: "q", value: "test", active: true, description: "" },
              {
                key: "inactive",
                value: "skip",
                active: false,
                description: "",
              },
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/search"]!.get!.parameters as any[]

      expect(params).toHaveLength(1)
      expect(params[0]).toMatchObject({
        name: "q",
        in: "query",
        example: "test",
      })
    })

    it("converts active headers", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
            headers: [
              { key: "X-Custom", value: "val", active: true, description: "" },
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/test"]!.get!.parameters as any[]

      expect(params).toHaveLength(1)
      expect(params[0]).toMatchObject({
        name: "X-Custom",
        in: "header",
        example: "val",
      })
    })

    it("converts path variables as required", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get User",
            endpoint: "https://api.example.com/users/<<id>>",
            requestVariables: [{ key: "id", value: "123", active: true }],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/users/{id}"]!.get!.parameters as any[]

      const pathParam = params.find((p: any) => p.in === "path")
      expect(pathParam).toMatchObject({
        name: "id",
        in: "path",
        required: true,
        example: "123",
      })
    })

    it("omits parameters when none are active", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
            params: [
              { key: "skip", value: "me", active: false, description: "" },
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/test"]!.get!.parameters).toBeUndefined()
    })
  })

  describe("request body", () => {
    it("converts JSON body with parsed example", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Create User",
            method: "POST",
            endpoint: "https://api.example.com/users",
            body: {
              contentType: "application/json",
              body: '{"name":"John"}',
            },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const reqBody = doc.paths!["/users"]!.post!.requestBody as any

      expect(reqBody.content["application/json"].example).toEqual({
        name: "John",
      })
    })

    it("handles invalid JSON body gracefully", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            method: "POST",
            endpoint: "https://api.example.com/test",
            body: {
              contentType: "application/json",
              body: "not json",
            },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const reqBody = doc.paths!["/test"]!.post!.requestBody as any

      expect(reqBody.content["application/json"].example).toBe("not json")
    })

    it("converts multipart/form-data body", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Upload",
            method: "POST",
            endpoint: "https://api.example.com/upload",
            body: {
              contentType: "multipart/form-data",
              body: [
                {
                  key: "file",
                  value: "",
                  active: true,
                  isFile: true,
                },
                {
                  key: "name",
                  value: "test",
                  active: true,
                  isFile: false,
                },
                {
                  key: "inactive",
                  value: "skip",
                  active: false,
                  isFile: false,
                },
              ],
            },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const schema = (doc.paths!["/upload"]!.post!.requestBody as any).content[
        "multipart/form-data"
      ].schema

      expect(schema.properties.file).toEqual({
        type: "string",
        format: "binary",
      })
      expect(schema.properties.name).toEqual({
        type: "string",
        example: "test",
      })
      expect(schema.properties.inactive).toBeUndefined()
    })

    it("converts form-urlencoded body", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Login",
            method: "POST",
            endpoint: "https://api.example.com/login",
            body: {
              contentType: "application/x-www-form-urlencoded",
              // APIRequest persists urlencoded bodies as RawKeyValue
              // (`key: value` per line) — match the on-disk format.
              body: "username: admin\npassword: secret",
            },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const schema = (doc.paths!["/login"]!.post!.requestBody as any).content[
        "application/x-www-form-urlencoded"
      ].schema

      expect(schema.properties.username).toEqual({
        type: "string",
        example: "admin",
      })
      expect(schema.properties.password).toEqual({
        type: "string",
        example: "secret",
      })
    })

    it("converts plain text body", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Send Text",
            method: "POST",
            endpoint: "https://api.example.com/text",
            body: { contentType: "text/plain", body: "Hello world" },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const reqBody = doc.paths!["/text"]!.post!.requestBody as any

      expect(reqBody.content["text/plain"].example).toBe("Hello world")
    })

    it("omits requestBody when contentType is null", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get",
            endpoint: "https://api.example.com/test",
            body: { contentType: null, body: null },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/test"]!.get!.requestBody).toBeUndefined()
    })
  })

  describe("collection-level headers", () => {
    it("includes collection-level headers in operation parameters", () => {
      const collection = buildCollection({
        headers: [
          {
            key: "X-Global",
            value: "global-val",
            active: true,
            description: "",
          },
        ],
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/test"]!.get!.parameters as any[]

      expect(params).toContainEqual(
        expect.objectContaining({
          name: "X-Global",
          in: "header",
          example: "global-val",
        })
      )
    })

    it("request headers override collection headers (case-insensitive)", () => {
      const collection = buildCollection({
        headers: [
          {
            key: "X-Custom",
            value: "collection-val",
            active: true,
            description: "",
          },
        ],
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
            headers: [
              {
                key: "x-custom",
                value: "request-val",
                active: true,
                description: "",
              },
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/test"]!.get!.parameters as any[]

      const headerParams = params.filter((p: any) => p.in === "header")
      expect(headerParams).toHaveLength(1)
      expect(headerParams[0].example).toBe("request-val")
    })
  })

  describe("folders and tags", () => {
    it("creates tags from folders", () => {
      const collection = buildCollection({
        folders: [
          buildCollection({
            name: "Users",
            requests: [
              buildRequest({
                name: "List Users",
                endpoint: "https://api.example.com/users",
              }),
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.tags).toContainEqual({ name: "Users" })
      expect(doc.paths!["/users"]!.get!.tags).toEqual(["Users"])
    })

    it("creates nested tag paths for nested folders", () => {
      const collection = buildCollection({
        folders: [
          buildCollection({
            name: "API",
            folders: [
              buildCollection({
                name: "Users",
                requests: [
                  buildRequest({
                    name: "List",
                    endpoint: "https://api.example.com/users",
                  }),
                ],
              }),
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.tags).toContainEqual({ name: "API" })
      expect(doc.tags).toContainEqual({ name: "API/Users" })
      expect(doc.paths!["/users"]!.get!.tags).toEqual(["API/Users"])
    })

    it("root-level requests have no tags", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Health",
            endpoint: "https://api.example.com/health",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/health"]!.get!.tags).toBeUndefined()
      expect(doc.tags).toBeUndefined()
    })
  })

  describe("responses", () => {
    it("generates default 200 response when no responses saved", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
            responses: {},
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/test"]!.get!.responses).toEqual({
        "200": { description: "Successful response" },
      })
    })

    it("converts saved responses with body and headers", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
            responses: {
              resp1: {
                name: "Success",
                code: 200,
                status: "OK",
                headers: [
                  { key: "Content-Type", value: "application/json" },
                  { key: "X-Request-Id", value: "abc" },
                ],
                body: '{"result":"ok"}',
              } as any,
            },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const resp = doc.paths!["/test"]!.get!.responses["200"] as any

      expect(resp.description).toBe("Success")
      expect(resp.headers["X-Request-Id"].example).toBe("abc")
      expect(resp.content["application/json"].example).toEqual({
        result: "ok",
      })
    })

    it("falls back to default 200 when every saved response has a null code", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
            responses: {
              resp1: {
                name: "draft",
                code: null,
                status: "",
                headers: [],
                body: "",
              } as any,
            },
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.paths!["/test"]!.get!.responses).toEqual({
        "200": { description: "Successful response" },
      })
    })
  })

  describe("dropped output", () => {
    it("drops duplicate (path, method) operations — first wins", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "First",
            method: "GET",
            endpoint: "https://api.example.com/users",
          }),
          buildRequest({
            name: "Second",
            method: "GET",
            endpoint: "https://api.example.com/users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/users"]!.get!.summary).toBe("First")
    })

    it("skips operations with HTTP methods OpenAPI does not support", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Connect Tunnel",
            method: "CONNECT",
            endpoint: "https://api.example.com/tunnel",
          }),
          buildRequest({
            name: "Get Users",
            method: "GET",
            endpoint: "https://api.example.com/users",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/tunnel"]).toBeUndefined()
      expect(doc.paths!["/users"]).toBeDefined()
    })
  })

  describe("path template variables (regression)", () => {
    // These tests document the BLOCKER fix: the WHATWG URL parser
    // percent-encodes `{}` to `%7B%7D` in pathnames. The converter must
    // decode those back so OpenAPI path parameters land correctly.
    it("preserves {var} placeholders that the URL parser percent-encoded", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get",
            endpoint: "https://api.example.com/users/{id}",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.paths!["/users/{id}"]).toBeDefined()
    })

    it("converts <<var>> in absolute URLs to {var} after URL parsing", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get",
            endpoint: "https://api.example.com/users/<<id>>/posts/<<postId>>",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.paths!["/users/{id}/posts/{postId}"]).toBeDefined()
    })

    it("preserves intentionally percent-encoded path segments (e.g. %2F)", () => {
      // Regression: an over-eager decodeURIComponent on the whole pathname
      // would turn `%2F` into a literal `/`, splitting a single segment in two.
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get",
            endpoint: "https://api.example.com/files/a%2Fb/info",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.paths!["/files/a%2Fb/info"]).toBeDefined()
      expect(doc.paths!["/files/a/b/info"]).toBeUndefined()
    })

    it("strips fragments from relative endpoints", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({ name: "Get", endpoint: "/users/list#section" }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.paths!["/users/list"]).toBeDefined()
      expect(doc.paths!["/users/list#section"]).toBeUndefined()
    })

    it("treats a leading <<var>> as the server, not as a path segment", () => {
      // Regression: `<<baseUrl>>/pets/9704` was previously kept whole inside
      // the path, then importer-side double-prefixed `<<baseUrl>>` on round-trip.
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Get pet",
            endpoint: "<<baseUrl>>/pets/9704",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)

      expect(doc.paths!["/pets/9704"]).toBeDefined()
      // The leading variable lands in servers, not in any path key
      expect(doc.paths!["/<<baseUrl>>/pets/9704"]).toBeUndefined()
      expect(doc.paths!["/{baseUrl}/pets/9704"]).toBeUndefined()
      expect(doc.servers).toEqual([{ url: "<<baseUrl>>" }])
    })

    it("handles a bare leading <<var>> with no path", () => {
      const collection = buildCollection({
        requests: [buildRequest({ name: "Root", endpoint: "<<baseUrl>>" })],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.paths!["/"]).toBeDefined()
      expect(doc.servers).toEqual([{ url: "<<baseUrl>>" }])
    })

    it("resolves a leading <<var>> to its collection-variable value in servers", () => {
      // Regression: previously the doc shipped `servers: [{ url: "<<baseUrl>>" }]`
      // even when the collection knew the actual host. OpenAPI consumers can't
      // resolve APIRequest placeholders, so we substitute the value here.
      const collection = buildCollection({
        variables: [
          {
            key: "baseUrl",
            initialValue: "https://api.petstore.com",
            currentValue: "https://api.petstore.com",
            secret: false,
          },
        ],
        requests: [
          buildRequest({
            name: "Get pet",
            endpoint: "<<baseUrl>>/pets/9704",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.servers).toEqual([{ url: "https://api.petstore.com" }])
      expect(doc.paths!["/pets/9704"]).toBeDefined()
    })

    it("works for any variable name, not only baseUrl", () => {
      const collection = buildCollection({
        variables: [
          {
            key: "petstoreHost",
            initialValue: "https://api.petstore.com",
            currentValue: "https://api.petstore.com",
            secret: false,
          },
        ],
        requests: [
          buildRequest({
            name: "Get pet",
            endpoint: "<<petstoreHost>>/pets/9704",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.servers).toEqual([{ url: "https://api.petstore.com" }])
    })

    it("does not leak secret variables into the exported servers", () => {
      const collection = buildCollection({
        variables: [
          {
            key: "secretHost",
            initialValue: "https://internal.example.com",
            currentValue: "https://internal.example.com",
            secret: true,
          },
        ],
        requests: [
          buildRequest({
            name: "Get",
            endpoint: "<<secretHost>>/api/x",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      // Falls back to the placeholder so the user can see something is off,
      // rather than embedding a secret value into the spec.
      expect(doc.servers).toEqual([{ url: "<<secretHost>>" }])
    })

    it("falls back to placeholder when no matching variable exists", () => {
      const collection = buildCollection({
        variables: [],
        requests: [
          buildRequest({
            name: "Get",
            endpoint: "<<unknown>>/path",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.servers).toEqual([{ url: "<<unknown>>" }])
    })

    it("uses currentValue, falling back to initialValue", () => {
      const collection = buildCollection({
        variables: [
          {
            key: "baseUrl",
            initialValue: "https://prod.example.com",
            currentValue: "https://staging.example.com",
            secret: false,
          },
        ],
        requests: [buildRequest({ name: "Get", endpoint: "<<baseUrl>>/x" })],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.servers).toEqual([{ url: "https://staging.example.com" }])
    })

    it("a deeper folder variable overrides a collection variable", () => {
      const collection = buildCollection({
        variables: [
          {
            key: "baseUrl",
            initialValue: "https://prod.example.com",
            currentValue: "https://prod.example.com",
            secret: false,
          },
        ],
        folders: [
          buildCollection({
            name: "Sandbox",
            variables: [
              {
                key: "baseUrl",
                initialValue: "https://sandbox.example.com",
                currentValue: "https://sandbox.example.com",
                secret: false,
              },
            ],
            requests: [
              buildRequest({ name: "Get", endpoint: "<<baseUrl>>/x" }),
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.servers).toEqual([{ url: "https://sandbox.example.com" }])
    })
  })

  describe("URL query string handling", () => {
    it("extracts query params from absolute URL into operation parameters", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Search",
            endpoint: "https://api.example.com/search?q=hello&limit=10",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/search"]!.get!.parameters as any[]

      // path key has no `?`
      expect(doc.paths!["/search?q=hello&limit=10"]).toBeUndefined()
      const queryParams = params.filter((p: any) => p.in === "query")
      expect(queryParams).toContainEqual(
        expect.objectContaining({ name: "q", example: "hello" })
      )
      expect(queryParams).toContainEqual(
        expect.objectContaining({ name: "limit", example: "10" })
      )
    })

    it("strips query string from a relative endpoint and exposes its params", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Filter",
            endpoint: "/users?active=true",
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      expect(doc.paths!["/users"]).toBeDefined()
      // path key must not contain `?`
      expect(doc.paths!["/users?active=true"]).toBeUndefined()
      const params = doc.paths!["/users"]!.get!.parameters as any[]
      const queryParams = params.filter((p: any) => p.in === "query")
      expect(queryParams).toContainEqual(
        expect.objectContaining({ name: "active", example: "true" })
      )
    })

    it("explicit request.params take precedence over duplicates in URL", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Search",
            endpoint: "https://api.example.com/search?q=from-url",
            params: [
              {
                key: "q",
                value: "from-explicit",
                active: true,
                description: "",
              },
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/search"]!.get!.parameters as any[]
      const queryParams = params.filter((p: any) => p.in === "query")
      expect(queryParams).toHaveLength(1)
      expect(queryParams[0].example).toBe("from-explicit")
    })
  })

  describe("parameter de-duplication", () => {
    it("dedupes duplicate query params (first wins)", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/test",
            params: [
              { key: "page", value: "1", active: true, description: "" },
              { key: "page", value: "2", active: true, description: "" },
            ],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/test"]!.get!.parameters as any[]
      const queryParams = params.filter((p: any) => p.in === "query")
      expect(queryParams).toHaveLength(1)
      expect(queryParams[0].example).toBe("1")
    })

    it("dedupes duplicate path params introduced both via requestVariables and path", () => {
      const collection = buildCollection({
        requests: [
          buildRequest({
            name: "Test",
            endpoint: "https://api.example.com/users/<<id>>/posts/<<id>>",
            requestVariables: [{ key: "id", value: "42", active: true }],
          }),
        ],
      })
      const { doc } = hoppCollectionToOpenAPI(collection)
      const params = doc.paths!["/users/{id}/posts/{id}"]!.get!
        .parameters as any[]
      const pathParams = params.filter((p: any) => p.in === "path")
      expect(pathParams).toHaveLength(1)
      expect(pathParams[0].name).toBe("id")
    })
  })


})

// Round-trip audit: HoppCollection -> OpenAPI 3.1 -> HoppCollection.
// Tests labelled `LOSSY` document a known and disclosed loss; tests without
// that label assert exact preservation. New regressions surfaced by the
// audit land here.

const buildResponse = (
  overrides: {
    name?: string
    code?: number
    status?: string
    headers?: Array<{ key: string; value: string }>
    body?: string
  } = {}
): HoppRESTRequestResponse =>
  ({
    name: "Success",
    code: 200,
    status: "OK",
    headers: [],
    body: "",
    ...overrides,
    originalRequest: makeHoppRESTResponseOriginalRequest({
      name: "Test",
      method: "GET",
      endpoint: "https://api.example.com/test",
      params: [],
      headers: [],
      body: { contentType: null, body: null },
      requestVariables: [],
    }),
  }) as HoppRESTRequestResponse

const buildColl = (
  overrides: Partial<Parameters<typeof makeCollection>[0]> = {}
) =>
  makeCollection({
    name: "Round Trip",
    requests: [],
    folders: [],
    auth: { authType: "inherit", authActive: true },
    headers: [],
    variables: [],
    description: null,
    preRequestScript: "",
    testScript: "",
    ...overrides,
  } as Parameters<typeof makeCollection>[0])

const buildReq = (
  overrides: Partial<Parameters<typeof makeRESTRequest>[0]> = {}
) =>
  makeRESTRequest({
    name: "Test",
    method: "GET",
    endpoint: "https://api.example.com/test",
    params: [],
    headers: [],
    preRequestScript: "",
    testScript: "",
    body: { contentType: null, body: null },
    requestVariables: [],
    responses: {},
    description: null,
    ...overrides,
  } as Parameters<typeof makeRESTRequest>[0])

// `HoppCollection["requests"]` is a union of REST and GQL; every fixture below
// builds REST. These accessors narrow the union so tests can read REST-only
// fields (`requestVariables`, `responses`, `method`) without per-call casts.
const restRequestsOf = (c: HoppCollection | undefined): HoppRESTRequest[] =>
  (c?.requests ?? []) as HoppRESTRequest[]

const firstReq = (c: HoppCollection): HoppRESTRequest | undefined => {
  const direct = restRequestsOf(c)[0]
  if (direct) return direct
  const inFolder = restRequestsOf(c.folders[0])[0]
  if (inFolder) return inFolder
  return restRequestsOf(c.folders[0]?.folders[0])[0]
}

// Validates the exported doc against the OpenAPI 3.1 spec via SwaggerParser.
// Catches output that's structurally invalid even if our own importer is lenient.
describe("exported doc validates against OpenAPI 3.1 spec", () => {
  const validate = async (collection: HoppCollection) => {
    const { doc } = hoppCollectionToOpenAPI(collection)
    // SwaggerParser mutates input; clone first.
    const cloned = JSON.parse(JSON.stringify(doc))
    await SwaggerParser.validate(cloned)
  }

  it("a minimal collection produces a valid OpenAPI 3.1 doc", async () => {
    await expect(
      validate(
        buildColl({
          requests: [buildReq({ endpoint: "https://api.example.com/pets" })],
        })
      )
    ).resolves.not.toThrow()
  })

  it("a collection with headers and body validates", async () => {
    await expect(
      validate(
        buildColl({
          requests: [
            buildReq({
              method: "POST",
              endpoint: "https://api.example.com/pets",
              headers: [
                {
                  key: "X-Custom",
                  value: "abc",
                  active: true,
                  description: "",
                },
              ],
              params: [
                {
                  key: "draft",
                  value: "true",
                  active: true,
                  description: "",
                },
              ],
              body: {
                contentType: "application/json",
                body: '{"name":"Buddy"}',
              },
            }),
          ],
        })
      )
    ).resolves.not.toThrow()
  })

  it("a collection with nested folders validates", async () => {
    await expect(
      validate(
        buildColl({
          folders: [
            buildColl({
              name: "API",
              folders: [
                buildColl({
                  name: "Users",
                  requests: [
                    buildReq({
                      name: "List",
                      endpoint: "https://api.example.com/users",
                    }),
                  ],
                }),
              ],
            }),
          ],
        })
      )
    ).resolves.not.toThrow()
  })

  it("a collection that resolves a baseUrl variable validates (no <<>> in spec output)", async () => {
    await expect(
      validate(
        buildColl({
          variables: [
            {
              key: "baseUrl",
              initialValue: "https://api.example.com",
              currentValue: "https://api.example.com",
              secret: false,
            },
          ],
          requests: [buildReq({ endpoint: "<<baseUrl>>/pets" })],
        })
      )
    ).resolves.not.toThrow()
  })

  it("a collection with path collisions validates with x-apirequest-dropped-requests present", async () => {
    await expect(
      validate(
        buildColl({
          requests: [
            buildReq({
              name: "Kept",
              method: "GET",
              endpoint: "https://api.example.com/items",
            }),
            buildReq({
              name: "Dropped",
              method: "GET",
              endpoint: "https://api.example.com/items",
            }),
          ],
        })
      )
    ).resolves.not.toThrow()
  })

  it("a multi-collection workspace doc validates with x-apirequest-workspace-root present", async () => {
    const collections = [
      buildColl({
        name: "ColA",
        requests: [
          buildReq({ name: "A", endpoint: "https://api.example.com/a" }),
        ],
      }),
      buildColl({
        name: "ColB",
        requests: [
          buildReq({ name: "B", endpoint: "https://api.example.com/b" }),
        ],
      }),
    ]
    const { doc } = hoppCollectionsToOpenAPI("WS", collections)
    const cloned = JSON.parse(JSON.stringify(doc))
    await expect(SwaggerParser.validate(cloned)).resolves.not.toThrow()
  })

  it("a workspace with nested folders + path collisions validates with both markers present", async () => {
    const collections = [
      buildColl({
        name: "ColA",
        folders: [
          buildColl({
            name: "API",
            requests: [
              buildReq({
                name: "Kept",
                method: "GET",
                endpoint: "https://api.example.com/items",
              }),
              buildReq({
                name: "Dropped",
                method: "GET",
                endpoint: "https://api.example.com/items",
              }),
            ],
          }),
        ],
      }),
    ]
    const { doc } = hoppCollectionsToOpenAPI("WS", collections)
    const cloned = JSON.parse(JSON.stringify(doc))
    await expect(SwaggerParser.validate(cloned)).resolves.not.toThrow()
  })
})

// Test fixtures intentionally use permissively-typed OpenAPI documents so we
// can build minimal docs without satisfying every required field.
type DocOverrides = {
  paths: Record<string, unknown>
  info?: { title?: string; description?: string; version?: string }
  tags?: Array<{ name: string; description?: string }>
  [extension: `x-${string}`]: unknown
}

const buildOpenAPIDoc = (overrides: DocOverrides): OpenAPI.Document =>
  ({
    openapi: "3.1.0",
    info: { title: "Test", version: "1.0.0" },
    ...overrides,
  }) as unknown as OpenAPI.Document

type OpStub = {
  summary: string
  operationId: string
  tags: string[]
  responses: Record<string, { description: string }>
}

const op = (tags: string[], summary: string): OpStub => ({
  summary,
  operationId: summary.replace(/\W+/g, "_"),
  tags,
  responses: { "200": { description: "ok" } },
})
