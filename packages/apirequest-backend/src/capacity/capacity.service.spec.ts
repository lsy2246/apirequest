import { publicationOptions, readPublicationOptions, prepareMcpCases, workbenchLimit, workbenchSyncModel, mcpResourceSchemas } from '@apirequest/data';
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
    expect(service.rate('externalMcp')).toEqual({ limit: 100, ttl: 10000 });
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

  it('keeps the active values if a concurrent update wins', async () => {
    const { service, db } = fixture();
    await service.save(owner, { relayConcurrency: 2 }, 0);
    db.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.save(owner, { relayConcurrency: 3 }, 1),
    ).rejects.toThrow('Reload');
    expect(service.current.relayConcurrency).toBe(2);
  });

  it('applies a changed MCP payload limit immediately and restores the default', async () => {
    const { service } = fixture();
    await service.save(owner, { mcpConfigMiB: 1 }, 0);
    expect(capacityLimit('mcpConfigMiB')).toBe(1);
    expect(() => safeJSON({ data: '界'.repeat(350000) })).toThrow(
      '单份配置内容超过上限',
    );
    await service.save(owner, {}, 1);
    expect(() => safeJSON({ data: '界'.repeat(350000) })).not.toThrow();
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

  it('keeps saved publication channels readable when reducing the write limit', async () => {
    const { service } = fixture();
    const options = { channelIDs: ['a', 'b'], shareHistory: true };
    await service.save(owner, { notificationChannels: 1, caseDefaultTimeoutMs: 3_000_000_000 }, 0);
    expect(publicationOptions.safeParse(options).success).toBe(false);
    expect(readPublicationOptions(options)).toEqual(options);
    expect(workbenchLimit('caseDefaultTimeoutMs')).toBe(3_000_000_000);
    await service.save(owner, {}, 1);
  });

  it('rejects invalid values and durations the runtime cannot represent', async () => {
    const { service } = fixture();
    await expect(service.save(owner, { detailBatchSize: 0 }, 0)).rejects.toThrow('detailBatchSize');
    await expect(service.save(owner, { workspaceReads: -1 }, 0)).rejects.toThrow('workspaceReads');
    await expect(service.save(owner, { batchReads: 1.5 }, 0)).rejects.toThrow('batchReads');
    await expect(service.save(owner, { workspaceImportEntries: 0 }, 0)).rejects.toThrow('workspaceImportEntries');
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

  it('同一份配置同时控制 MCP、用例、规则、配置包及桥接请求的入口', async () => {
    const { service } = fixture();
    const examples = Array.from({ length: 201 }, (_, index) => ({
      id: String(index), name: '模型', variables: {}, timeoutMs: 3_600_001,
    }));
    expect(() => prepareMcpCases([], { cases: examples })).toThrow();
    await service.save(owner, {
      proposalHistoryLimit: 50000, mcpCaseCount: 201, mockRuleCount: 201,
      mcpConfigMiB: 250, workspaceImportEntries: 30000, caseDefaultTimeoutMs: 4_000_000,
      loadMaxRequests: 500000, mockScriptTimeoutMs: 1,
    }, 0);
    try {
      expect(prepareMcpCases([], { cases: examples })).toHaveLength(201);
      expect(() => prepareMcpCases(examples, { changes: [
        { operation: 'upsert', id: 'new', data: { name: '新增' } },
      ] })).toThrow('Too many cases');
      expect(mcpResourceSchemas.mock.safeParse({ rules: examples }).success).toBe(true);
      expect(workbenchSyncModel.PackageSchema.safeParse({
        format: 'apirequest.config', createdAt: new Date().toISOString(),
        entries: Array.from({ length: 20001 }, (_, index) => ({
          kind: 'request', id: 'request:' + index, name: '请求', data: {},
        })),
      }).success).toBe(true);
      expect(service.jsonBodyLimit('/v1/workbench-mcp/tool')).toBeGreaterThan(250 * MIB);
      expect(workbenchLimit('caseDefaultTimeoutMs')).toBe(4_000_000);
      expect(capacityLimit('proposalHistoryLimit')).toBe(50000);
    } finally {
      await service.save(owner, {}, 1);
    }
    expect(capacityLimit('proposalHistoryLimit')).toBe(10000);
    expect(workbenchLimit('caseDefaultTimeoutMs')).toBe(10000);
  });

  it('rejects retired settings instead of silently accepting them', async () => {
    const { service } = fixture();
    await expect(service.save(owner, { sessionRequests: 100 }, 0)).rejects.toThrow('Unknown capacity setting');
    await expect(service.save(owner, { relayMaxTimeoutSeconds: 600 }, 0)).rejects.toThrow('Unknown capacity setting');
    await expect(service.save(owner, { mcpConfigChars: 512000 }, 0)).rejects.toThrow('Unknown capacity setting');
  });
});
