import { UserCollectionService } from 'src/user-collection/user-collection.service';
import { LocalWorkspaceService } from './local-workspace.service';
import * as E from 'fp-ts/Either';
import { mockDeep } from 'jest-mock-extended';
import { PrismaService } from 'src/prisma/prisma.service';

describe('本地工作区集合接入', () => {
  const prisma = mockDeep<PrismaService>();
  const collections = mockDeep<UserCollectionService>();
  const service = new LocalWorkspaceService(prisma, collections);
  beforeEach(() => {
    jest.clearAllMocks();
  });
  it('重复及并发接入同一引用的集合时只迁入一次', async () => {
    let saved = false;
    prisma.userCollection.findMany.mockImplementation(async () =>
      saved ? ([{ data: { _ref_id: 'local-reference' } }] as never) : [],
    );
    collections.importCollectionsFromJSON.mockImplementation(async () => {
      saved = true;
      return E.right({} as never);
    });
    collections.exportUserCollectionsToJSON.mockResolvedValue(
      E.right({ exportedCollection: '[]', collectionType: 'REST' } as never),
    );
    const payload = JSON.stringify([
      {
        name: '示例',
        folders: [],
        requests: [],
        data: { _ref_id: 'local-reference' },
      },
    ]);
    await Promise.all([
      service.adoptCollections(payload, 'REST'),
      service.adoptCollections(payload, 'REST'),
    ]);
    expect(collections.importCollectionsFromJSON).toHaveBeenCalledTimes(1);
  });
});
