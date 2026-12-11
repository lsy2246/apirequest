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

  test('accepts a request that the editor can parse', async () => {
    await expect(create({ endpoint: 'https://example.com', method: 'POST' }))
      .resolves.toMatchObject({ request: { v: '17', name: 'Example' } });
  });

  test('accepts a GraphQL request that the editor can parse', async () => {
    jest.spyOn(service, 'get').mockResolvedValue({ id: 'folder', type: 'GQL' });
    await expect(service.normalize(
      {
        entity: 'request',
        operation: 'create',
        data: {
          title: 'GraphQL',
          type: 'GQL',
          collectionID: 'folder',
          request: { url: 'https://example.com/graphql', query: '{ health }' },
        },
        reason: 'Import request',
        idempotencyKey: 'example-graphql-001',
      },
      null,
      'owner',
    )).resolves.toMatchObject({ request: { v: 10, name: 'GraphQL' } });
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
    { v: 17 },
    { body: { contentType: 'application/unknown', body: 'hello' } },
  ])('rejects a request the editor cannot parse: %j', async (request) => {
    await expect(create(request)).rejects.toBeInstanceOf(BadRequestException);
  });
});
