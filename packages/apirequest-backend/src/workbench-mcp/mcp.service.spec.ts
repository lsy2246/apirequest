import { mcpReport, parseMcpResourceChange } from '@apirequest/data';
import { createHash } from 'node:crypto';
import { MCP_GUIDE, WorkbenchMcpService } from './mcp.service';
import { LOCAL_WORKSPACE_UID } from 'src/auth/local-workspace/policy';

jest.mock('src/utils', () => ({
  encrypt: (value: string) => value.startsWith('apirequest_')
    ? 'sealed:' + Buffer.from(value).toString('base64')
    : value,
  decrypt: (value: string) => value.startsWith('sealed:')
    ? Buffer.from(value.slice(7), 'base64').toString()
    : value,
}));
jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./domain.service', () => ({ McpDomainService: class {} }));
jest.mock('./mcp-resources.service', () => ({ McpResourcesService: class {} }));
jest.mock('../workbench-events', () => ({
  workbenchEvents: { publish: jest.fn() },
}));

const uid = LOCAL_WORKSPACE_UID;
const tokenSetID = `mcp-token-set-${uid}`;
const epoch = 'active-access';
const cases = [
  {
    entity: 'documentation',
    operation: 'create',
    data: { title: 'Document', collectionID: 'collection' },
  },
  {
    entity: 'documentation',
    operation: 'update',
    id: 'existing',
    data: { title: 'Updated document' },
  },
  { entity: 'documentation', operation: 'delete', id: 'existing' },
  { entity: 'websocket', operation: 'delete', id: 'existing' },
  {
    entity: 'collection',
    operation: 'create',
    data: { title: 'Collection', type: 'REST' },
  },
  {
    entity: 'request',
    operation: 'update',
    id: 'existing',
    data: { title: 'Request' },
  },
];

function fixture(required?: boolean) {
  const rows = new Map<string, any>();
  rows.set(tokenSetID, {
    id: tokenSetID,
    ownerUid: uid,
    kind: 'mcp-token-set',
    value: JSON.stringify([{
      id: epoch,
      tokenHash: '0'.repeat(64),
      name: 'Automation assistant',
      permissions: MCP_GUIDE.entities.map((resource) => ({
        resource,
        access: resource === 'capture_record' ? 'read' : 'write',
      })),
    }]),
  });
  if (required !== undefined)
    rows.set(`mcp-policy-${uid}`, {
      id: `mcp-policy-${uid}`,
      ownerUid: uid,
      kind: 'mcp-policy',
      value: JSON.stringify({ required }),
    });
  const prisma = {
    workbenchConfig: {
      findFirst: jest.fn(async ({ where }) => rows.get(where.id) ?? null),
      findMany: jest.fn(async (): Promise<any[]> => []),
      aggregate: jest.fn(async () => ({
        _count: 0,
        _min: { proposalExpiresAt: null as Date | null },
      })),
      count: jest.fn(
        async () =>
          [...rows.values()].filter((row) => row.kind === 'mcp-proposal')
            .length,
      ),
      upsert: jest.fn(async ({ where, create, update }) => {
        const previous = rows.get(where.id);
        const row = previous ? { ...previous, ...update } : create;
        rows.set(where.id, structuredClone(row));
        return row;
      }),
    },
    user: { findUnique: jest.fn(async () => ({ uid })) },
  };
  const domain = {
    get: jest.fn(),
    list: jest.fn(),
    before: jest.fn(async (change) =>
      change.operation === 'create'
        ? null
        : { id: 'existing', title: 'Original' },
    ),
    normalize: jest.fn(async (change, before) =>
      change.operation === 'delete' ? undefined : { ...before, ...change.data },
    ),
    execute: jest.fn(async (change) => ({
      id: change.id ?? 'created',
      deleted: change.operation === 'delete',
    })),
  };
  const config = { get: () => 'http://127.0.0.1:3000' };
  const resources = {
    get: jest.fn(async () => ({ id: 'workspace', revision: 12, mode: 'system', systemProxy: false, service: '' })),
    prepare: jest.fn((change, before) => ({ ...before, ...parseMcpResourceChange(change) })),
    apply: jest.fn(async (_change) => ({ id: 'workspace' })),
    list: jest.fn(),
  };
  const executor = { execute:jest.fn(async (_uid,call,_session)=>({ action:call.action,params:call.params, taskId:'job-one' })) };
  const service = new WorkbenchMcpService(
    prisma as any,
    domain as any,
    config as any,
    resources as any,
    executor as any,
  );
  const propose = (change: (typeof cases)[number], key = 'approval-test-key') =>
    service.propose(
      { ...change, reason: 'Approval regression', idempotencyKey: key },
      uid,
      epoch,
    );
  return { service, domain, rows, propose, prisma, resources, executor, config };
}

describe('workspace MCP instructions', () => {
  it('applies the owner prompt to every token without changing approval or permissions', async () => {
    const { service } = fixture();
    const help = (id = epoch) => service.tool('workbench_help', {}, { uid, epoch: id }) as Promise<any>;
    const original = await help();
    expect(original.instructions).toContain('cannot approve');
    const second = await service.createToken(uid, {
      name: 'Reader', permissions: [{ resource: 'collection', access: 'read' }],
    });
    const text = '  - 使用中文  \n  - 复用已有环境变量';
    await service.setCustomPrompt(uid, { enabled: true, text });
    const first = await help();
    expect(first.instructions.startsWith(original.instructions)).toBe(true);
    expect(first.instructions.endsWith(text)).toBe(true);
    expect(first.approvalRequired).toBe(true);
    expect(await help(second.token.id)).toMatchObject({
      instructions: first.instructions, permissions: second.token.permissions,
    });
    await service.setCustomPrompt(uid, { enabled: false, text });
    expect((await service.state(uid)).customPrompt).toEqual({ enabled: false, text });
    expect(await help()).toEqual(original);
    await service.setCustomPrompt(uid, { enabled: true, text: '  \n' });
    expect(await help()).toEqual(original);
    await expect(help('revoked')).rejects.toThrow('invalid');
  });
  it('rejects malformed or token-specific settings and cannot edit via MCP', async () => {
    const { service } = fixture();
    for (const input of [{ enabled: 'false', text: 'x' }, { enabled: true, text: 1 },
      { enabled: true, text: 'x', tokenId: epoch }])
      await expect(service.setCustomPrompt(uid, input)).rejects.toThrow('Invalid MCP prompt');
    await expect(service.tool('custom-prompt', { enabled: true, text: 'x' }, { uid, epoch })).rejects.toThrow();
    expect((await service.state(uid)).customPrompt).toEqual({ enabled: false, text: '' });
  });
});

describe('workbench approval policy', () => {
  it.each([true, false])('历史数量不阻止新操作，幂等重试不重复执行（审批 %s）', async (required) => {
    const { propose, prisma, domain } = fixture(required);
    prisma.workbenchConfig.count.mockResolvedValue(10_000);
    const first = await propose(cases[4]);
    const next = await propose(cases[4], 'new-at-capacity');
    expect(next.id).not.toEqual(first.id);
    expect(next.status).toBe(required ? 'pending' : 'applied');
    await expect(propose(cases[4])).resolves.toEqual(first);
    expect(prisma.workbenchConfig.count).not.toHaveBeenCalled();
    expect(domain.execute).toHaveBeenCalledTimes(required ? 0 : 2);
  });

  it.each(cases)(
    'applies $entity $operation without approval when disabled and records the result',
    async (change) => {
      const { propose, domain, rows } = fixture(false);
      const result = await propose(change);
      expect(result).toMatchObject({ status: 'applied', automatic: true });
      expect(domain.execute).toHaveBeenCalledTimes(1);
      expect(JSON.parse(rows.get(result.id).value)).toMatchObject({
        status: 'applied',
        automatic: true,
        change,
      });
    },
  );

  it.each(cases)(
    'queues $entity $operation when approval is enabled',
    async (change) => {
      const { propose, domain } = fixture(true);
      expect(await propose(change)).toMatchObject({
        status: 'pending',
        automatic: false,
      });
      expect(domain.execute).not.toHaveBeenCalled();
    },
  );

  it('requires approval by default', async () => {
    const { propose, domain } = fixture();
    expect(await propose(cases[2])).toMatchObject({ status: 'pending' });
    expect(domain.execute).not.toHaveBeenCalled();
  });

  it('does not repeat an automatically executed deletion on an idempotent retry', async () => {
    const { propose, domain } = fixture(false);
    const first = await propose(cases[2]);
    expect(await propose(cases[2])).toMatchObject({
      id: first.id,
      status: 'applied',
      automatic: true,
    });
    expect(domain.execute).toHaveBeenCalledTimes(1);
  });

  it('restores approval for all new changes when switched back on', async () => {
    const { service, propose, domain } = fixture(false);
    expect(await propose(cases[2], 'delete-before-policy')).toMatchObject({
      status: 'applied',
    });
    await service.setApprovalPolicy(uid, true);
    expect(await propose(cases[0], 'document-after-policy')).toMatchObject({
      status: 'pending',
      automatic: false,
    });
    expect(domain.execute).toHaveBeenCalledTimes(1);
  });

  it('records automatic execution failures without claiming the change applied', async () => {
    const { propose, domain, rows } = fixture(false);
    domain.execute.mockRejectedValueOnce(new Error('Write failed'));
    const result = await propose(cases[2]);
    expect(result).toMatchObject({ status: 'failed', automatic: true });
    expect(JSON.parse(rows.get(result.id).value).status).toBe('failed');
  });

  it('rejects revoked access even when approval is disabled', async () => {
    const { propose, domain, rows } = fixture(false);
    rows.get(tokenSetID).value = '[]';
    await expect(propose(cases[2])).rejects.toThrow('MCP access is disabled');
    expect(domain.execute).not.toHaveBeenCalled();
  });
});

describe('AI Access reads', () => {
  it('counts current pending proposals without fetching proposal values', async () => {
    const { service, prisma } = fixture();
    const expiresAt = new Date(Date.now() + 30_000);
    prisma.workbenchConfig.aggregate.mockResolvedValueOnce({
      _count: 1,
      _min: { proposalExpiresAt: expiresAt },
    });
    expect(await service.state(uid)).toMatchObject({
      enabled: true,
      pendingCount: 1,
      nextPendingExpiry: expiresAt.getTime(),
    });
    expect(prisma.workbenchConfig.findMany).not.toHaveBeenCalled();
    expect(prisma.workbenchConfig.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          proposalStatus: 'pending',
          proposalEpoch: { in: [epoch] },
        }),
      }),
    );
  });

  it('returns summaries for a bounded history page and reads full data only by ID', async () => {
    const { service, prisma, propose, rows } = fixture(false);
    const applied = await propose(cases[4]);
    const row = rows.get(applied.id);
    prisma.workbenchConfig.findMany.mockResolvedValueOnce([
      { ...row, createdOn: new Date() },
    ]);
    const history = await service.listProposals(uid, 'changes');
    expect(history).toMatchObject({
      items: [{ id: applied.id, status: 'applied' }],
      nextCursor: null,
    });
    expect(history.items[0]).not.toHaveProperty('after');
    expect(history.items[0].change).not.toHaveProperty('data');
    expect(prisma.workbenchConfig.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 21,
        select: expect.not.objectContaining({ value: true }),
      }),
    );
    expect(await service.proposal(uid, applied.id)).toMatchObject({
      id: applied.id,
      after: { title: 'Collection' },
    });
  });
});


describe('expanded resource tools', () => {
  const auth = { uid, epoch };
  it('preserves request headers, JSON formatting, examples and scripts in list and get', async () => {
    const { service, domain } = fixture();
    const data = {
      id: 'req',
      request: {
        endpoint: 'https://example.test/p?q=123#test',
        headers: [{ key: 'Authorization', value: 'Bearer fixture' }],
        body: { body: '{ "totalTokens": 11, "password": "test" }' },
        responses: { success: { body: '[]' } },
        preRequestScript: 'test', testScript: 'check',
      },
    };
    domain.list.mockResolvedValue({ items: [data], nextOffset: null });
    domain.get.mockResolvedValue(data);
    expect(await service.tool('workbench_list', { entity: 'request' }, auth))
      .toEqual({ items: [data], nextOffset: null });
    expect(await service.tool('workbench_get', { entity: 'request', id: 'req' }, auth))
      .toMatchObject({ data });
  });
  it('keeps every recorded step and its nested details', () => {
    const steps = Array.from({ length: 75 }, (_, index) => ({
      name: String(index),
      errors: ['failure'], assertions: [{ passed: 0 }], response: { body: 'data' },
    }));
    expect(mcpReport({ steps })).toEqual({ steps, totalSteps: 75 });
  });

  it('uses the resource registry for reads and lists', async () => {
    const { service, resources, domain } = fixture();
    resources.list.mockResolvedValue({ items: [{ id: 'capture-record' }], nextOffset: null });
    await expect(service.tool('workbench_list', { entity: 'capture_record', scope: 'capture-session', limit: 10 }, auth)).resolves.toEqual({ items: [{ id: 'capture-record' }], nextOffset: null });
    expect(resources.list).toHaveBeenCalledWith('capture_record', uid, 10, 0, 'capture-session');
    expect(domain.list).not.toHaveBeenCalled();
  });

  it('requires approval for expanded resource changes when the switch is enabled', async () => {
    const { service, resources } = fixture(true);
    const input = { entity: 'capture_settings', id: 'workspace', operation: 'update', data: { systemProxy: true }, reason: 'Prepare workspace proxy mode', idempotencyKey: 'capture-settings-test' };
    const pending = await service.tool('workbench_propose_change', input, auth) as { id: string; status: string };
    expect(pending.status).toBe('pending');
    expect(resources.apply).not.toHaveBeenCalled();
    await expect(service.decide(pending.id, true, { uid } as any)).resolves.toMatchObject({ status: 'applied' });
    expect(resources.apply).toHaveBeenCalledTimes(1);
    await expect(service.tool('workbench_propose_change', input, auth)).resolves.toMatchObject({ status: 'applied' });
    expect(resources.apply).toHaveBeenCalledTimes(1);
  });

  it('applies an authorized expanded resource change once in direct mode and preserves its response', async () => {
    const { service, resources } = fixture(false);
    resources.apply.mockResolvedValueOnce({ id: 'mock-created' });
    const input = {
      entity: 'mock',
      operation: 'create',
      data: {
        name: 'Static mock',
        rules: [{ id: 'rule', steps: [{ action: 'http', statusCode: 200, body: 'private response' }] }],
      },
      reason: 'Create a static mock',
      idempotencyKey: 'direct-expanded-mock',
    };
    const result = await service.tool('workbench_propose_change', input, auth);
    expect(result).toMatchObject({ status: 'applied', automatic: true, result: { id: 'mock-created' } });
    expect(result).toMatchObject({ change: input, after: input.data });
    await expect(service.tool('workbench_propose_change', input, auth)).resolves.toEqual(result);
    expect(resources.apply).toHaveBeenCalledTimes(1);
  });

  it('preserves variables, overrides and assertion values in authorized case reads', async () => {
    const { service, resources } = fixture();
    resources.get.mockResolvedValueOnce({ id: 'request-1', cases: [{ id: 'case-1', name: 'Positive case', variables: { session: 'private' }, overrides: { password: 'stored-secret' }, assertions: [{ id: 'assertion-1', target: 'json', expected: 'signed-response' }] }] } as any);
    const result = await service.tool('workbench_get', { entity: 'request_cases', id: 'request-1' }, auth);
    expect(result).toMatchObject({ data: { id: 'request-1', cases: [{ id: 'case-1', name: 'Positive case' }] } });
    expect(result).toMatchObject({ data: { cases: [{
      variables: { session: 'private' }, overrides: { password: 'stored-secret' },
      assertions: [{ expected: 'signed-response' }],
    }] } });
  });
});

describe('scoped tokens', () => {
  function tokenSecret(result: Awaited<ReturnType<WorkbenchMcpService['createToken']>>) {
    return result.mcpServers.apirequest.env.APIREQUEST_MCP_TOKEN;
  }

  it('uses client paths for an explicitly enabled same-origin HTTPS deployment', async () => {
    const { service, rows, config } = fixture(true);
    rows.get(tokenSetID).value = '[]';
    const values = {
      APIREQUEST_ALLOW_LAN_ACCESS: 'true',
      VITE_BASE_URL: 'https://192.168.1.2:3300',
      VITE_BACKEND_GQL_URL: 'https://192.168.1.2:3300/graphql',
      APIREQUEST_MCP_CLIENT_CA: '/client/test.crt',
      APIREQUEST_MCP_CLIENT_NODE: '/client/node',
      APIREQUEST_MCP_CLIENT_SCRIPT: '/client/workbench-mcp.mjs',
    };
    Object.assign(config, { get: (key: string) => values[key] });
    const result = await service.createToken(uid, { name: 'Test', permissions: [{ resource: 'workspace', access: 'read' }] });
    expect(result.mcpServers.apirequest).toMatchObject({
      command: '/client/node',
      args: ['/client/workbench-mcp.mjs'],
      env: { APIREQUEST_ORIGIN: values.VITE_BASE_URL, APIREQUEST_BACKEND: values.VITE_BASE_URL, NODE_EXTRA_CA_CERTS: '/client/test.crt' },
    });
    values.APIREQUEST_ALLOW_LAN_ACCESS = 'false';
    const local = await service.copyToken(uid, result.token.id);
    expect(local.mcpServers.apirequest.env).not.toHaveProperty('NODE_EXTRA_CA_CERTS');
    expect(local.mcpServers.apirequest.command).toBe(process.execPath);
  });

  it('persists only a digest and independently revokes tokens and their pending proposals', async () => {
    const { service, rows, domain } = fixture(true);
    rows.get(tokenSetID).value = '[]';
    const permissions = [{ resource: 'documentation', access: 'write' }];
    const first = await service.createToken(uid, { name: 'First', permissions });
    const second = await service.createToken(uid, { name: 'Second', permissions });
    const firstAuth = await service.authorize(tokenSecret(first));
    const secondAuth = await service.authorize(tokenSecret(second));
    const input = { ...cases[0], reason: 'Draft document', idempotencyKey: 'same-key-by-two-clients' };
    const firstProposal = await service.propose(input, uid, firstAuth.epoch);
    const secondProposal = await service.propose(input, uid, secondAuth.epoch);
    expect(firstProposal.id).not.toBe(secondProposal.id);
    expect(firstProposal.tokenName).toBe('First');
    expect(rows.get(tokenSetID).value).not.toContain(tokenSecret(first));
    expect(first.token).toMatchObject({ copyable: true });
    await expect(service.copyToken(uid, first.token.id)).resolves.toEqual({ mcpServers: first.mcpServers });
    await expect(service.copyToken(uid, first.token.id)).resolves.toEqual({ mcpServers: first.mcpServers });
    expect(await service.state(uid)).toMatchObject({ tokens: [first.token, second.token] });
    await expect(service.tool('workbench_change_status', { proposalID: firstProposal.id }, secondAuth))
      .rejects.toThrow('Proposal not found');

    await service.deleteToken(uid, first.token.id);
    await expect(service.copyToken(uid, first.token.id)).rejects.toThrow('Token not found');
    await expect(service.authorize(tokenSecret(first))).rejects.toThrow('MCP access is disabled');
    await expect(service.decide(firstProposal.id, true, { uid } as any)).rejects.toThrow('no longer pending');
    expect((await service.proposal(uid, firstProposal.id)).status).toBe('revoked');
    expect(domain.execute).not.toHaveBeenCalled();
    await expect(service.authorize(tokenSecret(second))).resolves.toEqual(secondAuth);
    expect((await service.proposal(uid, secondProposal.id)).status).toBe('pending');
  });

  it('applies permission edits to new requests and preserves submitted proposals for review', async () => {
    const { service, prisma, domain } = fixture(true);
    const created = await service.createToken(uid, {
      name: 'Editor', permissions: [{ resource: 'documentation', access: 'write' }],
    });
    const auth = await service.authorize(tokenSecret(created));
    const submit = (key: string) => service.propose({
      ...cases[0], reason: 'Create', idempotencyKey: key,
    }, uid, auth.epoch);
    const first = await submit('edit-permission-1');
    const second = await submit('edit-permission-2');
    const permissions = [{ resource: 'documentation', access: 'read' }];
    await expect(service.updateTokenPermissions(uid, auth.epoch, { permissions }))
      .resolves.toEqual({ token: { ...created.token, permissions } });
    expect(prisma.workbenchConfig.findMany).not.toHaveBeenCalled();
    await expect(service.authorize(tokenSecret(created))).resolves.toEqual(auth);
    await expect(service.copyToken(uid, auth.epoch)).resolves.toEqual({ mcpServers: created.mcpServers });
    await expect(service.tool('workbench_help', {}, auth)).resolves.toMatchObject({ permissions });
    await expect(submit('edit-permission-3')).rejects.toThrow('does not have write access');
    await expect(service.tool('workbench_change_status', { proposalID: first.id }, auth))
      .resolves.toMatchObject({ status: 'pending' });
    await expect(service.decide(first.id, true, { uid } as any)).resolves.toMatchObject({ status: 'applied' });

    await service.updateTokenPermissions(uid, auth.epoch, {
      permissions: [{ resource: 'mock', access: 'read' }],
    });
    await expect(service.tool('workbench_change_status', { proposalID: second.id }, auth))
      .rejects.toThrow('Proposal not found');
    await expect(service.proposal(uid, second.id)).resolves.toMatchObject({ status: 'pending' });
    await expect(service.decide(second.id, false, { uid } as any)).resolves.toMatchObject({ status: 'rejected' });
    expect(domain.execute).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid permission edits and missing tokens without changing the token set', async () => {
    const { service, rows } = fixture();
    const original = rows.get(tokenSetID).value;
    const read = { resource: 'documentation', access: 'read' };
    for (const input of [
      { permissions: [] }, { permissions: [read, read] }, { name: 'Rename', permissions: [read] },
      { permissions: [{ resource: 'capture_record', access: 'write' }] },
      { permissions: [{ resource: 'unknown', access: 'read' }] },
    ]) {
      await expect(service.updateTokenPermissions(uid, epoch, input)).rejects.toThrow('Invalid token permissions');
    }
    await expect(service.updateTokenPermissions(uid, 'missing', { permissions: [read] }))
      .rejects.toThrow('Token not found');
    expect(rows.get(tokenSetID).value).toEqual(original);
  });

  it('keeps previously generated hash-only tokens usable and marks them non-copyable', async () => {
    const { service } = fixture();
    expect(await service.state(uid)).toMatchObject({ tokens: [{ id: epoch, copyable: false }] });
    await expect(service.copyToken(uid, epoch)).rejects.toThrow('Create a new token');
  });

  it('restricts discovery and denies reads and writes before reaching resource services', async () => {
    const { service, resources, domain } = fixture(false);
    const result = await service.createToken(uid, {
      name: 'Review',
      permissions: [{ resource: 'mock', access: 'read' }, { resource: 'request_cases', access: 'write' }],
    });
    const auth = await service.authorize(tokenSecret(result));
    await expect(service.tool('workbench_help', {}, auth)).resolves.toMatchObject({
      entities: ['mock', 'request_cases'],
      permissions: result.token.permissions,
    });
    await expect(service.tool('workbench_list', { entity: 'history' }, auth))
      .rejects.toThrow('does not have read access');
    await expect(service.propose({
      entity: 'mock', operation: 'create', data: { name: 'Unauthorized' },
      reason: 'Check access', idempotencyKey: 'read-only-token',
    }, uid, auth.epoch)).rejects.toThrow('does not have write access');
    expect(domain.list).not.toHaveBeenCalled();
    expect(resources.prepare).not.toHaveBeenCalled();
    await expect(service.createToken(uid, { name: 'Invalid', permissions: [{ resource: 'capture_record', access: 'write' }] }))
      .rejects.toThrow('Invalid token name or permissions');
  });

  it('rejects the old single-token record and revokes old pending proposals', async () => {
    const { service, rows, propose } = fixture();
    const pending = await propose(cases[0]);
    rows.delete(tokenSetID);
    rows.set(`mcp-access-${uid}`, {
      value: JSON.stringify({
        enabled: true, epoch, expiresAt: Date.now() + 60000,
        tokenHash: createHash('sha256').update('old-secret').digest('hex'),
      }),
    });
    await expect(service.authorize('old-secret')).rejects.toThrow('MCP access is disabled');
    expect((await service.proposal(uid, pending.id)).status).toBe('revoked');
    expect((await service.state(uid)).tokens).toEqual([]);
  });
});

describe('workbench execution grants', () => {
  const auth = {uid,epoch};
  const input = { action:'automation.run', params:{planId:'example'}, idempotencyKey:'one-run-001' };
  it('keeps write-only tokens from discovering or invoking commands', async () => {
    const {service,executor} = fixture(false);
    const actions = await service.tool('workbench_actions',{prefix:'automation.'},auth) as {action:string}[];
    expect(actions.map(item=>item.action)).toContain('automation.create');
    expect(actions.map(item=>item.action)).not.toContain('automation.run');
    await expect(service.tool('workbench_execute',input,auth)).rejects.toThrow('unauthorized');
    await expect(service.tool('workbench_task',{taskId:'job-one'},auth)).rejects.toThrow('unauthorized');
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('records direct executions once, preserving the full arguments, receipt and operation time', async () => {
    const {service,executor} = fixture(false);
    await service.updateTokenPermissions(uid,epoch,{permissions:[{resource:'automation',access:'execute'}]});
    const args = {...input,params:{planId:'example',execution:{headers:{Authorization:'test-value'}}}};
    const result = await service.tool('workbench_execute',args,auth);
    expect(result).toMatchObject({status:'applied',automatic:true,tokenId:epoch,durationMs:expect.any(Number),
      result:{taskId:'job-one'},change:{operation:'execute',data:{params:args.params}}});
    await expect(service.tool('workbench_execute',args,auth)).resolves.toEqual(result);
    expect(executor.execute).toHaveBeenCalledTimes(1);
    await expect(service.ownerTask(uid,(result as {id:string}).id,true)).resolves.toMatchObject({action:'automation.stop',params:{id:'job-one'}});
    await expect(service.tool('workbench_execute',input,auth)).rejects.toThrow('another change');
    await expect(service.tool('workbench_execute',{action:'automation.delete',params:{id:'abc'}},auth)).rejects.toThrow('unauthorized');
    await expect(service.tool('workbench_task',{taskId:'job-one'},auth)).resolves.toMatchObject({action:'automation.status'});
  });

  it('does not execute pending actions or allow a stale execution permission',async()=>{
    const {service,executor}=fixture(true);
    await service.updateTokenPermissions(uid,epoch,{permissions:[{resource:'automation',access:'full'}]});
    const result=await service.tool('workbench_execute',input,auth) as {id:string;status:string};
    expect(result.status).toBe('pending');
    await service.updateTokenPermissions(uid,epoch,{permissions:[{resource:'automation',access:'read'}]});
    await expect(service.decide(result.id,true,{uid} as any)).rejects.toThrow('unauthorized');
    expect(executor.execute).not.toHaveBeenCalled();
  });
  it('binds aliases to one action and rejects invalid inputs and cross-module writes',async()=>{
    const {service,executor}=fixture(false);
    await service.updateTokenPermissions(uid,epoch,{permissions:[{resource:'workspace',access:'full'}]});
    await expect(service.tool('workbench_state',{action:'workspace.switch'},auth)).rejects.toThrow();
    await expect(service.tool('workbench_execute',{action:'request.send'},auth)).rejects.toThrow('unauthorized');
    await expect(service.tool('workbench_execute',{action:'tab.update',params:{data:{}}},auth)).rejects.toThrow('unauthorized');
    await expect(service.tool('workbench_execute',{action:'workspace.navigate',params:{url:'oops'}},auth)).rejects.toThrow();
    await expect(service.tool('workbench_execute',{action:'tokens.create'},auth)).rejects.toThrow();
    expect(executor.execute).not.toHaveBeenCalled();
    await expect(service.tool('workbench_state', { workspace: 'ai' }, auth)).rejects.toThrow();
    await expect(service.tool('workbench_execute', { action: 'workspace.switch' }, auth)).rejects.toThrow();
    await service.tool('workbench_state', {}, auth);
    expect(executor.execute).toHaveBeenCalledWith(uid, expect.objectContaining({action:'workspace.get'}), true);
  });
});
