import { publicationInput, publicationOptions, readPublicationOptions, prepareMcpCases, workbenchLimit, workbenchSyncModel, mcpResourceSchemas } from '@apirequest/data';
import type { PrismaService } from 'src/prisma/prisma.service';
import { CapacityService, capacityLimit, MIB } from './capacity.service';
import { safeJSON } from 'src/workbench-mcp/contract';

function fixture() {
  const db = {
    findUnique: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const service = new CapacityService(
    { workbenchConfig: db } as unknown as PrismaService,
  );
  return { service, db };
}

describe('service capacity', () => {
  const owner = 'owner';

  it('starts with existing limits, applies saved values and supports reset', async () => {
    const { service, db } = fixture();
    expect(service.current.relayConcurrency).toBe(32);
    await service.save(owner, { relayConcurrency: 2, batchReads: 4, responsePreviewKiB: 64 }, 0);
    expect(service.view().values.responsePreviewKiB).toBe(64);
    expect(service.rate('batchReads')).toEqual({ limit: 4, ttl: 10000 });
    expect(service.rate('externalMcp')).toEqual({ limit: 0, ttl: 10000 });
    expect(service.current.relayConcurrency).toBe(2);
    expect(db.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ownerUid: owner, revision: 1 }),
      }),
    );
    await service.save(owner, {}, 1);
    expect(service.current.responsePreviewKiB).toBe(256);
    expect(service.current.relayConcurrency).toBe(32);
  });

  it('accepts long names and schedule intervals without per-field quotas', () => {
    const name = '文'.repeat(4096);
    expect(mcpResourceSchemas.mock.safeParse({ name }).success).toBe(true);
    expect(publicationInput.parse({ title: name, requestIDs: ['r'] }).title).toBe(name);
    expect(mcpResourceSchemas.mock.safeParse({ name: ' ' }).success).toBe(false);
    const schedule = (minutes: number) => mcpResourceSchemas.automation_schedule
      .safeParse({ draftRule: { type: 'interval', minutes } }).success;
    expect(schedule(43200)).toBe(true);
    expect(schedule(0)).toBe(false);
    expect(schedule(Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it('keeps the active values if a concurrent update wins', async () => {
    const { service, db } = fixture();
    await service.save(owner, { relayConcurrency: 2 }, 0);
    db.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.save(owner, { relayConcurrency: 3 }, 1),
    ).rejects.toThrow('Reload');
    expect(service.current.relayConcurrency).toBe(2);
  });

  it('uses the JSON transport setting for MCP and still rejects unsafe keys', async () => {
    const { service } = fixture();
    const path = '/v1/workbench-mcp/tool';
    expect(service.jsonBodyLimit(path)).toBe(100 * MIB);
    await service.save(owner, { jsonBodyMaxMiB: 2 }, 0);
    expect(service.jsonBodyLimit(path)).toBe(2 * MIB);
    expect(() => safeJSON({ data: '界'.repeat(350000) })).not.toThrow();
    expect(() => safeJSON({ constructor: 'forbidden' })).toThrow('不安全');
    await service.save(owner, {}, 1);
    expect(service.jsonBodyLimit(path)).toBe(100 * MIB);
  });

  it('applies configured values above the former ranges and allows disabled rate groups on LAN', async () => {
    const { service } = fixture();
    const values = {
      workspaceReads: 0,
      batchReads: 0,
      rateWindowSeconds: 300,
      detailBatchSize: 10001,
      relayConcurrency: 129,
      relayTimeoutSeconds: 900,
      relayBodyMiB: 90,
      collectionImportMiB: 125,
      configImportMiB: 150,
    };
    await service.save(owner, values, 0);
    expect(service.current).toMatchObject(values);
    expect(service.view().fields.detailBatchSize).toEqual({ default: 200 });
    expect(service.rate('workspaceReads')).toEqual({ limit: 0, ttl: 300000 });
    expect(service.jsonBodyLimit('/v1/workbench-mcp/data/workspace/import')).toBe(150 * MIB);
    expect(service.jsonBodyLimit('/v1/auth/local-collections')).toBeGreaterThan(125 * MIB);
    expect(service.jsonBodyLimit('/v1/auth/local-relay')).toBeGreaterThan(120 * MIB);
    expect(service.jsonBodyLimit('/graphql')).toBe(100 * MIB);
  });

  it('accepts all publication channels while preserving timeout settings', async () => {
    const { service } = fixture();
    const options = { channelIDs: ['a', 'b'], shareHistory: true };
    await service.save(owner, { taskResultMinutes: 35792, caseDefaultTimeoutMs: 3_000_000_000 }, 0);
    expect(publicationOptions.safeParse(options).success).toBe(true);
    expect(readPublicationOptions(options)).toEqual(options);
    expect(workbenchLimit('caseDefaultTimeoutMs')).toBe(3_000_000_000);
    await service.save(owner, {}, 1);
  });

  it('rejects invalid values and durations the runtime cannot represent', async () => {
    const { service } = fixture();
    await expect(service.save(owner, { detailBatchSize: 0 }, 0)).rejects.toThrow('detailBatchSize');
    await expect(service.save(owner, { workspaceReads: -1 }, 0)).rejects.toThrow('workspaceReads');
    await expect(service.save(owner, { batchReads: 1.5 }, 0)).rejects.toThrow('batchReads');
    await expect(service.save(owner, { taskResultMinutes: Number.MAX_SAFE_INTEGER }, 0)).rejects.toThrow('taskResultMinutes');
    await expect(service.save(owner, { rateWindowSeconds: 2147484 }, 0)).rejects.toThrow('rateWindowSeconds');
    await expect(service.save(owner, { relayTimeoutSeconds: 2147484 }, 0)).rejects.toThrow('relayTimeoutSeconds');
  });

  it('restores saved capacity values, including disabled rate groups on LAN', async () => {
    const { service, db } = fixture();
    db.findUnique.mockResolvedValueOnce({
      value: JSON.stringify({
        workspaceReads: 0,
        collectionImportMiB: 1,
      }),
      revision: 3,
    });
    await service.onModuleInit();
    expect(service.current.workspaceReads).toBe(0);
    expect(() => service.checkCollectionSize('界'.repeat(350000))).toThrow(
      'exceeds 1 MiB',
    );
    expect(service.view().revision).toBe(3);
  });

  it('MCP 用例、规则和配置包不按条数截断', async () => {
    const { service } = fixture();
    const examples = Array.from({ length: 201 }, (_, index) => ({
      id: String(index), name: '模型', variables: {}, timeoutMs: 3_600_001,
    }));
    expect(prepareMcpCases([], { cases: examples })).toHaveLength(201);
    await service.save(owner, {
      taskResultMinutes: 120, caseDefaultTimeoutMs: 4_000_000,
      loadMaxRequests: 500000, mockScriptTimeoutMs: 1,
    }, 0);
    try {
      expect(prepareMcpCases([], { cases: examples })).toHaveLength(201);
      expect(prepareMcpCases(examples, { changes: [
        { operation: 'upsert', id: 'new', data: { name: '新增' } },
      ] })).toHaveLength(202);
      expect(mcpResourceSchemas.mock.safeParse({ rules: examples }).success).toBe(true);
      expect(workbenchSyncModel.PackageSchema.safeParse({
        format: 'apirequest.config', createdAt: new Date().toISOString(),
        entries: Array.from({ length: 20001 }, (_, index) => ({
          kind: 'request', id: 'request:' + index, name: '请求', data: {},
        })),
      }).success).toBe(true);
      expect(service.jsonBodyLimit('/v1/workbench-mcp/tool')).toBe(100 * MIB);
      expect(workbenchLimit('caseDefaultTimeoutMs')).toBe(4_000_000);
      expect(capacityLimit('taskResultMinutes')).toBe(120);
    } finally {
      await service.save(owner, {}, 1);
    }
    expect(capacityLimit('taskResultMinutes')).toBe(60);
    expect(workbenchLimit('caseDefaultTimeoutMs')).toBe(10000);
  });

  it('keeps explicit settings and loads old workspaces without retired quotas', async () => {
    const { service, db } = fixture();
    db.findUnique.mockResolvedValueOnce({
      revision: 9, value: JSON.stringify({ mcpResourceOffset: 4, proposalHistoryLimit: 1, captureRuleCount: 30, mcpNameChars: 10, loadMaxRequests: 150 }),
    });
    await service.onModuleInit();
    expect(service.view().values).not.toHaveProperty('proposalHistoryLimit');
    expect(service.view().values).not.toHaveProperty('mcpResourceOffset');
    expect(service.view().fields).not.toHaveProperty('captureRuleCount');
    expect(service.view().fields).not.toHaveProperty('mcpNameChars');
    expect(workbenchLimit('loadMaxRequests')).toBe(150);
    await service.save(owner, { loadMaxRequests: 0 }, 9);
    expect(workbenchLimit('loadMaxRequests')).toBe(Infinity);
    expect(service.current.publicMock).toBeGreaterThan(0);
    expect(() => safeJSON({ data: 'x'.repeat(3 * MIB) })).not.toThrow();
    expect(mcpResourceSchemas.capture_rules.safeParse({
      rules: Array(31).fill({ match: '/test', action: 'pause_request' }),
    }).success).toBe(true);
  });

  it('rejects retired settings instead of silently accepting them', async () => {
    const { service } = fixture();
    await expect(service.save(owner, { mcpNameChars: 10 }, 0)).rejects.toThrow('Unknown capacity setting');
    await expect(service.save(owner, { sessionRequests: 100 }, 0)).rejects.toThrow('Unknown capacity setting');
    await expect(service.save(owner, { relayMaxTimeoutSeconds: 600 }, 0)).rejects.toThrow('Unknown capacity setting');
    await expect(service.save(owner, { mcpConfigChars: 512000 }, 0)).rejects.toThrow('Unknown capacity setting');
  });
});
