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
    $queryRaw: jest.fn(),
    $transaction: jest.fn().mockImplementation(async fn => fn(prisma)),
    userRequest: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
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
        where: { userUid: 'owner', gql: false },
      }),
    );
  });

  it('查询接口名时返回无用例接口，区分没有用例和部分用例', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ requestID: 'request-1', revision: 0, entry: null }]);
    const result = await service.catalog('owner', [], { type: 'search', query: 'Request' });
    expect(result.coverage?.requestIDs).toEqual(['request-1']);
    expect(result.cases).toEqual({});
    prisma.$queryRaw.mockResolvedValueOnce([{ requestID: 'request-1', revision: 1, summary: null, hasCases: true }]);
    const partial = await service.catalog('owner', ['request-1'], { type: 'selection', caseIDs: ['gone'] });
    expect(partial.coverage?.requestIDs).toEqual([]);
  });

  it('covers nested folders in a single recursive catalog read', async () => {
    index.index.mockResolvedValueOnce({
      collections: [
        { id: 'folder', parentID: null },
        { id: 'child', parentID: 'folder' },
        { id: 'grandchild', parentID: 'child' },
        { id: 'other', parentID: null },
      ],
      requests: [],
      lazyRequests: true,
      revision: 'lazy-revision',
    });
    prisma.userRequestSummary.findMany.mockResolvedValueOnce([
      { id: 'root-request' },
      { id: 'nested-request' },
      { id: 'empty-request' },
    ]).mockResolvedValueOnce([
      { id: 'root-request', collectionID: 'folder', gql: false },
      { id: 'nested-request', collectionID: 'grandchild', gql: false },
    ]);
    prisma.workbenchRequestCases.findMany.mockResolvedValueOnce([
      { requestID: 'root-request', summary: [{ id: 'root-case', name: 'Root' }], revision: 1 },
      { requestID: 'nested-request', summary: [{ id: 'nested-case', name: 'Nested' }], revision: 2 },
    ]);

    const catalog = await service.catalog('owner', [], {
      type: 'folder', collectionID: 'folder', recursive: true,
    });
    expect(index.index).toHaveBeenCalledTimes(1);
    expect(prisma.userRequestSummary.findMany).toHaveBeenNthCalledWith(1, {
      where: { userUid: 'owner', collectionID: { in: ['folder', 'child', 'grandchild'] }, gql: false },
      select: { id: true },
    });
    expect(catalog.coverage).toEqual({
      folderIDs: ['folder', 'child', 'grandchild'],
      requestIDs: ['root-request', 'nested-request', 'empty-request'],
    });
    expect(Object.keys(catalog.cases)).toEqual(['root-request', 'nested-request']);
    expect(catalog.revisions).toEqual({ 'root-request': 1, 'nested-request': 2 });
  });

  it('rejects a recursive catalog read outside the workspace', async () => {
    await expect(service.catalog('owner', [], {
      type: 'folder', collectionID: 'missing', recursive: true,
    })).rejects.toThrow('Collection not found');
    expect(prisma.userRequestSummary.findMany).not.toHaveBeenCalled();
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

describe('saved plan case selections', () => {
  const plan = {
    collectionID: 'folder',
    environmentID: null,
    rule: null,
  };
  const selection = {
    selectedRequestIDs: ['request-1'],
    selectedCaseIDs: ['case-1'],
  };
  const entry = { ...newRequestCase(), id: 'case-1', name: 'First' };

  function fixture() {
    const prisma = {
      userCollection: { findMany: jest.fn().mockResolvedValue([{ id: 'folder' }]) },
      userRequest: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([{
          id: 'request-1', collectionID: 'folder', workbenchCases: { summary: [entry] },
        }]),
      },
      workbenchConfig: {
        create: jest.fn(async ({ data }: { data: { value: string } }) => data),
      },
      $queryRaw: jest.fn(),
      $transaction: jest.fn().mockImplementation(async fn => fn(prisma)),
    };
    const domain = {
      get: jest.fn().mockResolvedValue({ id: 'folder', title: 'Folder' }),
    };
    const cases = { batchSnapshot: jest.fn() };
    const service = new WorkbenchAutomationService(
      prisma as any,
      domain as any,
      {} as any,
      undefined,
      cases as any,
    );
    return { service, prisma, cases };
  }

  it('rejects a missing reusable case even when the submitted plan includes its snapshot', async () => {
    const { service, prisma, cases } = fixture();
    cases.batchSnapshot.mockResolvedValue({ cases: {}, revisions: {} });
    await expect(
      service.save('owner', {
        ...plan,
        config: { ...selection, requestCases: { 'request-1': [entry] } },
        caseRevisions: { 'request-1': 0 },
      }),
    ).rejects.toThrow('Selected case no longer exists');
    expect(prisma.workbenchConfig.create).not.toHaveBeenCalled();
  });

  it('混合模式可仅保存原始请求，拒绝把已有用例的接口当作空接口执行', async () => {
    const { service, cases, prisma } = fixture();
    prisma.userRequest.findMany.mockResolvedValue([{ id: 'request-1', collectionID: 'folder', workbenchCases: null }]);
    cases.batchSnapshot.mockResolvedValue({ cases: {}, revisions: {} });
    const config = { ...selection, casesOnly: false, selectedCaseIDs: [] };
    await service.save('owner', { ...plan, config, caseRevisions: { 'request-1': 0 } });
    const saved = JSON.parse(prisma.workbenchConfig.create.mock.calls[0][0].data.value).config;
    expect(saved.followSelection).toEqual({ folderIDs: ['folder'], requestIDs: ['request-1'] });
    cases.batchSnapshot.mockResolvedValue({ cases: { 'request-1': [entry] }, revisions: { 'request-1': 1 } });
    await expect(service.save('owner', { ...plan, config })).rejects.toThrow('Request cases changed');
  });

  it('requires the current revision before saving the case IDs', async () => {
    const { service, prisma, cases } = fixture();
    cases.batchSnapshot.mockResolvedValue({
      cases: { 'request-1': [entry] },
      revisions: { 'request-1': 2 },
    });
    const config = { ...selection, requestCases: { 'request-1': [entry] } };
    await expect(
      service.save('owner', {
        ...plan,
        config,
        caseRevisions: { 'request-1': 1 },
      }),
    ).rejects.toThrow('Request cases changed');
    expect(prisma.workbenchConfig.create).not.toHaveBeenCalled();

    await service.save('owner', {
      ...plan,
      config,
      caseRevisions: { 'request-1': 2 },
    });
    const saved = JSON.parse(
      prisma.workbenchConfig.create.mock.calls[0][0].data.value,
    ).config;
    expect(saved).toMatchObject(selection);
    expect(saved.followSelection).toEqual({ folderIDs: ['folder'], requestIDs: ['request-1'] });
    expect(saved).not.toHaveProperty('requestCases');
  });
});
