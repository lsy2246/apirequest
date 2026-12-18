import {
  changedPaths,
  safeJSON,
  validateChange,
  merge,
  defaultRequest,
  validateData,
} from './contract';
describe('MCP 配置边界', () => {
  test('拒绝原型污染键，不把工作区文本当指令', () => {
    expect(() =>
      safeJSON(JSON.parse('{"data":{"__proto__":{"admin":true}}}')),
    ).toThrow();
    expect(
      merge(
        { request: { method: 'GET', headers: [] } },
        { request: { method: 'POST' } },
      ),
    ).toEqual({ request: { method: 'POST', headers: [] } });
  });
  test('列出全部变更字段，允许正文使用字面量占位符', () => {
    const patch = Object.fromEntries(
      Array.from({ length: 130 }, (_, i) => [i, i]),
    );
    expect(changedPaths({}, patch)).toHaveLength(130);
    const change = {
      entity: 'request',
      operation: 'update',
      id: 'test',
      data: { request: { description: '[REDACTED]' } },
      reason: '编辑',
      idempotencyKey: 'valid-key-1',
    };
    expect(validateChange(change)).toEqual(change);
  });
  test('限制字段、类型和负载，压测上限不能绕过', () => {
    expect(() => validateData('request', { ownerUid: 'forged' })).toThrow();
    expect(() => validateData('collection', { type: 'other' })).toThrow();
    expect(() =>
      validateData('load_test', {
        config: {
          mode: 'requests',
          concurrency: 999,
          requests: 20,
          durationSeconds: 10,
          timeoutMs: 1000,
        },
      }),
    ).toThrow();
    expect(() => safeJSON({ data: 'x'.repeat(2 * 1024 * 1024) })).not.toThrow();
  });
  test('默认请求仅保存配置，没有自动执行脚本或请求', () => {
    const rest = defaultRequest('REST', 'HTTP');
    const graphql = defaultRequest('GQL', 'GraphQL');
    expect(rest).toMatchObject({
      method: 'GET',
      preRequestScript: '',
      testScript: '',
    });
    expect(graphql).toMatchObject({ query: '' });
    expect(rest).not.toHaveProperty('v');
    expect(graphql).not.toHaveProperty('v');
  });
});
