import { describe, expect, it, vi } from "vitest";
import { getDefaultGQLRequest, getDefaultRESTRequest, RESTReqSchemaVersion } from "@apirequest/data";
import { prepareWorkbenchRequest } from "../../workbench-script";
import { collectionsRunner } from "../../utils/collections";
vi.mock("../../utils/collections", () => ({
  collectionsRunner: vi.fn(async () => []),
}));

import {
  runWorkbenchAutomation,
  type WorkbenchRecovery,
} from "../../workbench";

it("uses explicit REST credentials and keeps GraphQL authorization enabled", async () => {
  const endpoint = "http://127.0.0.1:3188/probe";
  const run = {
    envs: { selected: [], global: [] },
    ancestorPre: [],
    ancestorPost: [],
    variables: [],
  };
  const bearer = { authType: "bearer", authActive: true, token: "generated" } as const;
  const rest = { ...getDefaultRESTRequest(), endpoint, auth: bearer };
  const prepare = (draft: Parameters<typeof prepareWorkbenchRequest>[0]["draft"]) =>
    prepareWorkbenchRequest({ ...run, draft }, new AbortController().signal);

  const result = await prepare(rest);
  expect(result).toMatchObject({ _tag: "Right" });
  expect(result._tag === "Right" && result.right.relay.headers.authorization).toBeUndefined();

  const query = await prepare({
    ...rest,
    auth: { authType: "api-key", authActive: true, key: "legacy", value: "ignored", addTo: "QUERY_PARAMS" },
    headers: [{ key: "Authorization", value: "Bearer explicit", active: true, description: "" }],
  });
  expect(query).toMatchObject({ right: { relay: { url: endpoint, headers: { authorization: "Bearer explicit" } } } });

  const gql = await prepare({ ...getDefaultGQLRequest(), url: endpoint, query: "{ ping }", auth: bearer });
  expect(gql).toMatchObject({ right: { relay: { headers: { authorization: "Bearer generated" } } } });
});

describe("runWorkbenchAutomation", () => {
  it("disables scripts at every collection and request level without mutating the saved tree", async () => {
    const request = {
      v: RESTReqSchemaVersion,
      name: "fixture",
      endpoint: "https://example.com",
      method: "GET",
      params: [],
      headers: [],
      auth: { authType: "none", authActive: true },
      body: { contentType: null, body: null },
      requestVariables: [],
      responses: {},
      description: null,
      preRequestScript: "request-before",
      testScript: "request-after",
    };
    const leaf = {
      id: "child",
      name: "child",
      data: JSON.stringify({
        preRequestScript: "child-before",
        testScript: "child-after",
      }),
      requests: [request],
      folders: [],
    };
    const tree = { ...leaf, id: "root", folders: [leaf] };
    await runWorkbenchAutomation({
      collection: tree,
      envs: { selected: [], global: [] },
      config: { executeScripts: false },
    });
    const root = vi.mocked(collectionsRunner).mock.calls.at(-1)![0]
      .collections[0];
    for (const collection of [root, root.folders[0]]) {
      expect(collection.preRequestScript).toBe("");
      expect(collection.testScript).toBe("");
      expect(collection.requests[0].preRequestScript).toBe("");
      expect(collection.requests[0].testScript).toBe("");
    }
    expect(tree.requests[0].testScript).toBe("request-after");
    await runWorkbenchAutomation({
      collection: tree,
      envs: { selected: [], global: [] },
      config: {},
    });
    expect(
      vi.mocked(collectionsRunner).mock.calls.at(-1)![0].collections[0]
        .testScript
    ).toBe("child-after");
  });
  it("rejects malformed saved requests before issuing any HTTP request", async () => {
    // 无效的保存记录曾被转换为默认示例请求，后台应直接报告配置错误。
    await expect(
      runWorkbenchAutomation({
        collection: {
          id: "collection",
          name: "fixture",
          data: null,
          requests: [{ v: "17", name: "invalid" }],
          folders: [],
        },
        envs: { selected: [], global: [] },
        config: {},
      })
    ).rejects.toThrow("invalid_request");
  });
  it("uses assertions for expected HTTP failures and HTTP status when no assertions exist", async () => {
    const base = {
      path: "fixture",
      result: true,
      errors: [],
      duration: { request: 0.01, test: 0, preRequest: 0 },
      response: {
        statusCode: 404,
        statusText: "Not Found",
        headers: [],
        body: "",
      },
    };
    vi.mocked(collectionsRunner).mockResolvedValueOnce([
      {
        ...base,
        tests: [
          {
            descriptor: "expected 404",
            passed: 1,
            failed: 0,
            expectResults: [{ status: "pass", message: "expected 404" }],
          },
        ],
      },
      { ...base, tests: [] },
    ] as any);
    const report = await runWorkbenchAutomation({
      collection: {
        id: "fixture",
        name: "Fixture",
        data: null,
        requests: [],
        folders: [],
      },
      envs: { selected: [], global: [] },
      config: {},
    });
    expect(report.summary.failed).toBe(1);
    expect(report.steps.map((step) => step.passed)).toEqual([true, false]);
  });

  it("omits responses from progress, checkpoints and final reports without losing HTTP failure status", async () => {
    const request = {
      path: "fixture/failure",
      result: true,
      errors: [],
      tests: [],
      iteration: 1,
      duration: { request: 0.01, test: 0, preRequest: 0 },
      response: {
        statusCode: 503,
        statusText: "Unavailable",
        headers: [{ key: "test", value: "private-header" }],
        body: "private-body",
      },
    };
    vi.mocked(collectionsRunner).mockImplementationOnce(async (options) => {
      const report = structuredClone(request);
      await options.onRequestComplete?.(report);
      await options.beforeRequest?.({ name: "next", iteration: 1 });
      return [report];
    });
    const checkpoints: WorkbenchRecovery[] = [];
    const pause = vi.fn(async () => {});
    const result = await runWorkbenchAutomation(
      {
        collection: {
          id: "fixture",
          name: "Fixture",
          data: null,
          requests: [],
          folders: [],
        },
        envs: { selected: [], global: [] },
        config: { persistResponses: false, stopOnError: true },
      },
      (progress) => {
        checkpoints.push(structuredClone(progress.recovery!));
      },
      pause
    );
    expect(result.summary.failed).toBe(1);
    expect(result.steps[0]).toMatchObject({
      passed: false,
      statusCode: 503,
      responseOmitted: true,
    });
    expect(result.steps[0].response).toBeUndefined();
    expect(pause).toHaveBeenCalledWith(true);
    expect(checkpoints.at(-1)!.results[0]).toMatchObject({
      statusCode: 503,
      responseOmitted: true,
    });
    expect(JSON.stringify(checkpoints)).not.toContain("private-body");
    expect(JSON.stringify(checkpoints)).not.toContain("private-header");
    expect(request.response.body).toBe("private-body");
  });
});
