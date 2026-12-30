import { getDefaultRESTRequest, makeCollection } from "@apirequest/data"
import { expect, it } from "vitest"

import { collectRequestIDs } from "~/helpers/runner/selection"
import { collectCaseRequestIDs } from "../automation"

it("loads cases by server request ID when the runner uses a different ref ID", () => {
  const request = {
    ...getDefaultRESTRequest(),
    id: "server-request",
    _ref_id: "runner-ref",
  }
  const collection = makeCollection({
    description: null,
    headers: [],
    variables: [],
    auth: { authType: "inherit", authActive: true },
    preRequestScript: "",
    testScript: "",

    name: "saved plan",
    folders: [],
    requests: [request],
  })

  expect(collectRequestIDs(collection)).toEqual(["runner-ref"])
  expect(collectCaseRequestIDs(collection)).toEqual(["server-request"])
})
