import { expect, it } from "vitest"
import { HoppRESTReqBody } from "@apirequest/data"
import { applyBodyTransition } from "../BodyTransition"

it("keeps binary file selections out of text editors", () => {
  const text = { contentType: "text/plain" as const, body: "hello" }
  expect(applyBodyTransition(text, "application/json").body).toBe("hello")
  const binary = applyBodyTransition(text, "application/octet-stream")
  expect(binary.body).toBeNull()
  binary.body = new File(["hello"], "file.bin")
  expect(applyBodyTransition(binary, binary.contentType)).toBe(binary)
  expect(applyBodyTransition(binary, "text/plain").body).toBe("")
})

it("keeps form fields active across form conversions without embedding file bytes", () => {
  const fields: HoppRESTReqBody = {
    contentType: "multipart/form-data",
    body: [
      { key: "name", active: true, isFile: false, value: "Ada" },
      {
        key: "attachment",
        active: true,
        isFile: true,
        value: [new File(["private"], "x")],
      },
    ],
  }
  const encoded = applyBodyTransition(
    fields,
    "application/x-www-form-urlencoded"
  )
  expect(encoded.body).not.toContain("private")
  expect(applyBodyTransition(encoded, "multipart/form-data").body[0]).toEqual(
    fields.body[0]
  )
})
