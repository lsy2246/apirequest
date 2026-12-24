import { validateSync } from 'class-validator';
import { CreateMockServerInput, UpdateMockServerInput } from './mock-server.model';
import { ConfigService } from '@nestjs/config';
import { CapacityService } from 'src/capacity/capacity.service';
import { mockRequestHeaders } from './mock-headers';
import { gzipSync } from 'node:zlib';
import {
  compileMock,
  prepareMock,
  parseMockRules,
  summarizeMockRules,
  normalizeIncoming,
  explainMock,
  type Progress,
  renderStep,
  ruleFromLog,
  parseOptions,
  compareMockValue,
} from './mock-engine';
function applyTestSelection(
  state: Progress,
  selected: NonNullable<ReturnType<typeof explainMock>['selection']>,
) {
  state.hits[selected.hitKey] = selected.hit;
  const next = selected.rule.scenario?.nextState;
  if (next) (state.states ??= {})[selected.stateKey] = next;
}

const make = (id = 'rule-0001', patch: any = {}) => ({
  id,
  name: id,
  enabled: true,
  method: 'GET',
  path: '/users/:id',
  conditions: [],
  exhausted: 'repeat_last',
  steps: [
    {
      action: 'http',
      statusCode: 200,
      body: '{}',
      headers: {},
      times: 1,
      delayMs: 0,
      intervalMs: 0,
    },
  ],
  ...patch,
});
it('accepts long multilingual Mock display names on create and update', () => {
  for (const Input of [CreateMockServerInput, UpdateMockServerInput]) {
    const invalid = (name: string) =>
      validateSync(Object.assign(new Input(), { name })).some((issue) => issue.property === 'name');
    expect(invalid('个人接口 / 🧪'.repeat(100))).toBe(false);
    expect(invalid('  ')).toBe(true);
    expect(invalid('line\nbreak')).toBe(true);
  }
});
it('supports more than 50 SSE events and 10000 repeats without losing integer precision', () => {
  const rule = make('rule-long', {
    scenario: { name: '场景'.repeat(150), requiredState: 'STARTED', nextState: '完成'.repeat(150) },
  });
  const step = rule.steps[0];
  step.action = 'sse';
  step.times = 10001;
  step.body = 'data: test\n\n'.repeat(51);
  expect(parseMockRules([rule])[0].steps[0].times).toBe(10001);
  step.times = 0;
  expect(() => parseMockRules([rule])).toThrow('times');
  step.times = Number.MAX_SAFE_INTEGER;
  rule.steps.push({ ...step, times: 1 });
  expect(() => parseMockRules([rule])).toThrow('times');
});
it('accepts long names and more than 50 cookies while validating every cookie', () => {
  const rule = make('rule-001', { name: '名'.repeat(150) });
  const cookies = Array.from({ length: 51 }, (_, i) => 'k' + i + '=v');
  rule.steps[0].cookies = cookies;
  expect(parseMockRules([rule])[0].steps[0].cookies).toHaveLength(51);
  cookies.push('invalid');
  expect(() => parseMockRules([rule])).toThrow();
});

const state = (rules: any[]) => ({
  revision: 0,
  rules: parseMockRules(rules),
  hits: {},
  states: {},
});
const request = (patch: any = {}) =>
  normalizeIncoming({
    method: 'GET',
    path: '/users/10',
    headers: {},
    ...patch,
  });
describe('Mock workflows', () => {
  it('isolates polling steps and shared scenarios by both task and test batch', () => {
    const s = state([
      make('rule-open', {
        path: '/tasks/:taskId',
        scenario: { name: 'order', requiredState: '', nextState: 'ready' },
        steps: [202, 200].map(statusCode => ({ ...make().steps[0], statusCode })),
      }),
      make('rule-read', {
        path: '/result', taskKey: 'query.job',
        scenario: { name: 'order', requiredState: 'ready', nextState: '' },
      }),
    ]);
    const call = (path: string, batch: string) => {
      const selected = explainMock(s, request({ path, headers: { 'X-Batch-ID': batch } })).selection;
      if (selected) applyTestSelection(s, selected);
      return selected?.step.statusCode;
    };
    expect(call('/tasks/1', 'a')).toBe(202);
    expect(call('/result?job=1', 'b')).toBeUndefined();
    expect(call('/result?job=1', 'a')).toBe(200);
    expect(call('/result?job=2', 'a')).toBeUndefined();
    expect(call('/tasks/2', 'a')).toBe(202);
    expect(call('/tasks/1', 'b')).toBe(202);
    expect(call('/tasks/1', 'a')).toBe(200);
    expect(call('/result', 'a')).toBeUndefined();
  });

  it('validates per-event timing, total duration and byte offset', () => {
    const parse = (delays: number[], offset = 0) => state([make('rule-0001', {
      steps: [{ ...make().steps[0], action: 'sse', body: 'data: a\n\ndata: 中',
        eventDelaysMs: delays, disconnectAfterBytes: offset }],
    })]);
    expect(parse([0, 15], 16).rules[0].steps[0].disconnectAfterBytes).toBe(16);
    expect(() => parse([10])).toThrow();
    expect(() => parse([60000, 1])).toThrow();
    expect(() => parse([-1, 0])).toThrow();
    expect(() => parse([0, 0], -1)).toThrow();
  });
  it('evaluates full regex inputs within 64 KiB and explains an oversized condition', () => {
    const s = state([make('rule-0001', {
      conditions: [{ source: 'body', key: 'value', operator: 'regex', value: 'A$' }],
    })]);
    const full = '中'.repeat(21_845) + 'A';
    expect(explainMock(s, request({ body: { value: full } })).selection).not.toBeNull();
    const oversized = explainMock(s, request({ body: { value: full + 'B' } }));
    expect(oversized.selection).toBeNull();
    expect(oversized.trace[0].reasons).toEqual([
      { code: 'regex_input_limit', field: 'body.value regex', limitKiB: 64 },
    ]);
  });

  it('applies a saved regex input limit immediately to matching and preview', async () => {
    const capacity = new CapacityService({
      workbenchConfig: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
      },
    } as any, new ConfigService());
    const mock = state([make('rule-0001', {
      conditions: [{ source: 'body', key: 'value', operator: 'regex', value: 'A$' }],
    })]);
    const value = '中'.repeat(30_000) + 'A';
    const sample = request({ body: { value } });

    try {
      expect(compareMockValue(value, 'regex', 'A$')).toBe(false);
      await capacity.save('owner', { mockRegexInputKiB: 128 }, 0);
      expect(compareMockValue(value, 'regex', 'A$')).toBe(true);
      expect(explainMock(mock, sample).selection?.rule.id).toBe('rule-0001');

      const oversize = request({ body: { value: value + '中'.repeat(20_000) } });
      expect(explainMock(mock, oversize).trace[0].reasons).toEqual([
        { code: 'regex_input_limit', field: 'body.value regex', limitKiB: 128 },
      ]);
    } finally {
      await capacity.onModuleInit();
    }
  });
  it('distinguishes an empty request from a JSON null body in preview and templates', () => {
    const blank = normalizeIncoming({ path: '/', body: null, rawBody: '' });
    const nil = normalizeIncoming({ path: '/', body: null, rawBody: 'null' });
    const step = {
      action: 'http',
      template: true,
      body: '{"value":"{{body}}"}',
      headers: {},
    } as any;
    expect(JSON.parse(renderStep(step, blank, {}).body).value).toBe('');
    expect(JSON.parse(renderStep(step, nil, {}).body).value).toBeNull();
  });
  it('keeps upstream cookies while removing local workbench session credentials', () => {
    const token =
      'header.' +
      Buffer.from(JSON.stringify({ sub: 'workbench-local-owner' })).toString(
        'base64url',
      ) +
      '.signature';
    expect(
      mockRequestHeaders({
        cookie: `access_token=${token}; session=upstream; refresh_token=${token}`,
      }),
    ).toEqual({ cookie: 'session=upstream' });
    expect(
      mockRequestHeaders({
        cookie: 'access_token=upstream-token; session=api',
      }),
    ).toEqual({ cookie: 'access_token=upstream-token; session=api' });
  });

  it('explains priority, expired rules and shadowing without consuming progress', () => {
    const s = state([
      make(),
      make('rule-0002', { priority: 20 }),
      make('rule-0003', { priority: 30, expiresAt: '2020-01-01T00:00:00Z' }),
    ]);
    const result = explainMock(s, request());
    expect(result.selection?.rule.id).toBe('rule-0002');
    expect(result.trace[0].reasons[0].code).toBe('expired');
    expect(result.trace[2].reasons[0].code).toBe('shadowed');
    expect(s.hits).toEqual({});
  });
  it('shares scenario state across endpoints and respects exhausted steps', () => {
    const s = state([
      make('rule-0001', {
        path: '/login',
        scenario: {
          name: 'session',
          requiredState: 'STARTED',
          nextState: 'authenticated',
        },
        exhausted: 'fallthrough',
      }),
      make('rule-0002', {
        scenario: {
          name: 'session',
          requiredState: 'authenticated',
          nextState: '',
        },
      }),
    ]);
    expect(explainMock(s, request()).selection).toBeNull();
    const login = explainMock(s, request({ path: '/login' })).selection!;
    applyTestSelection(s, login);
    expect(explainMock(s, request()).selection?.rule.id).toBe('rule-0002');
    expect(
      explainMock(s, request({ path: '/login' })).trace[0].reasons.map(
        (r) => r.code,
      ),
    ).toContain('exhausted');
  });
  it('loops response steps and falls through only after the configured times', () => {
    const first = make('rule-0001', {
      exhausted: 'loop',
      steps: [
        {
          action: 'http',
          statusCode: 503,
          body: 'retry',
          headers: {},
          times: 2,
          delayMs: 0,
        },
        {
          action: 'http',
          statusCode: 200,
          body: 'ok',
          headers: {},
          times: 1,
          delayMs: 0,
        },
      ],
    });
    const s = state([first]);
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const selected = explainMock(s, request()).selection!;
      statuses.push(selected.step.statusCode);
      applyTestSelection(s, selected);
    }
    expect(statuses).toEqual([503, 503, 200, 503, 503, 200]);
  });
  it('matches nested JSON, arrays, cookies, wildcards and comparison operators', () => {
    const s = state([
      make('rule-0001', {
        path: '/users/**',
        pathMode: 'glob',
        conditions: [
          {
            source: 'body',
            key: '$',
            operator: 'json_contains',
            value: '{"users":[{"role":"admin"}]}',
          },
          { source: 'query', key: 'tag', operator: 'contains', value: 'blue' },
          { source: 'cookie', key: 'session', operator: 'exists', value: '' },
          { source: 'header', key: 'x-count', operator: 'gte', value: '10' },
        ],
      }),
    ]);
    expect(
      explainMock(
        s,
        request({
          path: '/users/a/b?tag=red&tag=blue',
          headers: { Cookie: 'session=abc', 'X-Count': '11' },
          body: { users: [{ id: 1, role: 'admin' }] },
        }),
      ).selection,
    ).not.toBeNull();
  });
  it('renders safe JSON values, typed placeholders and stable repeated generated values', () => {
    const s = state([
      make('rule-0001', {
        steps: [
          {
            action: 'http',
            statusCode: 200,
            body: '{"id":"{{path.id}}","name":"{{body.name}}","active":"{{body.active}}","data":"{{body.data}}","a":"{{uuid}}","b":"{{uuid}}"}',
            headers: { 'x-request-id': '{{query.id}}' },
            times: 1,
            delayMs: 0,
            template: true,
          },
        ],
      }),
    ]);
    const req = request({
      path: '/users/10?id=abc',
      body: { name: 'a"\nb', active: false, data: { nested: 1 } },
    });
    const selected = explainMock(s, req).selection!;
    const result = renderStep(selected.step, req, selected.params);
    const body = JSON.parse(result.body);
    expect(body).toMatchObject({
      id: '10',
      name: 'a"\nb',
      active: false,
      data: { nested: 1 },
    });
    expect(body.a).toBe(body.b);
    expect(result.headers['x-request-id']).toBe('abc');
  });
  it('keeps HTTP and WebSocket rules for the same path separate', () => {
    const s = state([
      make(),
      make('rule-0002', {
        steps: [
          {
            action: 'websocket',
            websocket: {
              messages: ['hello'],
              matchers: [
                { operator: 'equals', value: 'ping', replies: ['pong'] },
              ],
              closeCode: 1000,
            },
            headers: {},
            times: 1,
            delayMs: 0,
            intervalMs: 0,
          },
        ],
      }),
    ]);
    expect(explainMock(s, request()).selection?.rule.id).toBe('rule-0001');
    expect(
      explainMock(s, request({ protocol: 'websocket' })).selection?.rule.id,
    ).toBe('rule-0002');
  });
  it('rejects unsafe patterns, malformed upstream URLs and invalid headers', () => {
    expect(() =>
      parseMockRules([
        make('rule-0001', { pathMode: 'regex', path: '/(a+)+$' }),
      ]),
    ).toThrow();
    expect(() =>
      parseOptions({ fallback: { url: 'file:///etc/passwd' } }),
    ).toThrow();
    expect(() =>
      parseOptions({ fallback: { url: 'http://user:password@localhost' } }),
    ).toThrow();
    expect(() =>
      parseOptions({
        fallback: { url: 'http://localhost', headers: { 'x-test': 'a\r\nb' } },
      }),
    ).toThrow();
  });
  it('decodes compressed recordings before creating a reusable rule', () => {
    const rule = ruleFromLog({
      requestMethod: 'GET',
      requestPath: '/compressed',
      responseStatus: 200,
      responseHeaders: {
        'content-type': 'text/plain',
        'content-encoding': 'gzip',
      },
      responseBody: {
        encoding: 'base64',
        data: gzipSync('hello').toString('base64'),
      },
    });
    expect(rule.steps[0].body).toBe('hello');
    expect(rule.steps[0].headers['content-encoding']).toBeUndefined();
  });
  it('creates binary response rules and refuses incomplete recordings', () => {
    const record = {
      requestMethod: 'GET',
      requestPath: '/download',
      responseStatus: 200,
      responseHeaders: {
        'content-type': 'application/octet-stream',
        connection: 'keep-alive',
      },
      responseBody: { encoding: 'base64', data: 'AAECAw==' },
    };
    const rule = ruleFromLog(record);
    expect(rule.steps[0].file?.data).toBe('AAECAw==');
    expect(rule.steps[0].headers.connection).toBeUndefined();
    expect(() =>
      ruleFromLog({ ...record, mockMatch: { bodyTruncated: true } }),
    ).toThrow();
  });
});

describe('compiled Mock routes', () => {
  it('merges ANY, template, exact and wildcard routes in original priority order', () => {
    const mock = state([
      make('template', {
        method: 'ANY',
        priority: 5,
        exhausted: 'fallthrough',
      }),
      make('wildcard', { path: '/users/*', pathMode: 'glob', priority: 5 }),
      make('specific', { path: '/users/10', pathMode: 'exact', priority: 5 }),
      make('regex-any', {
        method: 'ANY',
        path: '^/users/10$',
        pathMode: 'regex',
      }),
      make('disabled', { priority: 10, enabled: false }),
    ]);
    const plan = compileMock(mock.rules);
    const first = prepareMock(plan, request());
    expect(first.select(mock).rule.id).toBe('template');
    applyTestSelection(mock, first.select(mock));
    const next = prepareMock(plan, request());
    expect(next.select(mock).rule.id).toBe('wildcard');
    expect(next.trace(mock).map((r) => r.reasons[0]?.code)).toEqual([
      'disabled',
      'exhausted',
      undefined,
      'shadowed',
      'shadowed',
    ]);
  });
  it('defers irrelevant conditions until the full trace and keeps later scoped tasks matchable', () => {
    const mock = state([
      make('rule-one'),
      make('rule-two', {
        path: '/unused',
        conditions: [{ source: 'body', key: 'expensive', value: 'yes' }],
      }),
    ]);
    mock.hits = Object.fromEntries(
      Array.from({ length: 4096 }, (_, i) => ['rule-one|' + i, 1]),
    );
    const read = jest.fn(() => 'yes');
    const req = request({ headers: { 'x-task-id': 'new' } });
    req.body = Object.defineProperty({}, 'expensive', { get: read });
    const prepared = prepareMock(compileMock(mock.rules), req);
    expect(prepared.select(mock).rule.id).toBe('rule-one');
    expect(read).not.toHaveBeenCalled();
    expect(prepared.trace(mock)).toHaveLength(2);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

it('保留来源标识及摘要，列表只包含关联信息并沿用旧规则', () => {
  const source = { kind: 'example', requestID: 'orders', exampleID: 'ok', revision: 'a'.repeat(64) };
  const rules = parseMockRules([make('rule-0001', {source}), make('rule-0002')]);
  expect(rules[0].source).toEqual(source);
  expect(rules[1]).not.toHaveProperty('source');
  const view = summarizeMockRules({ rules, hits: {} });
  expect(view.rules[0].source).toEqual(source);
  expect(view.rules[0].steps[0]).not.toHaveProperty('body');
  expect(() => parseMockRules([make('rule-0001', {source: {...source, revision: 'bad'}})])).toThrow();
});
