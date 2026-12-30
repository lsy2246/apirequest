import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import {
  getDefaultRESTRequest,
  newRequestCase,
  resolvePlanSelection,
  type RequestCase,
} from "@apirequest/data";
import { runWorkbenchAutomation, type WorkbenchRecovery } from "../../workbench";

let server: Server;
let endpoint: string;
const cancelled: string[] = [];
const received: Record<string, unknown>[] = [];
beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const snapshot = {
      authorization: request.headers.authorization ?? null,
      marker: request.headers["x-case"] ?? null,
      inherited: request.headers["x-inherited"] ?? null,
      body,
    };
    received.push(snapshot);
    if (request.url === "/events") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("id: 1\nevent: token\ndata: {\"text\":");
      response.end("\"你好\"}\n\ndata: [DONE]\n\n");
      return;
    }
    if (request.url?.startsWith("/slow")) {
      const timer = setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(snapshot));
      }, 1500);
      response.once("close", () => {
        if (!response.writableEnded) cancelled.push(request.url!);
        clearTimeout(timer);
      });
      return;
    }
    response.writeHead(request.headers.authorization ? 200 : 401, {
      "content-type": "application/json",
    });
    response.end(JSON.stringify(snapshot));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/chat`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.restoreAllMocks();
});
function input(cases: RequestCase[], config: Record<string, unknown> = {}) {
  return {
    collection: {
      id: "root",
      name: "Fixture",
      data: JSON.stringify({
        headers: [
          {
            key: "X-Inherited",
            value: "parent",
            active: true,
            description: "",
          },
        ],
      }),
      folders: [],
      requests: [
        {
          ...getDefaultRESTRequest(),
          id: "source",
          name: "Chat",
          endpoint,
          headers: [{ key: "Authorization", value: "Bearer valid", active: true, description: "" }],
        },
      ],
    },
    envs: { selected: [], global: [] },
    config: { requestCases: { source: cases }, ...config },
  };
}
describe("saved cases through the background HTTP runner", () => {
  it("后台执行类型断言，并为失败报告保留来源和调试快照", async () => {
    const entry = newRequestCase();
    entry.source = {kind: "example", requestID: "source", exampleID: "order", revision: "a".repeat(64)};
    entry.assertions = [
      {id:"a", target:"json", path:"inherited", operator:"type", expected:"string"},
      {id:"b", target:"json", path:"marker", operator:"type", expected:"number"},
    ];
    const result = await runWorkbenchAutomation(input([entry], {casesOnly:true}));
    expect(result.summary).toMatchObject({completed:1,failed:1});
    expect(result.steps[0]).toMatchObject({
      sourceRequest: {id:"source",caseID:entry.id}, requestSnapshot: {method:"GET",address:endpoint},
    });
    expect(result.automation).toMatchObject({passedTests:1,failedTests:1});
  });

  it("checks event order and reports a failed SSE field in a background run", async () => {
    const entry = newRequestCase();
    entry.name = "SSE";
    entry.overrides.endpoint = endpoint.replace("/chat", "/events");
    entry.assertions = [
      ["length", "2"], ["[0].json.text", "你好"], ["[1].data", "[DONE]"], ["[1].event", "token"],
    ].map(([path, expected]) => ({ id: path, target: "sse", path, operator: "eq", expected }));
    const result = await runWorkbenchAutomation(input([entry]));
    expect(result.automation).toMatchObject({ passedTests: 3, failedTests: 1 });
    expect(result.summary).toMatchObject({ completed: 1, failed: 1 });
  });

  it("keeps a nested folder's shared variables out of sibling folders", async () => {
    const setup = {
      ...newRequestCase(),
      id: "setup",
      name: "Set shared value",
      scripts: "custom" as const,
      testScript: 'hopp.env.set("shared", "ready")',
    };
    const use = { ...newRequestCase(), id: "use", name: "Read shared value" };
    use.overrides.headers = [
      { key: "X-Case", value: "<<shared>>", remove: false },
    ];
    const data = input([setup, use], { casesOnly: true });
    const source = data.collection.requests[0];
    received.length = 0;
    const scopedInput = {
      ...data,
      collection: {
        ...data.collection,
        requests: [],
        folders: [
          {
            id: "shared-folder",
            name: "Shared",
            data: JSON.stringify({ shareCaseVariables: true }),
            requests: [],
            folders: [
              {
                id: "nested",
                name: "Nested",
                data: null,
                requests: [source],
                folders: [],
              },
            ],
          },
          {
            id: "sibling",
            name: "Sibling",
            data: null,
            requests: [{ ...source, id: "other" }],
            folders: [],
          },
        ],
      },
      config: { ...data.config, requestCases: { source: [setup, use], other: [use] } },
    };
    let checkpoint: WorkbenchRecovery | undefined;
    await expect(
      runWorkbenchAutomation(scopedInput, (progress) => {
        if (progress.completed === 1) {
          checkpoint = structuredClone(progress.recovery);
          throw new Error("paused after setup");
        }
      })
    ).rejects.toThrow("paused after setup");
    expect(checkpoint?.scopedEnvs?.["Fixture/0"]?.selected).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "shared" })])
    );
    const result = await runWorkbenchAutomation({ ...scopedInput, recovery: checkpoint });
    expect(result.summary).toMatchObject({ completed: 3, failed: 0 });
    expect(received.map(({ marker }) => marker)).toEqual([null, "ready", ""]);
  });

  it("shares successful case variables only when the root collection enables it", async () => {
    const setup = {
      ...newRequestCase(),
      id: "setup",
      name: "Set token",
      scripts: "custom" as const,
      testScript: 'hopp.env.set("shared", "ready")',
      variables: { local: "temporary" },
    };
    const use = { ...newRequestCase(), id: "use", name: "Use token" };
    use.overrides.headers = [
      { key: "X-Case", value: "<<shared>>/<<local>>", remove: false },
    ];
    for (const enabled of [false, true]) {
      received.length = 0;
      const data = input([setup, use]);
      data.collection.data = JSON.stringify({ shareCaseVariables: enabled });
      await runWorkbenchAutomation(data);
      expect(received).toHaveLength(2);
      expect(received[1].marker).toBe(
        enabled ? "ready/" : "/"
      );
    }
  });

  it("cancels a timed-out request, records its limit and continues to the next case", async () => {
    received.length = 0;
    cancelled.length = 0;
    const slow = {
      ...newRequestCase(),
      id: "slow",
      name: "Slow case",
      timeoutMs: 500,
    };
    slow.overrides.endpoint = endpoint.replace("/chat", "/slow-main");
    const next = { ...newRequestCase(), id: "next", name: "Next case" };
    const result = await runWorkbenchAutomation(input([slow, next]));
    expect(result.steps.map((step) => step.passed)).toEqual([false, true]);
    expect(result.steps[0].errorDetails[0]).toMatchObject({
      code: "CASE_TIMEOUT",
      data: { timeoutMs: 500, elapsedMs: expect.any(Number) },
    });
    expect(result.steps[0].requestSnapshot?.address).toBe(slow.overrides.endpoint);
    await vi.waitFor(() => expect(cancelled).toContain("/slow-main"));
    expect(result.steps[1].statusCode).toBe(200);
  });

  it("includes setup and post-script fetches in the individual case deadline", async () => {
    for (const phase of ["preRequestScript", "testScript"] as const) {
      cancelled.length = 0;
      const entry = {
        ...newRequestCase(),
        id: phase,
        name: phase,
        scripts: "custom" as const,
        timeoutMs: 500,
      };
      entry[phase] =
        `await hopp.fetch(${JSON.stringify(endpoint.replace("/chat", "/slow-"))} + ${JSON.stringify(phase)})`;
      const result = await runWorkbenchAutomation(input([entry]));
      expect(result.steps[0].errorDetails[0]).toMatchObject({
        code: "CASE_TIMEOUT",
        data: { timeoutMs: 500 },
      });
      await vi.waitFor(() => expect(cancelled).toContain("/slow-" + phase));
    }
  });

  it("runs selected cases from multiple folders and skips requests without cases", async () => {
    const first = { ...newRequestCase(), id: "first-case", name: "First case" };
    const second = {
      ...newRequestCase(),
      id: "other-case",
      name: "Other case",
    };
    const data = input([first]);
    const original = data.collection.requests[0];
    const result = await runWorkbenchAutomation({
      ...data,
      collection: {
        ...data.collection,
        requests: [{ ...original, id: "empty", name: "No cases" }],
        folders: [
          {
            id: "one",
            name: "One",
            data: null,
            folders: [],
            requests: [original],
          },
          {
            id: "two",
            name: "Two",
            data: null,
            folders: [],
            requests: [{ ...original, id: "other", name: "Other request" }],
          },
        ],
      },
      config: {
        requestCases: { source: [first], other: [second] },
        selectedRequestIDs: ["source", "other", "empty"],
        casesOnly: true,
      },
    });
    expect(result.steps.map((step) => step.requestName)).toEqual([
      "Chat · First case",
      "Other request · Other case",
    ]);
    expect(result.summary).toMatchObject({ completed: 2, failed: 0 });
  });

  it("retains the prepared query and JSON body per case with credentials masked", async () => {
    const entry = newRequestCase();
    entry.variables = { model: "model-a" };
    entry.overrides.method = "POST";
    entry.overrides.endpoint = endpoint + "?api_key=example-key";
    entry.overrides.params = [{ key: "model", value: "<<model>>", remove: false }];
    entry.overrides.body = {
      mode: "json", fields: [],
      text: '{"model":"<<model>>","max_tokens":512,"password":"example-pass"}',
    };
    const result = await runWorkbenchAutomation(input([entry], { persistResponses: false }));
    const captured = result.steps[0].requestSnapshot;
    expect(JSON.parse(String(received.at(-1)?.body))).toMatchObject({ model: "model-a", password: "example-pass" });
    expect(captured).toMatchObject({
      method: "POST", address: endpoint,
      query: [{ key: "api_key", value: "••••••" }, { key: "model", value: "model-a" }],
      body: { kind: "json" },
    });
    expect(captured?.body?.kind === "json" && JSON.parse(captured.body.text)).toEqual({
      model: "model-a", max_tokens: 512, password: "••••••",
    });
  });

  it("sends each case's headers, honors header removals and records expected HTTP errors as passing cases", async () => {
    received.length = 0;
    const valid = {
      ...newRequestCase(),
      id: "valid",
      name: "Valid token",
      scripts: "custom" as const,
    };
    valid.overrides.headers = [
      { key: "X-Case", value: "first", remove: false },
    ];
    valid.testScript =
      'hopp.test("custom script", () => hopp.expect(hopp.response.statusCode).toBe(200))';
    const missing = {
      ...newRequestCase(),
      id: "missing",
      name: "Missing token",
    };
    missing.overrides.headers = [
      { key: "Authorization", value: "", remove: true },
      { key: "X-Inherited", value: "", remove: true },
    ];
    missing.assertions[0].expected = "401";
    const progress: unknown[] = [];
    const result = await runWorkbenchAutomation(
      input([valid, missing]),
      (value) => {
        progress.push(structuredClone(value));
      }
    );
    expect(result.summary).toMatchObject({ completed: 2, failed: 0 });
    expect(result.automation).toMatchObject({ passedTests: 3, failedTests: 0 });
    expect(received).toEqual([
      {
        authorization: "Bearer valid",
        marker: "first",
        inherited: "parent",
        body: "",
      },
      { authorization: null, marker: null, inherited: null, body: "" },
    ]);
    expect(
      result.steps.map((step) => [
        step.requestName,
        step.passed,
        step.statusCode,
      ])
    ).toEqual([
      ["Chat · Valid token", true, 200],
      ["Chat · Missing token", true, 401],
    ]);
    expect(result.steps[1].assertions[0].expectResults[0].message).toContain(
      "actual: 401"
    );
    expect(result.steps[0].requestSnapshot?.headers).toEqual(expect.arrayContaining([
      { key: "X-Case", value: "first" },
      { key: "Authorization", value: "••••••" },
    ]));
    expect(result.steps[1].requestSnapshot?.headers.some((header) =>
      ["authorization", "x-case", "x-inherited"].includes(header.key.toLowerCase())
    )).toBe(false);
    expect(progress.length).toBeGreaterThan(2);
  });

  it("respects selection, script disabling and per-case environments without leaking values to another case", async () => {
    received.length = 0;
    const first = {
      ...newRequestCase(),
      id: "first",
      name: "Environment",
      environmentID: "case-env",
      scripts: "custom" as const,
    };
    first.overrides.headers = [
      { key: "X-Case", value: "<<marker>>", remove: false },
    ];
    first.testScript = 'throw new Error("must not execute")';
    const second = { ...newRequestCase(), id: "second", name: "Skipped" };
    const data = {
      ...input([first, second], {
        selectedCaseIDs: [first.id],
        executeScripts: false,
        iterations: 2,
        persistResponses: false,
      }),
      caseEnvironments: {
        "case-env": [
          {
            key: "marker",
            initialValue: "selected-env",
            currentValue: "selected-env",
            secret: false as const,
          },
        ],
      },
    };
    const result = await runWorkbenchAutomation(data);
    expect(result.summary).toMatchObject({ completed: 2, failed: 0 });
    expect(received.map((request) => request.marker)).toEqual([
      "selected-env",
      "selected-env",
    ]);
    expect(
      result.steps.every(
        (step) => step.responseOmitted && !step.response && step.passed
      )
    ).toBe(true);
  });

  it("reports assertion failures and does not send a request when its pre-request script fails", async () => {
    received.length = 0;
    const broken = {
      ...newRequestCase(),
      id: "broken",
      name: "Broken script",
      scripts: "custom" as const,
      preRequestScript: 'throw new Error("setup failed")',
    };
    const wrong = {
      ...newRequestCase(),
      id: "wrong",
      name: "Wrong expectation",
    };
    wrong.assertions[0].expected = "201";
    const result = await runWorkbenchAutomation(input([broken, wrong]));
    expect(result.summary).toMatchObject({ completed: 2, failed: 2 });
    expect(received).toHaveLength(1);
    expect(result.steps[0].errors.length).toBeGreaterThan(0);
    expect(
      result.steps[1].assertions.at(-1)?.expectResults[0].message
    ).toContain("expected: 201, actual: 200");
  });

  it("原始请求只执行一次，目录全选跟随新增接口，首条用例替代原请求", async () => {
    const first = newRequestCase();
    const run = input([first]);
    run.collection.requests.push({ ...run.collection.requests[0], id: "raw" });
    const selected = { selectedRequestIDs: ["source", "raw"], selectedCaseIDs: [first.id], casesOnly: false };
    const saved = resolvePlanSelection(selected, [run.collection], { source: [first] }, true);
    expect(saved.followSelection?.folderIDs).toEqual(["root"]);
    const partial = resolvePlanSelection({ ...selected, selectedRequestIDs: ["source"] }, [run.collection], { source: [first] }, true);
    expect(partial.followSelection?.folderIDs).toEqual([]);
    const before = received.length;
    const result = await runWorkbenchAutomation({ ...run, config: { ...run.config, ...saved } });
    expect(result.summary).toMatchObject({ completed: 2, failed: 0 });
    expect(received.length - before).toBe(2);
    run.collection.requests.push({ ...run.collection.requests[0], id: "added" });
    const next = newRequestCase();
    const requestCases = { source: [first], raw: [next] };
    const config = resolvePlanSelection(saved, [run.collection], requestCases);
    expect(config.selectedCaseIDs).toEqual([first.id, next.id]);
    const updated = await runWorkbenchAutomation({ ...run, config: { ...config, requestCases } });
    expect(updated.summary.completed).toBe(3);
    const raw = await runWorkbenchAutomation({ ...run, config: { selectedRequestIDs: ["added"], selectedCaseIDs: [], casesOnly: false, requestCases } });
    expect(raw.summary.completed).toBe(1);
  });

  it("runs the latest cases in a fully checked folder without changing the saved IDs", async () => {
    const first = newRequestCase();
    const second = newRequestCase();
    const extra = newRequestCase();
    const run = input([first, second]);
    const saved = resolvePlanSelection(
      { selectedCaseIDs: [first.id], selectedRequestIDs: ["source"], casesOnly: true },
      [run.collection],
      { source: [first] },
      true,
    );
    run.collection.requests.push({ ...run.collection.requests[0], id: "new" });
    const requestCases = { source: [first, second], new: [extra] };
    const config = resolvePlanSelection(saved, [run.collection], requestCases);
    const result = await runWorkbenchAutomation({ ...run, config: { ...config, requestCases } });
    expect(result.summary.completed).toBe(3);
    expect(result.steps.map(step => step.sourceRequest?.caseID)).toEqual([first.id, second.id, extra.id]);
    expect(saved.selectedCaseIDs).toEqual([first.id]);
  });
});
