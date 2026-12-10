export default [
  {
    name: "workbench.snippets.status2xx",
    script: `hopp.test("Request succeeded", () => {
  hopp.expect(hopp.response.statusCode).toBeLevel2xx()
})`,
  },
  {
    name: "workbench.snippets.body",
    script: `hopp.test("Response contains the expected field", () => {
  const body = hopp.response.body.asJSON()
  hopp.expect(body.enabled).toBe(true)
})`,
  },
  {
    name: "workbench.snippets.response_time",
    script: `hopp.test("Response time is under 500 ms", () => {
  hopp.expect(hopp.response.responseTime < 500).toBe(true)
})`,
  },
]
