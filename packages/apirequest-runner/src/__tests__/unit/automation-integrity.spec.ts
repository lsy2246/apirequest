import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  getDefaultRESTRequest,
  newRequestCase,
  type RequestCase,
} from "@apirequest/data";
import { runWorkbenchAutomation as run } from "../../workbench";

const received: string[] = [];
const closed: string[] = [];
const json = '{"id":9007199254740993,"normal":23}';
const bytes = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 255]);
const server = createServer((req, res) => {
  received.push(req.url!);
  if (req.url === "/limited") {
    res.writeHead(429, { "content-type": "application/json" });
    res.write('{"error":');
    res.end('"limited"}');
  } else if (req.url?.startsWith("/events")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.once("close", () => closed.push(req.url!));
    res.write("event: token\r\ndata: first\r\n\r");
    res.write("\nevent: token\ndata: sec");
    res.write("ond\n\nevent: late\ndata: ignored\n\n");
    if (req.url === "/events/end") res.end();
  } else if (req.url === "/bytes") {
    res.writeHead(409);
    res.end(bytes);
  } else if (req.url === "/text") res.end("ab\0cd");
  else if (req.url === "/invalid-json") res.end('{"a":1}\0garbage');
  else {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(json);
  }
});
const ws = new WebSocketServer({
  server,
  verifyClient({ req }, done) {
    if (req.url === "/denied") {
      done(false, 401, '{"error":"denied"}', {
        "Content-Type": "application/json",
      });
    } else done(true);
  },
});
ws.on("connection", (socket, req) => {
  socket.on("message", (text) => socket.send(text.toString()));
  socket.on("close", (code) => closed.push(req.url + ":" + code));
});
let origin: string;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
});
afterAll(() => {
  ws.close();
  server.closeAllConnections();
  server.close();
});

function input(path: string, testScript = "", cases?: RequestCase[]) {
  return {
    collection: {
      id: "root",
      name: "Root",
      data: null,
      folders: [],
      requests: [
        {
          ...getDefaultRESTRequest(),
          id: "source",
          endpoint: origin + path,
          testScript,
        },
      ],
    },
    envs: { selected: [], global: [] },
    config: cases ? { requestCases: { source: cases } } : {},
  };
}

it("counts top-level failures and user suites named root alongside passing assertions", async () => {
  const failure = "hopp.expect(1).to.equal(2)";
  const result = await run(
    input("/", failure + ';hopp.test("root",()=>{' + failure + "})", [
      newRequestCase(),
    ])
  );
  expect(result.automation).toMatchObject({
    status: "failed",
    failedTests: 2,
    passedTests: 1,
  });
  expect(result.steps[0].assertions.map((a) => a.descriptor)).toEqual(
    expect.arrayContaining(["Top-level assertions", "root"])
  );
  expect((await run(input("/", failure))).automation.status).toBe("failed");
});

it("preserves NULs, non-UTF8 and typed arrays even for HTTP error responses", async () => {
  const result = await run(
    input(
      "/bytes",
      `
    const b = hopp.response.body.bytes()
    hopp.expect(b instanceof Uint8Array).to.equal(true)
    hopp.expect(JSON.stringify(Array.from(b))).to.equal("${JSON.stringify([...bytes])}")
    b[0] = 4
    hopp.expect(hopp.response.body.bytes()[0]).to.equal(0)
  `
    )
  );
  expect(
    result.automation,
    JSON.stringify(result.steps[0].errorDetails)
  ).toMatchObject({ status: "passed", passedTests: 3 });
  expect(result.steps[0].response).toMatchObject({
    bodyEncoding: "base64",
    body: bytes.toString("base64"),
  });
  const text = await run(
    input("/text", "hopp.expect(hopp.response.text().length).to.equal(5)")
  );
  expect(text.automation.passedTests).toBe(1);
});

it("reads all fetched bytes and rejects JSON with a NUL after the document", async () => {
  const result = await run(
    input(
      "/",
      `
    const text = await hopp.fetch("${origin}/text")
    const copy = text.clone()
    hopp.expect((await text.text()).length).to.equal(5)
    hopp.expect((await copy.text()).charCodeAt(2)).to.equal(0)
    const invalid = await hopp.fetch("${origin}/invalid-json")
    for (const response of [invalid, invalid.clone()]) {
      let rejected = false
      try { await response.json() } catch { rejected = true }
      hopp.expect(rejected).to.equal(true)
    }
  `
    )
  );
  expect(result.steps[0].errorDetails).toEqual([]);
  expect(result.automation).toMatchObject({ status: "passed", passedTests: 4 });
});

it("keeps each JSON read independent without losing large integer precision", async () => {
  const result = await run(
    input(
      "/",
      `
    const first = hopp.response.json()
    first.normal = 0
    hopp.expect(hopp.response.json().normal).to.equal(23)
    const second = hopp.response.body.asJSON()
    second.id = "changed"
    hopp.expect(hopp.response.json().id).to.equal("9007199254740993")
    hopp.expect(hopp.response.body.asJSON().normal).to.equal(23)
  `
    )
  );
  expect(result.automation).toMatchObject({ status: "passed", passedTests: 3 });
});

it("keeps exact text and distinguishes adjacent integers for JSON, scripts and ordering", async () => {
  const entry = newRequestCase();
  entry.assertions = [
    {
      id: "eq",
      target: "json",
      path: "id",
      operator: "eq",
      expected: "9007199254740992",
    },
    {
      id: "gt",
      target: "json",
      path: "id",
      operator: "gt",
      expected: "9007199254740992",
    },
    { id: "text", target: "body", path: "", operator: "eq", expected: json },
    {
      id: "type",
      target: "json",
      path: "id",
      operator: "ne",
      expected: '"9007199254740993"',
    },
  ];
  const result = await run(
    input(
      "/",
      `
    const other = await hopp.fetch("${origin}/")
    hopp.expect((await other.json()).id).to.equal("9007199254740993")
    hopp.expect(hopp.response.json().id).to.equal("9007199254740993")
    hopp.expect(hopp.response.body.asJSON().normal).to.equal(23)
  `,
      [entry]
    )
  );
  expect(result.automation).toMatchObject({ failedTests: 1, passedTests: 6 });
  expect(result.steps[0].response?.body).toBe(json);
  expect(
    result.steps[0].assertions.find((a) => a.failed)?.expectResults[0].message
  ).toContain("expected: 9007199254740992, actual: 9007199254740993");
});

it("sends repeated parameters in order after overrides and records them in the snapshot", async () => {
  const entry = newRequestCase();
  entry.overrides.params = [{ key: "page", value: "2", remove: false }];
  const data = input("/search?tag=one", "", [entry]);
  data.collection.requests[0].params = [
    { key: "tag", value: "two", description: "", active: true },
  ];
  const result = await run(data);
  expect(received.at(-1)).toBe("/search?tag=one&tag=two&page=2");
  expect(result.steps[0].requestSnapshot?.query.map((p) => p.value)).toEqual([
    "one",
    "two",
    "2",
  ]);
});

it("refreshes dataset keys without losing shared script variables", async () => {
  const data = input("/<<row>>/<<carry>>", 'hopp.env.set("carry", "kept")', [
    newRequestCase(),
  ]);
  const folder = {
    ...data.collection,
    id: "child",
    data: JSON.stringify({ shareCaseVariables: true }),
  };
  const result = await run({
    ...data,
    collection: { ...data.collection, requests: [], folders: [folder] },
    config: { ...data.config, iterations: 2, keepVariableValues: true },
    iterationData: ["A", "B"].map((v) => [
      { key: "row", initialValue: v, currentValue: v, secret: false },
    ]),
  });
  expect(result.summary.failed).toBe(0);
  expect(received.slice(-2)).toEqual(["/A/", "/B/kept"]);
});

it.each([
  ["limited", 429, "Too Many Requests"],
  ["denied", 401, "Unauthorized"],
] as const)(
  "exposes the HTTP response for /%s to assertions and scripts",
  async (reason, status, statusText) => {
    const entry = newRequestCase();
    entry.stream =
      status === 429
        ? { type: "sse", event: "token", occurrence: 1 }
        : { type: "websocket", protocols: [], steps: [{ action: "receive" }] };
    entry.assertions[0].expected = String(status);
    entry.assertions.push(
      {
        id: "error",
        target: "json",
        path: "error",
        operator: "eq",
        expected: reason,
      },
      {
        id: "type",
        target: "header",
        path: "content-type",
        operator: "eq",
        expected: "application/json",
      }
    );
    const result = await run(
      input(
        "/" + reason,
        `
      hopp.expect(hopp.response.statusCode).to.equal(${status})
      hopp.expect(hopp.response.json().error).to.equal("${reason}")
    `,
        [entry]
      )
    );
    expect(result.steps[0].response).toMatchObject({
      statusCode: status,
      statusText,
      body: JSON.stringify({ error: reason }),
    });
    expect(result.automation).toMatchObject({
      status: "passed",
      passedTests: 5,
    });
  }
);

it("cuts SSE at the matching complete event, and fails on early EOF or timeout", async () => {
  const entry = newRequestCase();
  entry.stream = { type: "sse", event: "token", occurrence: 2 };
  entry.assertions = [
    {
      id: "e",
      target: "sse",
      path: "[1].data",
      operator: "eq",
      expected: "second",
    },
  ];
  const result = await run(input("/events", "", [entry]));
  expect(result.automation.status).toBe("passed");
  expect(result.steps[0].response?.body).toBe(
    "event: token\r\ndata: first\r\n\r\nevent: token\ndata: second\n\n"
  );
  await expect.poll(() => closed.includes("/events")).toBe(true);
  entry.stream.occurrence = 3;
  expect((await run(input("/events/end", "", [entry]))).automation.status).toBe(
    "failed"
  );
  entry.timeoutMs = 500;
  expect(
    (await run(input("/events/open", "", [entry]))).steps[0].errors
  ).toContain("CASE_TIMEOUT");
});

it("handshakes, exchanges ordered WebSocket messages and actively closes", async () => {
  const entry = newRequestCase();
  entry.stream = {
    type: "websocket",
    protocols: ["echo"],
    steps: [
      { action: "send", text: "<<hello>>" },
      { action: "receive" },
      { action: "send", text: "second" },
      { action: "receive" },
    ],
  };
  entry.variables = { hello: "first" };
  entry.assertions[0].expected = "101";
  entry.assertions.push({
    id: "ws",
    target: "json",
    path: "",
    operator: "eq",
    expected: '["first","second"]',
  });
  const result = await run(input("/socket", "", [entry]));
  expect(result.automation).toMatchObject({ status: "passed", passedTests: 2 });
  await expect.poll(() => closed.includes("/socket:1000")).toBe(true);
  entry.stream.steps = [{ action: "receive" }];
  entry.timeoutMs = 500;
  expect((await run(input("/waiting", "", [entry]))).steps[0].errors).toContain(
    "CASE_TIMEOUT"
  );
  await expect.poll(() => closed.includes("/waiting:1006")).toBe(true);
});

it("sends a single baseline then bounded deltas with cumulative counts", async () => {
  const cases = [newRequestCase(), newRequestCase(), newRequestCase()];
  cases[1].assertions[0].expected = "400";
  const data = input("/", "", cases);
  const changes: import("../../workbench").WorkbenchAutomationProgress[] = [];
  const report = await run(
    { ...data, config: { ...data.config, persistResponses: false } },
    (progress) => {
      changes.push(structuredClone(progress));
    },
    undefined,
    { incrementalProgress: true }
  );
  expect(changes.map((p) => p.checkpoint?.kind)).toEqual([
    "start",
    "before",
    "complete",
    "before",
    "complete",
    "before",
    "complete",
  ]);
  expect(changes.slice(1).every((p) => !p.recovery)).toBe(true);
  expect(changes.flatMap((p) => p.report?.steps ?? [])).toEqual(report.steps);
  expect(changes.at(-1)?.report?.automation).toEqual({
    ...report.automation,
    status: "running",
  });
  expect(changes.at(-1)?.report?.summary).toMatchObject({
    completed: 3,
    failed: 1,
  });
  expect(JSON.stringify(changes)).not.toContain("9007199254740993");
});
