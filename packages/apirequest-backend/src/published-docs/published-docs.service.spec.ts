import { projectSnapshot } from './public-snapshot';
import { Prisma, PublishedDocs as DBPublishedDocs } from 'src/generated/prisma/client';
import { mockDeep, mockReset } from 'jest-mock-extended';
import {
  PUBLISHED_DOCS_DELETION_FAILED,
  PUBLISHED_DOCS_INVALID_COLLECTION,
  PUBLISHED_DOCS_NOT_FOUND,
} from 'src/errors';
import * as E from 'fp-ts/Either';
import { PrismaService } from 'src/prisma/prisma.service';
import { User } from 'src/user/user.model';
import { WorkspaceType } from 'src/types/WorkspaceTypes';
import { PublishedDocsService } from './published-docs.service';
import { PublishedDocsController } from './published-docs.controller';
import { PublishedDocs } from './published-docs.model';
import { UserCollectionService } from 'src/user-collection/user-collection.service';
import { ConfigService } from '@nestjs/config';

// 只模拟用到的数据库操作，避免深度展开 Prisma 的递归查询条件和关联对象。
type MockDelegate<T extends keyof PrismaService, K extends keyof PrismaService[T]> =
  Record<K, jest.Mock>;
const mockPrisma = mockDeep<{
  publishedDocs: MockDelegate<'publishedDocs', 'findFirst' | 'findUnique' | 'findMany' |
    'create' | 'update' | 'updateMany' | 'delete' | 'deleteMany'>;
  publicationRevision: MockDelegate<'publicationRevision', 'findFirst' | 'create' | 'groupBy'>;
  user: MockDelegate<'user', 'findUnique'>;
  userRequestSummary: MockDelegate<'userRequestSummary', 'findMany'>;
  userCollection: MockDelegate<'userCollection', 'findMany' | 'findUnique'>;
  userEnvironment: MockDelegate<'userEnvironment', 'findFirst' | 'findUnique'>;
  $transaction: jest.Mock;
}>();
const mockUserCollectionService = mockDeep<UserCollectionService>();
const mockConfigService = mockDeep<ConfigService>();

let publishedDocsService: PublishedDocsService;

const currentTime = new Date();

const user: User = {
  uid: '123344',
  email: 'dwight@dundermifflin.com',
  displayName: 'Dwight Schrute',
  photoURL: 'https://en.wikipedia.org/wiki/Dwight_Schrute',
  lastLoggedOn: currentTime,
  lastActiveOn: currentTime,
  createdOn: currentTime,
};

const userPublishedDoc: DBPublishedDocs = {
  id: 'pub_doc_1',
  slug: 'slug-collection-1',
  title: 'User API Documentation',
  documentTree: {},
  workspaceType: WorkspaceType.USER,
  workspaceID: user.uid,
  collectionID: 'collection_1',
  creatorUid: user.uid,
  metadata: {},
  environmentID: null,
  environmentName: null,
  environmentVariables: null,
  createdOn: currentTime,
  updatedOn: currentTime,
};

const userPublishedDocCasted: PublishedDocs = {
  id: userPublishedDoc.id,
  slug: userPublishedDoc.slug,
  title: userPublishedDoc.title,
  documentTree: JSON.stringify(userPublishedDoc.documentTree),
  workspaceType: userPublishedDoc.workspaceType,
  workspaceID: userPublishedDoc.workspaceID,
  metadata: JSON.stringify(userPublishedDoc.metadata),
  environmentName: null,
  environmentVariables: null,
  createdOn: userPublishedDoc.createdOn,
  updatedOn: userPublishedDoc.updatedOn,
  url: `${mockConfigService.get('VITE_BASE_URL')}/view/${userPublishedDoc.slug}`,
};

beforeEach(() => {
  mockReset(mockPrisma);
  mockPrisma.publicationRevision.create.mockResolvedValue({ createdOn: currentTime });
  mockReset(mockUserCollectionService);
  publishedDocsService = new PublishedDocsService(
    mockPrisma as unknown as PrismaService,
    mockUserCollectionService,
    { url: (path: string) => `${mockConfigService.get("VITE_BASE_URL")}/${path}` } as any,
  );
});

describe('getPublishedDocByID', () => {
  test('should return a published document with valid ID and user access', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);

    const result = await publishedDocsService.getPublishedDocByID(
      userPublishedDoc.id,
      user,
    );
    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right).toMatchObject(userPublishedDocCasted);
    }
  });

  test('should throw PUBLISHED_DOCS_NOT_FOUND when ID is invalid', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.getPublishedDocByID(
      'invalid_id',
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

  test('should throw PUBLISHED_DOCS_NOT_FOUND when user does not have access', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      creatorUid: 'different_user',
    });

    const result = await publishedDocsService.getPublishedDocByID(
      userPublishedDoc.id,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

});

describe('getAllUserPublishedDocs', () => {
  test('should return a list of user published documents with pagination', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([userPublishedDoc]);

    const result = await publishedDocsService.getAllUserPublishedDocs(
      user.uid,
      { skip: 0, take: 10 },
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject(userPublishedDocCasted);
  });

  test('should return an empty array when no documents found', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([]);

    const result = await publishedDocsService.getAllUserPublishedDocs(
      user.uid,
      { skip: 0, take: 10 },
    );
    expect(result).toEqual([]);
  });

  test('should return paginated results correctly', async () => {
    const docs = [userPublishedDoc, { ...userPublishedDoc, id: 'pub_doc_3' }];
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([docs[0]]);

    const result = await publishedDocsService.getAllUserPublishedDocs(
      user.uid,
      { skip: 0, take: 1 },
    );
    expect(result).toHaveLength(1);
  });

});

describe('deletePublishedDoc', () => {
  test('should successfully delete a user published document', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.publishedDocs.delete.mockResolvedValueOnce(userPublishedDoc);

    const result = await publishedDocsService.deletePublishedDoc(
      userPublishedDoc.id,
      user,
    );
    expect(result).toEqualRight(true);
  });

  test('should throw PUBLISHED_DOCS_NOT_FOUND when document ID is invalid', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.deletePublishedDoc(
      'invalid_id',
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

  test('should throw PUBLISHED_DOCS_DELETION_FAILED when user does not have access', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      creatorUid: 'different_user',
    });

    const result = await publishedDocsService.deletePublishedDoc(
      userPublishedDoc.id,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_DELETION_FAILED);
  });

  test('should throw PUBLISHED_DOCS_DELETION_FAILED on database error', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.publishedDocs.delete.mockRejectedValueOnce(
      new Error('Database error'),
    );

    const result = await publishedDocsService.deletePublishedDoc(
      userPublishedDoc.id,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_DELETION_FAILED);
  });
});

describe('getPublishedDocsCreator', () => {
  test('should return the creator of a published document', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.user.findUnique.mockResolvedValueOnce(user as any);

    const result = await publishedDocsService.getPublishedDocsCreator(
      userPublishedDoc.id,
    );

    const expectedUser = user;

    expect(result).toEqualRight(expectedUser);
  });

  test('should throw PUBLISHED_DOCS_NOT_FOUND when document ID is invalid', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    const result =
      await publishedDocsService.getPublishedDocsCreator('invalid_id');
    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });
});

describe('getPublishedDocsCollection', () => {
  test('should return user collection for user workspace published document', async () => {
    const userCollection = {
      id: 'collection_1',
      userUid: user.uid,
      title: 'My Collection',
    };

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce(
      userCollection as any,
    );

    const result = await publishedDocsService.getPublishedDocsCollection(
      userPublishedDoc.id,
    );
    expect(result).toEqualRight(userCollection);
  });

  test('should throw PUBLISHED_DOCS_NOT_FOUND when document ID is invalid', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    const result =
      await publishedDocsService.getPublishedDocsCollection('invalid_id');
    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

  test('删除源目录后仍可查询发布列表，关联返回空值', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce(null);
    const result = await publishedDocsService.getPublishedDocsCollection(userPublishedDoc.id);
    expect(result).toEqualRight(null);
    expect(mockPrisma.publishedDocs.delete).not.toHaveBeenCalled();
  });
});

describe('checkPublishedDocsAccess', () => {
  test('should return true for user workspace when user is the creator', async () => {
    const result = await publishedDocsService.checkPublishedDocsAccess(
      userPublishedDoc,
      user.uid,
    );
    expect(result).toBe(true);
  });

  test('should return false for user workspace when user is not the creator', async () => {
    const result = await publishedDocsService.checkPublishedDocsAccess(
      userPublishedDoc,
      'different_user',
    );
    expect(result).toBe(false);
  });

});

describe('scoped documentation publication', () => {
  const source = {
    id: userPublishedDoc.collectionID,
    name: 'API',
    requests: [],
    folders: [
      {
        id: 'middle', name: 'Middle', requests: [], folders: [{
          id: 'nested', name: 'Nested', folders: [], requests: [
            { id: 'included', name: 'Public' },
            { id: 'excluded', name: 'Private' },
          ],
        }],
      },
      { id: 'unused', name: 'Unused', requests: [{ id: 'hidden', name: 'Hidden' }], folders: [] },
    ],
  };
  const other = { id: 'collection_2', name: 'Other API', folders: [], requests: [{ id: 'single', name: 'Standalone' }] };
  const unused = { id: 'collection_3', name: 'Unselected API', folders: [], requests: [{ id: 'hidden-root', name: 'Hidden root request' }] };
  const selection = { title: 'Public API', requestIDs: ['included', 'single'] };
  const environment = {
    id: 'env-1', name: 'Staging', userUid: user.uid, isGlobal: false,
    variables: [
      { key: 'BASE_URL', initialValue: 'https://default.example.test', currentValue: 'https://staging.example.test', secret: false },
      { key: 'API_KEY', initialValue: 'private default', currentValue: 'private override', secret: true },
    ],
  };
  const publishedEnvironment = {
    environmentID: environment.id,
    environmentName: environment.name,
    environmentVariables: [
      environment.variables[0],
      { key: 'API_KEY', initialValue: '', currentValue: '', secret: true },
    ],
  };
  const existingSnapshot = {
    ...userPublishedDoc,
    metadata: { scopedRequestCount: 1 },
    documentTree: {
      name: selection.title,
      requests: [],
      folders: [other],
    },
  };

  beforeEach(() => {
    mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma));
    mockPrisma.userCollection.findMany.mockResolvedValue([]);
    mockPrisma.userRequestSummary.findMany.mockResolvedValue([]);
    mockPrisma.publicationRevision.findFirst.mockResolvedValue(null);
    mockConfigService.get.mockReturnValue('https://api.example.test');
  });

  test('按保存时的选区跟随新增子目录，仅在更新快照后发布', async () => {
    const metadata = { ...existingSnapshot.metadata, followFolderIDs: [other.id] };
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({ ...existingSnapshot, metadata });
    mockPrisma.userCollection.findMany.mockResolvedValue([
      { id: other.id, title: other.name }, { id: 'child', parentID: other.id, title: 'Child' },
      { id: 'private', title: 'Private' },
    ]);
    mockPrisma.userRequestSummary.findMany.mockResolvedValue([
      { id: 'single', collectionID: other.id, title: 'Standalone' },
      { id: 'new', collectionID: 'child', title: 'New' },
      { id: 'hidden', collectionID: 'private', title: 'Hidden' },
    ]);
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValueOnce([{
      ...other, folders: [{id: 'child', name: 'Child', folders: [], requests: [{ id: 'new', name: 'New' }]}],
    }]);
    mockPrisma.publishedDocs.updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, existingSnapshot.id))
      .resolves.toMatchObject({ changed: true, requestCount: 2 });
    expect(mockUserCollectionService.exportSelectedUserCollections).toHaveBeenCalledWith(user.uid, ['single', 'new']);
    expect(mockPrisma.publishedDocs.updateMany.mock.calls[0][0].data.metadata)
      .toMatchObject({ scopedRequestCount: 2, followFolderIDs: [other.id] });
  });

  test('单独发布子目录时保留目录关联', async () => {
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([source]);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({
      ...userPublishedDoc, ...data,
    }));
    await publishedDocsService.savePublication(user.uid, {
      title: 'Nested', collectionID: 'nested', requestIDs: ['included'],
    });
    expect(mockPrisma.publishedDocs.create.mock.calls[0][0].data.collectionID).toBe('nested');
  });

  test('新发布使用自定义地址且保留选区版本键', async () => {
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([source, other]);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({
      ...userPublishedDoc, ...data,
    }) as DBPublishedDocs);
    const created = await publishedDocsService.savePublication(user.uid, { ...selection, slug: 'a' });
    expect(created.url).toMatch(/\/view\/a$/);
    expect(mockPrisma.publishedDocs.create.mock.calls[0][0].data).toMatchObject({ slug: 'a' });
    const revision = mockPrisma.publicationRevision.create.mock.calls[0][0].data;
    mockPrisma.publishedDocs.findFirst.mockClear();
    const controller = new PublishedDocsController(publishedDocsService);
    for (let i = 0; i < 2; i++) {
      const tree = JSON.parse(await controller.exportJSON('a', 'latest'));
      expect(tree.name).toBe(revision.publicSnapshot.name);
      expect(tree.folders.map(f => f.id)).toEqual(revision.publicSnapshot.folders.map(f => f.id));
      expect(tree).not.toHaveProperty('requests');
      expect(tree).not.toHaveProperty('environmentVariables');
    }
    expect(mockPrisma.publishedDocs.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.publishedDocs.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.publicationRevision.findFirst).not.toHaveBeenCalled();
  });

  test('刷新提交后替换缓存，失败保留原文，改名和撤销立即收回旧地址', async () => {
    const row = { ...existingSnapshot, slug: 'cached' };
    const service = publishedDocsService;
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(row);
    mockPrisma.publishedDocs.updateMany.mockResolvedValue({ count: 1 });
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([other]);
    await service.refreshPublicationSnapshot(user.uid, row.id);
    const first = await service.publicJSONText(row.slug, 'latest');
    expect(first).toContain('Standalone');
    expect(JSON.parse(first).documents[0]).toMatchObject({ id: 'single', name: 'Standalone' });
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([
      { ...other, requests: [{ id: 'single', name: '刷新后的接口' }] },
    ]);
    mockPrisma.$transaction.mockImplementationOnce(async callback => {
      await callback(mockPrisma);
      throw new Error('rollback');
    });
    await expect(service.refreshPublicationSnapshot(user.uid, row.id)).rejects.toThrow('rollback');
    expect(await service.publicJSONText(row.slug, 'latest')).toEqual(first);
    await service.refreshPublicationSnapshot(user.uid, row.id);
    const next = await service.publicJSONText(row.slug, 'latest');
    expect(next).toContain('刷新后的接口');
    expect(mockPrisma.publishedDocs.findFirst).not.toHaveBeenCalled();
    await service.updateOptions(user.uid, row.id, { slug: 'moved', channelIDs: [], shareHistory: false });
    mockPrisma.publishedDocs.findFirst.mockClear();
    expect(await service.publicJSONText('moved', 'latest')).toEqual(next);
    expect(mockPrisma.publishedDocs.findFirst).not.toHaveBeenCalled();
    await expect(service.publicJSONText(row.slug, 'latest')).rejects.toThrow('Not Found');
    mockPrisma.publishedDocs.delete.mockResolvedValue({ slug: 'moved' });
    expect(await service.deletePublishedDoc(row.id, user)).toEqualRight(true);
    await expect(service.publicJSONText('moved', 'latest')).rejects.toThrow('Not Found');
  });

  test('stores only selected requests across collections and preserves the link when updated', async () => {
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([source, other, unused]);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({
      ...userPublishedDoc, ...data,
    }) as DBPublishedDocs);
    const created = await publishedDocsService.savePublication(user.uid, selection);
    const expected = {
      ...source,
      folders: [{ ...source.folders[0], folders: [{
        ...source.folders[0].folders[0], requests: [{ id: 'included', name: 'Public' }],
      }] }],
    };
    const stored = mockPrisma.publishedDocs.create.mock.calls[0][0].data;
    expect(stored.documentTree).toMatchObject({ name: selection.title, requests: [], folders: [expected, other] });
    expect(created.requests).toMatchObject([
      { id: 'included', path: ['API', 'Middle', 'Nested'] },
      { id: 'single', path: ['Other API'] },
    ]);
    expect(created.url).toContain('/view/publication-');

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.publishedDocs.update.mockResolvedValueOnce({ ...userPublishedDoc, ...stored } as DBPublishedDocs);
    const updated = await publishedDocsService.savePublication(user.uid, { ...selection, requestIDs: ['single'] }, created.id);
    expect(mockPrisma.publishedDocs.update.mock.calls[0][0]).toMatchObject({
      where: { id: created.id, creatorUid: user.uid },
      data: { collectionID: other.id, documentTree: { name: selection.title, folders: [other] } },
    });
    expect(updated.url).toBe(created.url);
  });

  test('saves sharing and notification changes together with the new scope', async () => {
    const options = { shareHistory: true, channelIDs: ['channel'] };
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValueOnce([source, other]);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(existingSnapshot);
    mockPrisma.publishedDocs.update.mockImplementationOnce(async ({ data }) => ({
      ...existingSnapshot, ...data,
    }) as DBPublishedDocs);
    const saved = await publishedDocsService.savePublication(user.uid, { ...selection, options }, existingSnapshot.id);
    expect(saved.options).toEqual(options);
    expect(mockPrisma.publicationRevision.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deliveries: [expect.objectContaining({ channelID: 'channel' })] }),
    }));
  });

  test('预览、公开 JSON 和版本详情只发布接口定义和响应字段', async () => {
    const { getDefaultRESTRequest, LATEST_RESPONSE_NAME } = await import('@apirequest/data');
    const definition = {
      ...getDefaultRESTRequest(), id: 'single', name: '订单', method: 'POST',
      endpoint: 'https://api.test/orders?key=example#anchor',
      preRequestScript: 'private-before', testScript: 'private-after',
      requestVariables: [{ key: 'debug', value: 'private-debug', active: true }],
      headers: [{ key: 'Authorization', value: 'Bearer example-token-123456', active: true, description: '' }],
    };
    const sample = (name: string, position: number) => ({
      name, position, status: 'OK', code: 200, description: name + ' 说明',
      originalRequest: {
        ...definition, endpoint: 'https://api.test/<<sampleID>>/' + name,
        params: [{ key: 'signature', value: name, active: true, description: '' }],
        body: { contentType: 'application/json', body: JSON.stringify({ name }) },
      },
      headers: [{ key: 'Set-Cookie', value: 'fixture=yes' }],
      body: JSON.stringify({ password: name, id: '<<sampleID>>' }),
    });
    const request = { ...definition, responses: {
      first: { ...sample('一', 1), isDefault: true }, second: sample('二', 0),
      hidden: { ...sample('三', 2), published: false },
      [LATEST_RESPONSE_NAME]: sample('private-run', 3),
    } };
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([{ ...other, requests: [request] }]);
    const input = { title: '订单', requestIDs: ['single'], variableSettings: [{ key: 'sampleID', value: '42' }] };
    const preview = await publishedDocsService.previewPublication(user.uid, input);
    expect(mockPrisma.publishedDocs.create).not.toHaveBeenCalled();
    expect(mockPrisma.publicationRevision.create).not.toHaveBeenCalled();
    const example = preview.tree.requests[0];
    expect(Object.keys(example.responses)).toEqual(['second', 'first', 'hidden']);
    expect(example.endpoint).toBe(definition.endpoint);
    expect(example.headers[0].value).toBe(definition.headers[0].value);
    expect(example.responses.second).toMatchObject({
      position: 0, description: '二 说明',
      headers: [{ key: 'Set-Cookie', value: 'fixture=yes' }], body: request.responses.second.body,
    });
    expect(example.responses.hidden.body).toBe(request.responses.hidden.body);
    expect(example.responses.first).not.toHaveProperty('originalRequest');
    expect(await publishedDocsService.publicationVariableCatalog(user.uid, ['single'])).toEqual([]);
    expect(JSON.stringify(preview)).not.toMatch(/private-|__workbench_latest|originalRequest|signature/);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({ ...existingSnapshot, ...data }) as DBPublishedDocs);
    await publishedDocsService.savePublication(user.uid, input);
    const last = mockPrisma.publicationRevision.create.mock.calls.at(-1)![0].data;
    mockPrisma.publishedDocs.findUnique.mockResolvedValue({ ...existingSnapshot, ...mockPrisma.publishedDocs.create.mock.calls[0][0].data } as DBPublishedDocs);
    mockPrisma.publicationRevision.findFirst.mockResolvedValue({ ...JSON.parse(JSON.stringify(last)), createdOn: new Date() });
    const published = await publishedDocsService.publicJSONText(existingSnapshot.slug, 'latest');
    expect(JSON.stringify([published, last.content])).not.toMatch(/private-|__workbench_latest|originalRequest|signature/);
    const section = await publishedDocsService.publishedSection(existingSnapshot.slug, 'latest', 'single');
    if (E.isLeft(section) || section.right.type !== 'request') throw new Error('缺少详情');
    expect(section.right.request).toEqual(
      expect.objectContaining({ endpoint: example.endpoint, body: example.body, headers: example.headers, responses: example.responses }),
    );
  });

  test('rejects missing or out-of-scope requests before writing a public snapshot', async () => {
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValueOnce([source, other]);
    await expect(publishedDocsService.savePublication(user.uid, {
      ...selection, requestIDs: ['outside'],
    })).rejects.toThrow('no longer available');
    expect(mockPrisma.publishedDocs.create).not.toHaveBeenCalled();
    expect(mockPrisma.publishedDocs.update).not.toHaveBeenCalled();
  });

  test('refreshes content for the saved request IDs while preserving publication settings', async () => {
    const current = {
      ...other,
      requests: [
        { id: 'single', name: 'New title', description: 'Updated documentation' },
        { id: 'new', name: 'Newly added request' },
      ],
    };
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(existingSnapshot);
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValueOnce([source, current]);
    mockPrisma.publishedDocs.updateMany.mockResolvedValueOnce({ count: 1 });

    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, existingSnapshot.id)).resolves.toMatchObject({ changed: true });
    expect(mockUserCollectionService.exportSelectedUserCollections).toHaveBeenCalledWith(user.uid, ['single']);
    expect(mockPrisma.publishedDocs.updateMany).toHaveBeenCalledWith({
      where: { id: existingSnapshot.id, creatorUid: user.uid, workspaceType: WorkspaceType.USER, updatedOn: existingSnapshot.updatedOn },
      data: {
        collectionID: current.id,
        environmentID: null,
        environmentName: null,
        environmentVariables: Prisma.DbNull,
        documentTree: {
          id: 'publication-root', name: existingSnapshot.title, requests: [],
          folders: [{ ...current, requests: [current.requests[0]] }],
        },
      },
    });
  });

  test('keeps the last snapshot if a selected request is gone', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(existingSnapshot);
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValueOnce([source]);

    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, existingSnapshot.id)).rejects.toThrow('no longer available');
    expect(mockPrisma.publishedDocs.updateMany).not.toHaveBeenCalled();
  });

  test('rejects a refresh when the publication changed during export', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(existingSnapshot);
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValueOnce([other]);
    mockPrisma.publishedDocs.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, existingSnapshot.id)).rejects.toThrow('changed while refreshing');
  });

  test('keeps a scoped snapshot when its original collection is gone', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([{
      ...userPublishedDoc, metadata: { scopedRequestCount: 2 },
    }]);
    const docs = await publishedDocsService.getAllUserPublishedDocs(user.uid, { skip: 0, take: 10 });
    expect(docs.map(({ id }) => id)).toEqual([userPublishedDoc.id]);
    expect(mockPrisma.publishedDocs.deleteMany).not.toHaveBeenCalled();
  });

  test('集合发布只选择对应目录的请求并走统一快照流程', async () => {
    const scope = jest.spyOn(publishedDocsService, 'publicationScope').mockResolvedValue(other);
    const save = jest.spyOn(publishedDocsService, 'savePublication').mockResolvedValue(existingSnapshot as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(existingSnapshot);
    const args = {
      workspaceType: WorkspaceType.USER, workspaceID: user.uid, collectionID: other.id,
      title: 'Public', environmentID: environment.id,
    };
    try {
      const denied = await publishedDocsService.createPublishedDoc({ ...args, workspaceID: 'another' }, user);
      expect(denied).toEqualLeft(PUBLISHED_DOCS_INVALID_COLLECTION);
      expect(scope).not.toHaveBeenCalled();
      const result = await publishedDocsService.createPublishedDoc(args, user);
      expect(E.isRight(result)).toBe(true);
      expect(scope).toHaveBeenCalledWith(user.uid, other.id);
      expect(save).toHaveBeenCalledWith(user.uid, {
        title: 'Public', requestIDs: ['single'], collectionID: other.id, environmentID: environment.id,
      });
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      scope.mockRestore();
      save.mockRestore();
    }
  });

  test('改名保留原有选区、环境和覆盖值，不能自动加入新接口', async () => {
    const variableSettings = [{ key: 'HOST', value: 'example.test' }];
    const row = {
      ...existingSnapshot, environmentID: environment.id,
      metadata: { scopedRequestCount: 1, variableSettings },
    };
    const save = jest.spyOn(publishedDocsService, 'savePublication').mockResolvedValue(row as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(row);
    try {
      const result = await publishedDocsService.updatePublishedDoc(row.id, { title: 'New' }, user);
      expect(E.isRight(result)).toBe(true);
      expect(save).toHaveBeenCalledWith(user.uid, {
        title: 'New', requestIDs: ['single'], environmentID: environment.id, variableSettings,
      }, row.id, true);
      expect(mockPrisma.userCollection.findMany).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
  });

  test('未保存快照的发布不能在公开读取时自动导出工作区', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    await expect(publishedDocsService.publicJSONText(userPublishedDoc.slug, 'latest')).rejects.toThrow();
    expect(mockUserCollectionService.exportUserCollectionToJSONObject).not.toHaveBeenCalled();
  });

  test('整份文档使用同一环境，更新时重新检查环境归属', async () => {
    const { getDefaultRESTRequest } = await import('@apirequest/data');
    const requests = selection.requestIDs.map((id, index) => ({
      ...getDefaultRESTRequest(), id, name: id, endpoint: '<<BASE_URL>>/requests',
      designEnvironmentID: index ? 'env-2' : environment.id,
      testScript: 'internal-test',
    }));
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([{ ...other, requests }]);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(environment as any);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({
      ...existingSnapshot, ...data,
    }) as DBPublishedDocs);
    await publishedDocsService.savePublication(user.uid, { ...selection, environmentID: environment.id });
    const data = mockPrisma.publishedDocs.create.mock.calls[0][0].data;
    const fields = JSON.stringify(data.documentTree);
    expect(fields.match(/https:\/\/default\.example\.test\/requests/g)).toHaveLength(2);
    expect(mockPrisma.userEnvironment.findUnique).toHaveBeenCalledTimes(1);
    expect(fields).not.toMatch(/designEnvironmentID|staging|internal-test|private/);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({ ...existingSnapshot, ...data } as DBPublishedDocs);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce({ ...environment, userUid: 'someone-else' } as any);
    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, existingSnapshot.id))
      .rejects.toThrow('not available');
    expect(mockPrisma.publishedDocs.updateMany).not.toHaveBeenCalled();
  });

  test('saves the environment, returns its binding, and can remove it', async () => {
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(environment as any);
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([source, other]);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({
      ...existingSnapshot, ...data,
    }) as DBPublishedDocs);
    const saved = await publishedDocsService.savePublication(user.uid, { ...selection, environmentID: environment.id });
    expect(mockPrisma.publishedDocs.create.mock.calls[0][0].data).toMatchObject({
      environmentID: environment.id, environmentName: environment.name, environmentVariables: Prisma.DbNull,
    });
    expect(saved).toMatchObject({ environmentID: environment.id, environmentName: environment.name });

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...existingSnapshot,
      ...publishedEnvironment,
    });
    const details = await publishedDocsService.publicationDetails(user.uid, existingSnapshot.id);
    expect(details).toMatchObject({ environmentID: environment.id, environmentName: environment.name });
    expect(details).not.toHaveProperty('environmentVariables');

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(existingSnapshot);
    mockPrisma.publishedDocs.update.mockResolvedValueOnce(existingSnapshot);
    await publishedDocsService.savePublication(user.uid, { ...selection, environmentID: null }, saved.id);
    expect(mockPrisma.publishedDocs.update.mock.calls[0][0].data).toMatchObject({
      environmentID: null, environmentName: null, environmentVariables: Prisma.DbNull,
    });
  });

  test('rejects an environment outside the workspace before writing the snapshot', async () => {
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce({ ...environment, userUid: 'another-user' } as any);
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValueOnce([source, other]);
    await expect(publishedDocsService.savePublication(user.uid, { ...selection, environmentID: environment.id }))
      .rejects.toThrow('Selected environment is not available');
    expect(mockPrisma.publishedDocs.create).not.toHaveBeenCalled();
  });

  test('inherits referenced global defaults below environment values and stores them in the snapshot', async () => {
    const globalValue = (key: string, initialValue: string, secret = false) => ({
      key, currentValue: '', initialValue, secret,
    });
    mockPrisma.userEnvironment.findFirst.mockResolvedValue({
      variables: { variables: [
        globalValue('BASE_URL', 'https://global-base.example.test'),
        globalValue('TS_BASE', 'https://<<PUBLIC_HOST>>'),
        globalValue('PUBLIC_HOST', 'global.example.test'),
        globalValue('GLOBAL_SECRET', 'hidden-global-secret', true),
        globalValue('UNUSED', 'hidden-unused-value'),
      ] },
    } as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({ ...existingSnapshot, environmentID: environment.id });
    mockPrisma.userEnvironment.findUnique.mockResolvedValue(environment as any);
    const request = { ...other.requests[0], endpoint: '<<TS_BASE>>/<<BASE_URL>>', headers: [{ key: 'Authorization', value: '<<GLOBAL_SECRET>>' }] };
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([{ ...other, requests: [request] }]);
    mockPrisma.publishedDocs.updateMany.mockResolvedValueOnce({ count: 1 });
    const catalog = await publishedDocsService.publicationVariableCatalog(user.uid, [request.id], environment.id);
    expect(catalog).toEqual(expect.arrayContaining([
      { key: 'TS_BASE', secret: false, uses: [{ id: request.id, value: 'https://global.example.test' }] },
      { key: 'BASE_URL', secret: false, uses: [{ id: request.id, value: 'https://default.example.test' }] },
      { key: 'GLOBAL_SECRET', secret: false, uses: [{ id: request.id, value: '<<GLOBAL_SECRET>>' }] },
    ]));
    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, existingSnapshot.id)).resolves.toMatchObject({ changed: true });
    const refreshed = mockPrisma.publishedDocs.updateMany.mock.calls[0][0].data;
    expect(refreshed).toMatchObject({
      environmentID: environment.id, environmentName: environment.name,
      environmentVariables: expect.arrayContaining([
        globalValue('BASE_URL', 'https://default.example.test'),
        globalValue('TS_BASE', 'https://global.example.test'),
        globalValue('GLOBAL_SECRET', '<<GLOBAL_SECRET>>'),
      ]),
    });
    const row = { ...existingSnapshot, ...refreshed } as DBPublishedDocs;
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(row);
    mockPrisma.publicationRevision.findFirst.mockResolvedValue({
      ...mockPrisma.publicationRevision.create.mock.calls.at(-1)![0].data, createdOn: currentTime,
    });
    mockPrisma.userEnvironment.findFirst.mockClear();
    const section = await publishedDocsService.publishedSection(row.slug, 'latest', request.id);
    expect(section).toMatchObject({ right: { environmentVariables: refreshed.environmentVariables } });
    expect(JSON.stringify(section)).not.toMatch(/hidden-global-secret|hidden-unused-value|global-base\.example\.test/);
    expect(mockPrisma.userEnvironment.findFirst).not.toHaveBeenCalled();

    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({ ...existingSnapshot, ...data }) as DBPublishedDocs);
    await publishedDocsService.savePublication(user.uid, {
      title: 'No environment', requestIDs: [request.id], environmentID: null,
    });
    expect(mockPrisma.publishedDocs.create.mock.calls[0][0].data).toMatchObject({
      environmentID: null,
      environmentVariables: expect.arrayContaining([globalValue('BASE_URL', '<<BASE_URL>>')]),
    });
  });

  test('发布覆盖仅按变量名生效，忽略原有单接口值和调试值', async () => {
    const requests = ['single', 'sibling'].map((id) => ({
      id, name: id, method: 'GET', endpoint: '<<BASE_URL>>/<<INTERNAL>>',
      requestVariables: [{ key: 'INTERNAL', value: 'private-request-value', active: true }],
      headers: [{ key: 'Authorization', value: '<<API_KEY>>' }],
    }));
    const folder = { ...other, requests, data: JSON.stringify({
      variables: [{ key: 'INTERNAL', initialValue: '', currentValue: 'private-folder-value', secret: false }],
    }) };
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([folder]);
    mockPrisma.userEnvironment.findUnique.mockResolvedValue(environment as any);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({ ...existingSnapshot, ...data }) as DBPublishedDocs);
    const input = {
      title: 'Examples', requestIDs: requests.map(({ id }) => id), environmentID: environment.id,
      variableSettings: [
        { key: 'BASE_URL', value: 'https://public.example.test' },
        { key: 'INTERNAL', value: '<<INTERNAL>>' },
        { key: 'API_KEY', value: 'explicit-public-example' },
      ],
    };
    const catalog = await publishedDocsService.publicationVariableCatalog(user.uid, input.requestIDs, input.environmentID);
    expect(catalog).toEqual(expect.arrayContaining([
      { key: 'API_KEY', secret: false, uses: requests.map(({ id }) => ({ id, value: '<<API_KEY>>' })) },
      { key: 'BASE_URL', secret: false, uses: requests.map(({ id }) => ({ id, value: 'https://default.example.test' })) },
    ]));
    const saved = await publishedDocsService.savePublication(user.uid, input);
    expect(saved.variableSettings?.map(({ key }) => key)).toEqual(['BASE_URL', 'INTERNAL', 'API_KEY']);
    const row = { ...existingSnapshot, ...mockPrisma.publishedDocs.create.mock.calls[0][0].data } as DBPublishedDocs;
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(row);
    mockPrisma.publicationRevision.findFirst.mockResolvedValue({
      ...mockPrisma.publicationRevision.create.mock.calls.at(-1)![0].data, createdOn: currentTime,
    });
    mockPrisma.publishedDocs.findMany.mockResolvedValue([row]);
    mockPrisma.userEnvironment.findUnique.mockClear();
    const opened = await publishedDocsService.publicationDetails(user.uid, row.id);
    expect(opened.variableSettings).toEqual(saved.variableSettings);
    expect(opened.variableSettings).toEqual([
      { key: 'BASE_URL', value: 'https://public.example.test' },
      { key: 'INTERNAL', value: '<<INTERNAL>>' },
      { key: 'API_KEY', value: 'explicit-public-example' },
    ]);
    expect(mockPrisma.userEnvironment.findUnique).not.toHaveBeenCalled();
    const first = await publishedDocsService.publishedSection(row.slug, 'latest', 'single');
    const second = await publishedDocsService.publishedSection(row.slug, 'latest', 'sibling');
    for (const section of [first, second]) {
      expect(section).toMatchObject({ right: {
        request: { endpoint: 'https://public.example.test/<<INTERNAL>>', headers: [{ key: 'Authorization', value: 'explicit-public-example' }] },
      } });
    }
    const full = await publishedDocsService.publicJSONText(row.slug, 'latest');
    const outline = await publishedDocsService.publishedOutline(row.slug, 'latest');
    const output = JSON.stringify([first, second, full, outline]);
    for (const hidden of ['private-request-value', 'private-folder-value', 'unused-draft-value', 'private default', 'private override', 'https://staging.example.test'])
      expect(output).not.toContain(hidden);
    mockPrisma.publishedDocs.updateMany.mockResolvedValueOnce({ count: 1 });
    // 模拟数据库回读上次发布的完整版本，确保无变化的刷新不会重复生成历史。
    const last = mockPrisma.publicationRevision.create.mock.calls.at(-1)![0].data;
    mockPrisma.publicationRevision.findFirst.mockResolvedValueOnce({ ...last, createdOn: currentTime });
    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, row.id)).resolves.toMatchObject({ changed: false });
    expect(mockPrisma.publishedDocs.updateMany.mock.calls[0][0].data).toMatchObject({
      metadata: { variableSettings: saved.variableSettings },
    });
  });

  test('returns an outline with request summaries and hides a sole outer collection', async () => {
    const documentTree = {
      id: 'publication-root', name: 'Public API', requests: [], folders: [{
        ...other,
        requests: [{ id: 'single', name: 'Standalone', method: 'POST', body: { important: 'full body' } }],
      }],
    };
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(existingSnapshot);
    const publication = projectSnapshot(documentTree.name, documentTree, null, [], []);
    mockPrisma.publicationRevision.findFirst.mockResolvedValue({
      publicSnapshot: publication.snapshot, publicHash: publication.hash, createdOn: currentTime,
    });
    const result = await publishedDocsService.publishedOutline(existingSnapshot.slug, 'latest');
    expect(result).toMatchObject({ _tag: 'Right', right: {
      overview: { id: other.id, name: 'Public API' },
      directory: { id: other.id, requests: [{ id: 'single', name: 'Standalone', method: 'POST' }] },
    } });
    expect(JSON.stringify(result)).not.toContain('full body');
    expect(mockPrisma.publishedDocs.findMany).not.toHaveBeenCalled();
  });

  test('最新和历史 JSON 保留子目录和继承请求头，Markdown 正文不含结构标记', async () => {
    const hash = '0123456789abcdef01234567';
    const snapshot = {
      id: 'publication-root', name: 'Public API', requests: [],
      folders: [{ ...source, description: 'Overview', headers: [{ key: 'X-Parent', value: '1' }] }],
      title: 'Public API', environmentName: 'Mock',
      environmentVariables: [{ key: 'BASE' }],
    };
    mockPrisma.publishedDocs.findUnique.mockResolvedValue({
      ...existingSnapshot,
      metadata: { scopedRequestCount: 2, publicationOptions: { shareHistory: true, channelIDs: [] } },
    });
    mockPrisma.publicationRevision.findFirst.mockResolvedValue({
      publicSnapshot: snapshot, publicHash: hash, createdOn: currentTime,
    });
    mockPrisma.publicationRevision.groupBy.mockResolvedValue([{ publicHash: hash }]);
    for (const version of ['latest', hash]) {
      const tree = JSON.parse(await publishedDocsService.publicJSONText('a', version));
      expect(tree).toMatchObject({ id: source.id, name: 'Public API', documents: [] });
      expect(tree.folders[0].folders[0].documents[0]).toEqual({
        id: 'included', name: 'Public', content: expect.stringContaining('X-Parent'),
      });
      expect(JSON.stringify(tree)).not.toMatch(/<!-- (document|folder):|environmentVariables/);
    }
    expect(snapshot.folders[0].name).toBe(source.name);
  });

  test('returns just the requested published section and its ancestor properties', async () => {
    const request = { id: 'public', name: 'Published request', method: 'GET', description: 'Public detail' };
    const folder = { ...other, data: '{"description":"Overview"}', requests: [request] };
    const documentTree = { id: 'publication-root', name: 'Public API', folders: [folder], requests: [] };
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(existingSnapshot);
    const publication = projectSnapshot(documentTree.name, documentTree, null, environment.variables, []);
    mockPrisma.publicationRevision.findFirst.mockResolvedValue({
      publicSnapshot: publication.snapshot, publicHash: publication.hash, createdOn: currentTime,
    });
    const result = await publishedDocsService.publishedSection(existingSnapshot.slug, 'latest', request.id);
    expect(result).toMatchObject({ _tag: 'Right', right: {
      type: 'request', request,
      ancestors: [{ id: folder.id, name: 'Public API', data: folder.data }],
      environmentVariables: publishedEnvironment.environmentVariables,
    } });
    expect(await publishedDocsService.publishedSection(existingSnapshot.slug, 'latest', 'private-request'))
      .toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
    expect(mockUserCollectionService.exportUserCollectionToJSONObject).not.toHaveBeenCalled();
  });
});

describe('cast - environment stringification', () => {
  test('should stringify environmentVariables in cast output', () => {
    const docWithEnv: DBPublishedDocs = {
      ...userPublishedDoc,
      environmentID: 'env_1',
      environmentName: 'Production',
      environmentVariables: [
        { key: 'BASE_URL', value: 'https://api.example.com' },
      ],
    };

    // Access private cast via getPublishedDocByID which calls cast internally
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(docWithEnv);

    return publishedDocsService
      .getPublishedDocByID(docWithEnv.id, user)
      .then((result) => {
        expect(E.isRight(result)).toBe(true);
        if (E.isRight(result)) {
          expect(result.right.environmentName).toBe('Production');
          expect(typeof result.right.environmentVariables).toBe('string');
          expect(result.right.environmentVariables).toBe(
            JSON.stringify([
              { key: 'BASE_URL', value: 'https://api.example.com' },
            ]),
          );
        }
      });
  });

  test('should return null environmentVariables when not set', () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);

    return publishedDocsService
      .getPublishedDocByID(userPublishedDoc.id, user)
      .then((result) => {
        expect(E.isRight(result)).toBe(true);
        if (E.isRight(result)) {
          expect(result.right.environmentName).toBeNull();
          expect(result.right.environmentVariables).toBeNull();
        }
      });
  });
});
