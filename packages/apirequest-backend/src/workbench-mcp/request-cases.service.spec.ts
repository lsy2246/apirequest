import { WorkbenchRequestCasesService } from './request-cases.service';
import { newRequestCase } from '@apirequest/data';
import { WorkbenchAutomationService } from './automation.service';

jest.mock('src/utils', () => ({
  encrypt: (value: string) => value,
  decrypt: (value: string) => value,
}));

describe('server request cases', () => {
  const first = { ...newRequestCase(), id: 'case-1', name: 'First' };
  const prisma = {
    userRequest: { findFirst: jest.fn() },
    userRequestSummary: { findMany: jest.fn() },
    workbenchRequestCases: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const index = { index: jest.fn() };
  const service = new WorkbenchRequestCasesService(prisma as any, index as any);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.userRequest.findFirst.mockResolvedValue({ id: 'request-1' });
    prisma.workbenchRequestCases.findMany.mockResolvedValue([]);
    prisma.userRequestSummary.findMany.mockResolvedValue([
      { id: 'request-1', collectionID: 'folder', title: 'Request', gql: false },
    ]);
    index.index.mockResolvedValue({
      schemaVersion: 1,
      collections: [{ id: 'folder', parentID: null, title: 'Folder' }],
      requests: [],
      lazyRequests: true,
      revision: 'lazy-revision',
    });
  });

  it('includes saved plan requests in the catalog even without reusable cases', async () => {
    const catalog = await service.catalog('owner', ['request-1']);
    expect(catalog.index.requests).toHaveLength(1);
    expect(catalog.index.lazyRequests).toBe(false);
    expect(catalog.cases).toEqual({});
    expect(prisma.userRequestSummary.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userUid: 'owner', id: { in: ['request-1'] }, gql: false },
      }),
    );
  });

  it('writes validated cases against the server revision', async () => {
    prisma.workbenchRequestCases.updateMany.mockResolvedValue({ count: 1 });
    const saved = await service.replace('owner', 'request-1', {
      revision: 2,
      cases: [first],
    });
    expect(saved.revision).toBe(3);
    expect(prisma.workbenchRequestCases.updateMany).toHaveBeenCalledWith({
      where: { requestID: 'request-1', ownerUid: 'owner', revision: 2 },
      data: {
        value: expect.any(String),
        summary: [{ id: 'case-1', name: 'First' }],
        revision: { increment: 1 },
      },
    });
    expect(
      JSON.parse(
        prisma.workbenchRequestCases.updateMany.mock.calls[0][0].data.value,
      ),
    ).toEqual([first]);
  });

  it("rejects a stale revision instead of replacing another browser's work", async () => {
    prisma.workbenchRequestCases.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.replace('owner', 'request-1', {
        revision: 2,
        cases: [first],
      }),
    ).rejects.toThrow('Cases changed');
  });
});

describe('saved plan case snapshots', () => {
  it('keeps a saved case when the reusable case table is empty', async () => {
    const old = {
      ...newRequestCase(),
      id: 'saved-case',
      name: 'Saved version',
    };
    const prisma = { userRequest: { count: jest.fn().mockResolvedValue(1) } };
    const cases = {
      batchSnapshot: jest.fn().mockResolvedValue({ cases: {}, revisions: {} }),
    };
    const service = new WorkbenchAutomationService(
      prisma as any,
      {} as any,
      {} as any,
      undefined,
      cases as any,
    );
    const previous = {
      iterations: 1,
      delay: 0,
      stopOnError: false,
      persistResponses: true,
      keepVariableValues: false,
      executeScripts: true,
      selectedRequestIDs: ['request-1'],
      selectedCaseIDs: ['saved-case'],
      requestCases: { 'request-1': [old] },
    };
    const config = await (service as any).planConfig(
      'owner',
      previous,
      previous,
    );
    expect(config.requestCases['request-1']).toEqual([old]);
    await expect(
      (service as any).planConfig('owner', previous, previous, true),
    ).rejects.toThrow('Selected case no longer exists');
  });

  it('rejects a new plan selection if the reusable case changed after display', async () => {
    const current = {
      ...newRequestCase(),
      id: 'current-case',
      name: 'Current',
    };
    const prisma = { userRequest: { count: jest.fn().mockResolvedValue(1) } };
    const cases = {
      batchSnapshot: jest.fn().mockResolvedValue({
        cases: { 'request-1': [current] },
        revisions: { 'request-1': 2 },
      }),
    };
    const service = new WorkbenchAutomationService(
      prisma as any,
      {} as any,
      {} as any,
      undefined,
      cases as any,
    );
    const selected = {
      selectedRequestIDs: ['request-1'],
      selectedCaseIDs: ['current-case'],
    };
    await expect(
      (service as any).planConfig('owner', selected, undefined, false, {
        'request-1': 1,
      }),
    ).rejects.toThrow('Request cases changed');
    const config = await (service as any).planConfig(
      'owner',
      selected,
      undefined,
      false,
      {
        'request-1': 2,
      },
    );
    expect(config.requestCases['request-1']).toEqual([current]);
  });
});
