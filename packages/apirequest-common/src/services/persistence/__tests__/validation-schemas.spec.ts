import { describe, expect, it } from "vitest"
import { getDefaultRESTRequest } from "@apirequest/data"

import { WORKSPACE_TABS_STATE_SCHEMA } from "../validation-schemas"

describe("restoring inherited authentication on saved request tabs", () => {
  const restore = (inheritedAuth?: unknown) =>
    WORKSPACE_TABS_STATE_SCHEMA.shape.orderedDocs.element.safeParse({
      tabID: "saved",
      doc: {
        type: "request",
        isDirty: true,
        request: { ...getDefaultRESTRequest(), name: "Unsaved changes" },
        inheritedProperties: {
          auth: { parentID: "0", parentName: "Folder", inheritedAuth },
          headers: [],
        },
      },
    })

  it("retains the draft and defaults only missing inherited auth to none", () => {
    expect(restore()).toMatchObject({
      success: true,
      data: {
        doc: {
          isDirty: true,
          request: { name: "Unsaved changes" },
          inheritedProperties: {
            auth: {
              parentName: "Folder",
              inheritedAuth: { authType: "none", authActive: true },
            },
          },
        },
      },
    })
  })

  it("preserves valid credentials and still rejects malformed auth", () => {
    const inheritedAuth = {
      authType: "bearer",
      authActive: true,
      token: "fixture",
    }
    expect(restore(inheritedAuth)).toMatchObject({
      success: true,
      data: { doc: { inheritedProperties: { auth: { inheritedAuth } } } },
    })
    expect(restore({ authType: "invalid" }).success).toBe(false)
  })
})

const originalRequest = {
  name: "Stamped GQL",
  url: "https://echo.example.com/graphql",
  headers: [],
  query: "query Hello { method }",
  variables: "{}",
  auth: { authType: "none", authActive: true },
}

const example = (stamps: Record<string, string | null>) => ({
  name: "example",
  code: 200,
  status: "OK",
  headers: [],
  body: "{}",
  originalRequest,
  ...stamps,
})

describe("WORKSPACE_TABS_STATE_SCHEMA — gql-request branch", () => {
  it("round-trips a gql-request doc with scripts, stamped examples, and the new option tabs", () => {
    const state = {
      lastActiveTabID: "gql-tab-1",
      orderedDocs: [
        {
          tabID: "gql-tab-1",
          doc: {
            type: "gql-request",
            request: {
              name: "Stamped GQL",
              url: "https://echo.example.com/graphql",
              headers: [],
              query: "query Hello { method }",
              variables: "{}",
              auth: { authType: "none", authActive: true },
              description: null,
              responses: {
                exact: example({
                  operationName: "Hello",
                  operationType: "query",
                }),
                // Wildcard stamp — the mock server canonicalizes it as null;
                // a null stamp must parse, not wipe the responses record
                wildcard: example({
                  operationName: null,
                  operationType: "query",
                }),
              },
              preRequestScript: 'pw.env.set("a", "b")',
              testScript: 'pw.test("t", () => {})',
            },
            isDirty: false,
            optionTabPreference: "tests",
            testResults: null,
            response: null,
          },
        },
      ],
    }

    const result = WORKSPACE_TABS_STATE_SCHEMA.safeParse(state)
    expect(result.success).toBe(true)
    if (result.success) {
      const doc = result.data.orderedDocs[0].doc
      if (doc.type === "gql-request") {
        expect(doc.request.preRequestScript).toBe('pw.env.set("a", "b")')
        expect(doc.request.testScript).toBe('pw.test("t", () => {})')
        expect(Object.keys(doc.request.responses ?? {})).toEqual([
          "exact",
          "wildcard",
        ])
        expect(doc.optionTabPreference).toBe("tests")
      } else {
        throw new Error("expected a gql-request doc")
      }
    }
  })
})
