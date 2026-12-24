import { BadRequestException } from '@nestjs/common';
import { McpDomainService } from './domain.service';

describe('MCP request normalization', () => {
  const service = new McpDomainService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );

  beforeEach(() => {
    jest.spyOn(service, 'get').mockImplementation(async (kind) => {
      if (kind === 'collection') return { id: 'folder', type: 'REST' };
      throw new Error(`Unexpected reference: ${kind}`);
    });
  });

  afterEach(() => jest.restoreAllMocks());

  const create = (request: Record<string, unknown>) =>
    service.normalize(
      {
        entity: 'request',
        operation: 'create',
        data: { title: 'Example', collectionID: 'folder', request },
        reason: 'Import request',
        idempotencyKey: 'example-request-001',
      },
      null,
      'owner',
    );

  test('allows reselecting the target of a plan emptied by deletion', async () => {
    const change = {
      entity: 'automation' as const, operation: 'update' as const, id:'plan',
      data: {collectionID:'folder',config:{selectedRequestIDs:['request'],selectedCaseIDs:['case']}},
      reason:'Select replacement cases',idempotencyKey:'reselect-automation-cases',
    };
    const before = {name:'Plan',config:{selectedRequestIDs:[],selectedCaseIDs:[]}};
    await expect(service.normalize(change,before,'owner')).resolves.toMatchObject(change.data);
    await expect(service.normalize(change,{...before,collectionID:'another'},'owner'))
      .rejects.toThrow('Changing the type');
  });

  test('accepts a request that the editor can parse', async () => {
    await expect(
      create({ endpoint: 'https://example.com', method: 'POST' }),
    ).resolves.toMatchObject({ request: { name: 'Example' } });
  });

  test('accepts a GraphQL request that the editor can parse', async () => {
    jest.spyOn(service, 'get').mockResolvedValue({ id: 'folder', type: 'GQL' });
    await expect(
      service.normalize(
        {
          entity: 'request',
          operation: 'create',
          data: {
            title: 'GraphQL',
            type: 'GQL',
            collectionID: 'folder',
            request: {
              url: 'https://example.com/graphql',
              query: '{ health }',
            },
          },
          reason: 'Import request',
          idempotencyKey: 'example-graphql-001',
        },
        null,
        'owner',
      ),
    ).resolves.toMatchObject({ request: { name: 'GraphQL' } });
  });

  test('omits the removed REST authorization field and keeps explicit headers', async () => {
    const headers = [
      {
        key: 'Authorization',
        value: 'Bearer example',
        active: true,
        description: '',
      },
    ];
    const normalized = await create({
      auth: { authType: 'invalid', authActive: true },
      headers,
    });
    expect(normalized).toMatchObject({ request: { headers } });
    expect(normalized).not.toHaveProperty('request.auth');
  });

  test.each([
    { method: 17 },
    { body: { contentType: 'application/unknown', body: 'hello' } },
  ])('rejects a request the editor cannot parse: %j', async (request) => {
    await expect(create(request)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('MCP full reads', () => {
  const findMany = jest.fn();
  const findFirst = jest.fn();
  const delegate = { findMany, findFirst };
  const domain = new McpDomainService(
    {
      userCollection: delegate,
      userRequest: delegate,
      publishedDocs: delegate,
    } as any,
    null,
    null,
    null,
    null,
  );
  const grants = [{ resource: 'request', access: 'read' as const }];

  it('returns matching stored fields including nested examples without projecting the wire schema', async () => {
    const row = {
      id: 'example',
      orderIndex: 2,
      updatedOn: new Date(),
      mockExamples: [],
      request: {
        endpoint: '/test',
        description: 'Example',
        responses: {
          test: { code: 201, originalRequest: { extension: false } },
        },
      },
    };
    findMany.mockResolvedValueOnce([row, { id: 'next' }]);
    findFirst.mockResolvedValueOnce(row);
    await expect(
      domain.list('request', 'owner', 1, 0, grants),
    ).resolves.toEqual({ items: [row], nextOffset: 1 });
    await expect(
      domain.get('request', row.id, 'owner', grants),
    ).resolves.toEqual(row);
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: row.id, userUid: 'owner' },
    });
  });

  it('includes immediate directory contents only with the matching grants', async () => {
    findMany.mockResolvedValue([]);
    await domain.list('collection', 'owner', 10, 0, [
      { resource: 'collection', access: 'read' },
    ]);
    expect(findMany.mock.calls[0][0].include.requests).toBe(false);
    await domain.list('collection', 'owner', 10, 0, grants);
    expect(findMany.mock.calls[1][0].include).toMatchObject({
      children: { where: { userUid: 'owner' } },
      requests: { where: { userUid: 'owner' } },
    });
  });

  it('reads all publication revisions for the current workspace', async () => {
    findFirst.mockResolvedValueOnce({ id: 'doc', revisions: [] });
    await domain.get('documentation', 'doc', 'owner', [
      { resource: 'documentation', access: 'read' },
    ]);
    expect(findFirst.mock.calls[0][0]).toMatchObject({
      where: { id: 'doc', workspaceID: 'owner', creatorUid: 'owner' },
      include: { revisions: { orderBy: { revision: 'desc' } } },
    });
  });
});
