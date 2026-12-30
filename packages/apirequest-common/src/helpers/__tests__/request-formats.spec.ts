import { HoppCollection, HoppRESTReqBody } from "@apirequest/data"
import { expect, it } from "vitest"
import { parseCurlToHoppRESTReq } from "../curl"
import { getPetStoreExampleJSON } from "../mockServer/exampleCollection"

it("imports literal octet-stream cURL data into a valid binary request", () => {
  const { body } = parseCurlToHoppRESTReq(
    "curl https://example.test -H 'Content-Type: application/octet-stream' --data 'payload'"
  )
  expect(HoppRESTReqBody.parse(body).contentType).toBe(
    "application/octet-stream"
  )
  expect(body.body).toBeInstanceOf(File)
  expect(body.body).toMatchObject({ size: 7, type: "application/octet-stream" })
})

it("exports pet examples with the request and HTTP status needed to reopen them", () => {
  const collection = HoppCollection.parse(JSON.parse(getPetStoreExampleJSON()))
  expect(collection.requests).toHaveLength(5)
  for (const request of collection.requests) {
    if (!("method" in request)) throw new Error("Expected REST example")
    const [example] = Object.values(request.responses)
    expect(example.code).toBeGreaterThanOrEqual(200)
    expect(example.originalRequest).toMatchObject({
      method: request.method,
      endpoint: request.endpoint,
    })
  }
})
