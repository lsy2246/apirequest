export default [
  {
    name: "workbench.snippets.timestamp",
    script: `hopp.env.set("timestamp", Date.now().toString())`,
  },
  {
    name: "workbench.snippets.request_header",
    script: `hopp.request.setHeader("Accept-Language", "zh-CN")`,
  },
  {
    name: "workbench.snippets.request_body",
    script: `hopp.request.setBody({
  contentType: "application/json",
  body: JSON.stringify({ enabled: true }),
})`,
  },
]
