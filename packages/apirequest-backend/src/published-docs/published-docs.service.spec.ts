import { Prisma, PublishedDocs as DBPublishedDocs } from 'src/generated/prisma/client';
import { mockDeep, mockReset } from 'jest-mock-extended';
import {
  PUBLISHED_DOCS_CREATION_FAILED,
  PUBLISHED_DOCS_DELETION_FAILED,
  PUBLISHED_DOCS_INVALID_COLLECTION,
  PUBLISHED_DOCS_NOT_FOUND,
  PUBLISHED_DOCS_UPDATE_FAILED,
  TEAM_ENVIRONMENT_NOT_FOUND,
  TEAM_INVALID_ID,
  USER_ENVIRONMENT_NOT_FOUND,
} from 'src/errors';
import * as E from 'fp-ts/Either';
import { PrismaService } from 'src/prisma/prisma.service';
import { User } from 'src/user/user.model';
import { WorkspaceType } from 'src/types/WorkspaceTypes';
import { PublishedDocsService } from './published-docs.service';
import { PublishedDocs } from './published-docs.model';
import { UserCollectionService } from 'src/user-collection/user-collection.service';
import {
  CreatePublishedDocsArgs,
  UpdatePublishedDocsArgs,
} from './input-type.args';
import { ConfigService } from '@nestjs/config';

const mockPrisma = mockDeep<PrismaService>();
const mockUserCollectionService = mockDeep<UserCollectionService>();
const mockConfigService = mockDeep<ConfigService>();

const publishedDocsService = new PublishedDocsService(
  mockPrisma,
  mockUserCollectionService,
  { url: (path: string) => `${mockConfigService.get("VITE_BASE_URL")}/${path}` } as any,
);

const currentTime = new Date();

const user: User = {
  uid: '123344',
  email: 'dwight@dundermifflin.com',
  displayName: 'Dwight Schrute',
  photoURL: 'https://en.wikipedia.org/wiki/Dwight_Schrute',
  isAdmin: false,
  lastLoggedOn: currentTime,
  lastActiveOn: currentTime,
  createdOn: currentTime,
  currentGQLSession: {} as any,
  currentRESTSession: {} as any,
};

const userPublishedDoc: DBPublishedDocs = {
  id: 'pub_doc_1',
  slug: 'slug-collection-1',
  title: 'User API Documentation',
  version: '1.0.0',
  autoSync: true,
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
  version: userPublishedDoc.version,
  autoSync: userPublishedDoc.autoSync,
  documentTree: JSON.stringify(userPublishedDoc.documentTree),
  workspaceType: userPublishedDoc.workspaceType,
  workspaceID: userPublishedDoc.workspaceID,
  metadata: JSON.stringify(userPublishedDoc.metadata),
  environmentName: null,
  environmentVariables: null,
  createdOn: userPublishedDoc.createdOn,
  updatedOn: userPublishedDoc.updatedOn,
  url: `${mockConfigService.get('VITE_BASE_URL')}/view/${userPublishedDoc.slug}/${userPublishedDoc.version}`,
};

const teamPublishedDoc: DBPublishedDocs = {
  id: 'pub_doc_2',
  slug: 'slug-team-collection-1',
  title: 'Team API Documentation',
  version: '1.0.0',
  autoSync: true,
  documentTree: {},
  workspaceType: WorkspaceType.TEAM,
  workspaceID: 'team_1',
  collectionID: 'team_collection_1',
  creatorUid: user.uid,
  metadata: {},
  environmentID: null,
  environmentName: null,
  environmentVariables: null,
  createdOn: currentTime,
  updatedOn: currentTime,
};

const teamPublishedDocCasted: PublishedDocs = {
  id: teamPublishedDoc.id,
  slug: teamPublishedDoc.slug,
  title: teamPublishedDoc.title,
  version: teamPublishedDoc.version,
  autoSync: teamPublishedDoc.autoSync,
  documentTree: JSON.stringify(teamPublishedDoc.documentTree),
  workspaceType: teamPublishedDoc.workspaceType,
  workspaceID: teamPublishedDoc.workspaceID,
  metadata: JSON.stringify(teamPublishedDoc.metadata),
  environmentName: null,
  environmentVariables: null,
  createdOn: teamPublishedDoc.createdOn,
  updatedOn: teamPublishedDoc.updatedOn,
  url: `${mockConfigService.get('VITE_BASE_URL')}/view/${teamPublishedDoc.slug}/${teamPublishedDoc.version}`,
};

beforeEach(() => {
  mockReset(mockPrisma);
  mockReset(mockUserCollectionService);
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

  void 0;

  void 0;
});

describe('getAllUserPublishedDocs', () => {
  test('should return a list of user published documents with pagination', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([userPublishedDoc]);
    mockPrisma.userCollection.findMany.mockResolvedValueOnce([
      { id: 'collection_1' },
    ] as any);

    const result = await publishedDocsService.getAllUserPublishedDocs(
      user.uid,
      { skip: 0, take: 10 },
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject(userPublishedDocCasted);
  });

  test('should return an empty array when no documents found', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([]);
    mockPrisma.userCollection.findMany.mockResolvedValueOnce([]);

    const result = await publishedDocsService.getAllUserPublishedDocs(
      user.uid,
      { skip: 0, take: 10 },
    );
    expect(result).toEqual([]);
  });

  test('should return paginated results correctly', async () => {
    const docs = [userPublishedDoc, { ...userPublishedDoc, id: 'pub_doc_3' }];
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([docs[0]]);
    mockPrisma.userCollection.findMany.mockResolvedValueOnce([
      { id: 'collection_1' },
    ] as any);

    const result = await publishedDocsService.getAllUserPublishedDocs(
      user.uid,
      { skip: 0, take: 1 },
    );
    expect(result).toHaveLength(1);
  });

  test('should filter out published docs with non-existent collections', async () => {
    const doc1 = {
      ...userPublishedDoc,
      id: 'pub_doc_1',
      collectionID: 'collection_1',
    };
    const doc2 = {
      ...userPublishedDoc,
      id: 'pub_doc_2',
      collectionID: 'collection_2',
    };
    const doc3 = {
      ...userPublishedDoc,
      id: 'pub_doc_3',
      collectionID: 'collection_3',
    };

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([doc1, doc2, doc3]);
    // Only collection_1 and collection_3 exist
    mockPrisma.userCollection.findMany.mockResolvedValueOnce([
      { id: 'collection_1' },
      { id: 'collection_3' },
    ] as any);

    const result = await publishedDocsService.getAllUserPublishedDocs(
      user.uid,
      { skip: 0, take: 10 },
    );

    // Should only return docs with existing collections
    expect(result).toHaveLength(2);
    expect(result.map((d) => d.id)).toEqual(['pub_doc_1', 'pub_doc_3']);
  });

  test('should delete published docs with non-existent collections', async () => {
    const doc1 = {
      ...userPublishedDoc,
      id: 'pub_doc_1',
      collectionID: 'collection_1',
    };
    const doc2 = {
      ...userPublishedDoc,
      id: 'pub_doc_2',
      collectionID: 'collection_deleted',
    };

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([doc1, doc2]);
    mockPrisma.userCollection.findMany.mockResolvedValueOnce([
      { id: 'collection_1' },
    ] as any);
    mockPrisma.publishedDocs.deleteMany.mockResolvedValueOnce({
      count: 1,
    } as any);

    await publishedDocsService.getAllUserPublishedDocs(user.uid, {
      skip: 0,
      take: 10,
    });

    expect(mockPrisma.publishedDocs.deleteMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['pub_doc_2'] },
      },
    });
  });

  test('should not call deleteMany when all collections exist', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([userPublishedDoc]);
    mockPrisma.userCollection.findMany.mockResolvedValueOnce([
      { id: 'collection_1' },
    ] as any);

    await publishedDocsService.getAllUserPublishedDocs(user.uid, {
      skip: 0,
      take: 10,
    });

    expect(mockPrisma.publishedDocs.deleteMany).not.toHaveBeenCalled();
  });
});

void 0;

describe('createPublishedDoc', () => {
  const createArgs: CreatePublishedDocsArgs = {
    title: 'New API Documentation',
    version: '1.0.0',
    autoSync: true,
    workspaceType: WorkspaceType.USER,
    workspaceID: user.uid,
    collectionID: 'collection_1',
    metadata: '{}',
  };

  void 0;

  test.each([{ matches: [] }, { matches: [{ id: 'one' }, { id: 'two' }] }])(
    'rejects local references without a unique match in the current workspace ($matches)',
    async ({ matches }) => {
      mockPrisma.userCollection.findUnique.mockResolvedValueOnce(null);
      mockPrisma.userCollection.findMany.mockResolvedValueOnce(matches as any);

      const result = await publishedDocsService.createPublishedDoc(
        { ...createArgs, collectionID: 'coll_local_reference' },
        user,
      );

      expect(result).toEqualLeft(PUBLISHED_DOCS_INVALID_COLLECTION);
      expect(mockPrisma.publishedDocs.create).not.toHaveBeenCalled();
    },
  );

  test('should successfully create a user published document with valid inputs', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.create.mockResolvedValueOnce(userPublishedDoc);

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );
    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right).toMatchObject(userPublishedDocCasted);
    }
  });

  void 0;

  void 0;

  void 0;

  test('should throw PUBLISHED_DOCS_INVALID_COLLECTION when user collection is invalid', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_INVALID_COLLECTION);
  });

  void 0;

  test('should throw PUBLISHED_DOCS_INVALID_COLLECTION when collection does not belong to user', async () => {
    // When Prisma queries with where: { id: 'collection_1', userUid: user.uid }
    // and the collection doesn't belong to the user, it returns null
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_INVALID_COLLECTION);
  });

  test('should throw error when metadata is invalid JSON', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);

    const result = await publishedDocsService.createPublishedDoc(
      { ...createArgs, metadata: '{invalid' },
      user,
    );
    expect(E.isLeft(result)).toBe(true);
  });

  test('should throw PUBLISHED_DOCS_CREATION_FAILED on database error', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.create.mockRejectedValueOnce(
      new Error('Database error'),
    );

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_CREATION_FAILED);
  });
});

describe('updatePublishedDoc', () => {
  const updateArgs: UpdatePublishedDocsArgs = {
    title: 'Updated API Documentation',
    version: '2.0.0',
    autoSync: false,
    metadata: '{"key": "value"}',
  };

  test('should successfully update a published document with valid inputs', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    // autoSync switching from true → false requires exporting collection snapshot
    mockUserCollectionService.exportUserCollectionToJSONObject.mockResolvedValueOnce(
      E.right({} as any),
    );
    mockPrisma.publishedDocs.update.mockResolvedValueOnce({
      ...userPublishedDoc,
      title: updateArgs.title,
      version: updateArgs.version,
      autoSync: updateArgs.autoSync,
    });

    const result = await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      updateArgs,
      user,
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.title).toBe(updateArgs.title);
      expect(result.right.version).toBe(updateArgs.version);
      expect(result.right.autoSync).toBe(updateArgs.autoSync);
    }
  });

  test('should throw PUBLISHED_DOCS_NOT_FOUND when document ID is invalid', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.updatePublishedDoc(
      'invalid_id',
      updateArgs,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

  test('should throw PUBLISHED_DOCS_UPDATE_FAILED when user does not have access', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      creatorUid: 'different_user',
    });

    const result = await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      updateArgs,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_UPDATE_FAILED);
  });

  void 0;

  void 0;

  void 0;

  test('should throw error when metadata is invalid JSON', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);

    const result = await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      { ...updateArgs, metadata: '{invalid' },
      user,
    );
    expect(E.isLeft(result)).toBe(true);
  });

  test('should update only provided fields', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.publishedDocs.update.mockResolvedValueOnce({
      ...userPublishedDoc,
      title: 'Only Title Updated',
    });

    const result = await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      { title: 'Only Title Updated' },
      user,
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.title).toBe('Only Title Updated');
    }
  });

  test('should throw PUBLISHED_DOCS_UPDATE_FAILED on database error', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.publishedDocs.update.mockRejectedValueOnce(
      new Error('Database error'),
    );

    const result = await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      updateArgs,
      user,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_UPDATE_FAILED);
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

  void 0;

  void 0;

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

  void 0;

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

  void 0;

  test('should throw PUBLISHED_DOCS_NOT_FOUND when document ID is invalid', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    const result =
      await publishedDocsService.getPublishedDocsCollection('invalid_id');
    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

  test('should throw PUBLISHED_DOCS_INVALID_COLLECTION when user collection is not found', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.getPublishedDocsCollection(
      userPublishedDoc.id,
    );
    expect(result).toEqualLeft(PUBLISHED_DOCS_INVALID_COLLECTION);
  });

  void 0;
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

  void 0;

  void 0;

  void 0;
});

describe('getPublishedDocsVersions', () => {
  test('should return all versions for a given slug ordered by autoSync and createdOn', async () => {
    const mockDbRecords = [
      {
        id: 'pub_doc_1',
        slug: 'slug-collection-1',
        version: '1.0.0',
        title: 'API Docs v1',
        autoSync: true,
        collectionID: 'coll_1',
        creatorUid: 'user_1',
        workspaceType: 'USER' as any,
        workspaceID: 'workspace_1',
        documentTree: { folders: [] },
        metadata: { description: 'v1' },
        environmentID: null,
        environmentName: null,
        environmentVariables: null,
        createdOn: new Date(),
        updatedOn: new Date(),
      },
      {
        id: 'pub_doc_2',
        slug: 'slug-collection-1',
        version: '2.0.0',
        title: 'API Docs v2',
        autoSync: true,
        collectionID: 'coll_1',
        creatorUid: 'user_1',
        workspaceType: 'USER' as any,
        workspaceID: 'workspace_1',
        documentTree: { folders: [] },
        metadata: { description: 'v2' },
        environmentID: null,
        environmentName: null,
        environmentVariables: null,
        createdOn: new Date(),
        updatedOn: new Date(),
      },
      {
        id: 'pub_doc_3',
        slug: 'slug-collection-1',
        version: '3.0.0',
        title: 'API Docs v3',
        autoSync: false,
        collectionID: 'coll_1',
        creatorUid: 'user_1',
        workspaceType: 'USER' as any,
        workspaceID: 'workspace_1',
        documentTree: { folders: [] },
        metadata: { description: 'v3' },
        environmentID: null,
        environmentName: null,
        environmentVariables: null,
        createdOn: new Date(),
        updatedOn: new Date(),
      },
    ];

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce(
      mockDbRecords as any,
    );

    const result =
      await publishedDocsService.getPublishedDocsVersions('slug-collection-1');

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      // cast() adds versions array, stringifies documentTree/metadata, and adds url
      expect(result.right).toHaveLength(3);
      expect(result.right[0]).toMatchObject({
        id: 'pub_doc_1',
        slug: 'slug-collection-1',
        version: '1.0.0',
        title: 'API Docs v1',
        autoSync: true,
      });
      expect(result.right[0].url).toContain('/view/slug-collection-1/1.0.0');
      expect(result.right[0].versions).toEqual([]);
    }
  });

  test('should return PUBLISHED_DOCS_NOT_FOUND when no versions found', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([]);

    const result =
      await publishedDocsService.getPublishedDocsVersions('non-existent-slug');

    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

  test('should query with correct orderBy clause for autoSync priority', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([]);

    await publishedDocsService.getPublishedDocsVersions('test-slug');

    expect(mockPrisma.publishedDocs.findMany).toHaveBeenCalledWith({
      where: { slug: 'test-slug' },
      orderBy: [{ autoSync: 'desc' }, { createdOn: 'desc' }],
    });
  });
});

describe('getPublishedDocBySlugPublic', () => {
  test('should return published document by slug and version with autoSync enabled', async () => {
    const collectionData = {
      id: 'collection_1',
      name: 'Test Collection',
      folders: [],
      requests: [],
    };

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      autoSync: true,
    });
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      {
        id: userPublishedDoc.id,
        slug: userPublishedDoc.slug,
        version: userPublishedDoc.version,
        title: userPublishedDoc.title,
        autoSync: userPublishedDoc.autoSync,
      },
    ] as any);
    mockUserCollectionService.exportUserCollectionToJSONObject.mockResolvedValueOnce(
      E.right(collectionData as any),
    );

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'slug-collection-1',
      '1.0.0',
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.slug).toBe('slug-collection-1');
      expect(result.right.version).toBe('1.0.0');
      expect(result.right.documentTree).toBe(JSON.stringify(collectionData));
    }
  });

  test('should return published document with stored documentTree when autoSync is false', async () => {
    const storedDocTree = { folders: [], requests: [] };

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      autoSync: false,
      documentTree: storedDocTree,
    });
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      {
        id: userPublishedDoc.id,
        slug: userPublishedDoc.slug,
        version: userPublishedDoc.version,
        title: userPublishedDoc.title,
        autoSync: false,
      },
    ] as any);

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'slug-collection-1',
      '1.0.0',
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.documentTree).toBe(JSON.stringify(storedDocTree));
    }
  });

  test('should throw PUBLISHED_DOCS_NOT_FOUND when slug and version combination not found', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([]);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'non-existent-slug',
      '1.0.0',
    );

    expect(result).toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
  });

  test('should use unique constraint slug_version for lookup', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      {
        id: 'v1',
        slug: 'test-slug',
        version: '2.0.0',
        title: 'V1',
        autoSync: true,
      },
    ] as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(null);

    await publishedDocsService.getPublishedDocBySlugPublic(
      'test-slug',
      '2.0.0',
    );

    expect(mockPrisma.publishedDocs.findUnique).toHaveBeenCalledWith({
      where: {
        slug_version: {
          slug: 'test-slug',
          version: '2.0.0',
        },
      },
    });
  });

  test('should fetch all versions for the slug', async () => {
    const allVersions = [
      {
        id: 'v1',
        slug: 'test-slug',
        version: '1.0.0',
        title: 'V1',
        autoSync: true,
      },
      {
        id: 'v2',
        slug: 'test-slug',
        version: '2.0.0',
        title: 'V2',
        autoSync: true,
      },
    ];

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      autoSync: false,
    });
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce(allVersions as any);

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'test-slug',
      '1.0.0',
    );

    expect(E.isRight(result)).toBe(true);
  });

  test('should use first version as default when no version specified and versions exist', async () => {
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      {
        id: 'v1',
        slug: 'test-slug',
        version: 'CURRENT',
        title: 'V1',
        autoSync: true,
      },
    ] as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      version: 'CURRENT',
      autoSync: false,
    });

    await publishedDocsService.getPublishedDocBySlugPublic('test-slug', null);

    expect(mockPrisma.publishedDocs.findUnique).toHaveBeenCalledWith({
      where: {
        slug_version: {
          slug: 'test-slug',
          version: 'CURRENT',
        },
      },
    });
  });
});

describe('createPublishedDoc - slug generation and race conditions', () => {
  const createArgs: CreatePublishedDocsArgs = {
    title: 'New API Documentation',
    version: '1.0.0',
    autoSync: true,
    workspaceType: WorkspaceType.USER,
    workspaceID: user.uid,
    collectionID: 'collection_1',
    metadata: '{}',
  };

  test('should generate new slug for first version of a collection', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    // No existing docs for this collection
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockPrisma.publishedDocs.create.mockResolvedValueOnce({
      ...userPublishedDoc,
      slug: expect.any(String),
    });

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );

    expect(E.isRight(result)).toBe(true);
    expect(mockPrisma.publishedDocs.findFirst).toHaveBeenCalledWith({
      where: {
        collectionID: 'collection_1',
        workspaceType: WorkspaceType.USER,
        workspaceID: user.uid,
        NOT: { slug: { startsWith: 'publication-' } },
      },
      orderBy: {
        createdOn: 'asc',
      },
    });
  });

  test('should reuse existing slug for subsequent versions of same collection', async () => {
    const existingSlug = 'existing-slug-abc';
    const existingDoc = {
      ...userPublishedDoc,
      slug: existingSlug,
      version: '1.0.0',
    };

    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(existingDoc);
    mockPrisma.publishedDocs.create.mockResolvedValueOnce({
      ...userPublishedDoc,
      slug: existingSlug,
      version: '2.0.0',
    });

    const result = await publishedDocsService.createPublishedDoc(
      { ...createArgs, version: '2.0.0' },
      user,
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.slug).toBe(existingSlug);
    }
  });

  test('should retry on race condition (P2002 error) up to 3 times', async () => {
    const uniqueConstraintError = {
      code: 'P2002',
      meta: { target: ['slug', 'version'] },
    };

    mockPrisma.userCollection.findUnique.mockResolvedValue({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValue(null);

    // First two attempts fail with P2002, third succeeds
    mockPrisma.publishedDocs.create
      .mockRejectedValueOnce(uniqueConstraintError)
      .mockRejectedValueOnce(uniqueConstraintError)
      .mockResolvedValueOnce(userPublishedDoc);

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );

    expect(E.isRight(result)).toBe(true);
    expect(mockPrisma.publishedDocs.create).toHaveBeenCalledTimes(3);
  });

  test('should fail after max retries (3 attempts)', async () => {
    const uniqueConstraintError = {
      code: 'P2002',
      meta: { target: ['slug', 'version'] },
    };

    mockPrisma.userCollection.findUnique.mockResolvedValue({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValue(null);

    // All attempts fail with P2002
    mockPrisma.publishedDocs.create.mockRejectedValue(uniqueConstraintError);

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );

    expect(result).toEqualLeft(PUBLISHED_DOCS_CREATION_FAILED);
    expect(mockPrisma.publishedDocs.create).toHaveBeenCalledTimes(3);
  });

  test('should not retry on non-P2002 errors', async () => {
    const otherError = new Error('Database connection failed');

    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockPrisma.publishedDocs.create.mockRejectedValueOnce(otherError);

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );

    expect(result).toEqualLeft(PUBLISHED_DOCS_CREATION_FAILED);
    expect(mockPrisma.publishedDocs.create).toHaveBeenCalledTimes(1);
  });

  test('should store null documentTree when autoSync is true', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockPrisma.publishedDocs.create.mockResolvedValueOnce(userPublishedDoc);

    await publishedDocsService.createPublishedDoc(
      { ...createArgs, autoSync: true },
      user,
    );

    expect(mockPrisma.publishedDocs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          documentTree: null,
        }),
      }),
    );
  });

  test('should fetch and store documentTree when autoSync is false', async () => {
    const collectionData = { folders: [], requests: [] };

    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockUserCollectionService.exportUserCollectionToJSONObject.mockResolvedValueOnce(
      E.right(collectionData as any),
    );
    mockPrisma.publishedDocs.create.mockResolvedValueOnce({
      ...userPublishedDoc,
      documentTree: collectionData,
    });

    await publishedDocsService.createPublishedDoc(
      { ...createArgs, autoSync: false },
      user,
    );

    expect(
      mockUserCollectionService.exportUserCollectionToJSONObject,
    ).toHaveBeenCalledWith(user.uid, 'collection_1');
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
    autoSync: false,
    metadata: { scopedRequestCount: 1 },
    documentTree: {
      name: selection.title,
      requests: [],
      folders: [other],
    },
  };

  beforeEach(() => {
    mockReset(mockPrisma);
    mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma));
    mockPrisma.publicationRevision.findFirst.mockResolvedValue(null);
    mockReset(mockUserCollectionService);
    mockConfigService.get.mockReturnValue('https://api.example.test');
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
    expect(stored.autoSync).toBe(false);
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
      ...userPublishedDoc, autoSync: false, metadata: { scopedRequestCount: 2 },
    }]);
    mockPrisma.userCollection.findMany.mockResolvedValueOnce([]);
    const docs = await publishedDocsService.getAllUserPublishedDocs(user.uid, { skip: 0, take: 10 });
    expect(docs.map(({ id }) => id)).toEqual([userPublishedDoc.id]);
    expect(mockPrisma.publishedDocs.deleteMany).not.toHaveBeenCalled();
  });

  test('serves the scoped snapshot and blocks legacy auto-sync from replacing it', async () => {
    const documentTree = { ...source, folders: [] };
    const row = { ...userPublishedDoc, metadata: { scopedRequestCount: 1 }, documentTree };
    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([row]);
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(row);
    const result = await publishedDocsService.getPublishedDocBySlugPublic(row.slug, row.version);
    expect(result).toMatchObject({ _tag: 'Right', right: { documentTree: JSON.stringify(documentTree) } });
    expect(mockUserCollectionService.exportUserCollectionToJSONObject).not.toHaveBeenCalled();
    expect(await publishedDocsService.updatePublishedDoc(row.id, { autoSync: true }, user))
      .toEqualLeft(PUBLISHED_DOCS_UPDATE_FAILED);
    expect(mockPrisma.publishedDocs.update).not.toHaveBeenCalled();
  });

  test('publishes the design of each request and validates ownership again on refresh', async () => {
    const { getDefaultRESTRequest } = await import('@apirequest/data');
    const requests = selection.requestIDs.map((id, index) => ({
      ...getDefaultRESTRequest(), id, name: id, endpoint: '<<BASE_URL>>/requests',
      designEnvironmentID: index ? 'env-2' : environment.id,
      testScript: 'internal-test',
    }));
    mockUserCollectionService.exportSelectedUserCollections.mockResolvedValue([{ ...other, requests }]);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(environment as any)
      .mockResolvedValueOnce({
        ...environment, id: 'env-2',
        variables: [{ ...environment.variables[0], initialValue: 'https://public.example.test' }],
      } as any);
    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({
      ...existingSnapshot, ...data,
    }) as DBPublishedDocs);
    await publishedDocsService.savePublication(user.uid, selection);
    const data = mockPrisma.publishedDocs.create.mock.calls[0][0].data;
    const fields = JSON.stringify(data.documentTree);
    expect(fields).toContain('https://default.example.test');
    expect(fields).toContain('https://public.example.test');
    expect(fields).not.toMatch(/designEnvironmentID|staging|internal-test|private/);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({ ...existingSnapshot, ...data } as DBPublishedDocs);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(environment as any)
      .mockResolvedValueOnce({ ...environment, userUid: 'someone-else' } as any);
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
    expect(mockPrisma.publishedDocs.create.mock.calls[0][0].data).toMatchObject(publishedEnvironment);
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
    const globalValue = (key: string, currentValue: string, secret = false) => ({
      key, currentValue, initialValue: '', secret,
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
      { key: 'BASE_URL', secret: false, uses: [{ id: request.id, value: 'https://staging.example.test' }] },
      { key: 'GLOBAL_SECRET', secret: true, uses: [{ id: request.id }] },
    ]));
    await expect(publishedDocsService.refreshPublicationSnapshot(user.uid, existingSnapshot.id)).resolves.toMatchObject({ changed: true });
    const refreshed = mockPrisma.publishedDocs.updateMany.mock.calls[0][0].data;
    expect(refreshed).toMatchObject({
      environmentID: environment.id, environmentName: environment.name,
      environmentVariables: expect.arrayContaining([
        publishedEnvironment.environmentVariables[0],
        globalValue('TS_BASE', 'https://<<PUBLIC_HOST>>'),
        globalValue('PUBLIC_HOST', 'global.example.test'),
        globalValue('GLOBAL_SECRET', '', true),
      ]),
    });
    const row = { ...existingSnapshot, ...refreshed } as DBPublishedDocs;
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(row);
    mockPrisma.userEnvironment.findFirst.mockClear();
    const section = await publishedDocsService.publishedSection(row.slug, row.version, request.id);
    expect(section).toMatchObject({ right: { environmentVariables: refreshed.environmentVariables } });
    expect(JSON.stringify(section)).not.toMatch(/hidden-global-secret|hidden-unused-value|global-base\.example\.test/);
    expect(mockPrisma.userEnvironment.findFirst).not.toHaveBeenCalled();

    mockPrisma.publishedDocs.create.mockImplementation(async ({ data }) => ({ ...existingSnapshot, ...data }) as DBPublishedDocs);
    await publishedDocsService.savePublication(user.uid, {
      title: 'No environment', requestIDs: [request.id], environmentID: null,
    });
    expect(mockPrisma.publishedDocs.create.mock.calls[0][0].data).toMatchObject({
      environmentID: null,
      environmentVariables: expect.arrayContaining([globalValue('BASE_URL', 'https://global-base.example.test')]),
    });
  });

  test('uses the published overrides per interface and removes discarded values from public reads', async () => {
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
        { key: 'BASE_URL', value: 'https://public.example.test', requests: [{ id: 'single', value: 'https://one.example.test' }, { id: 'unpublished', value: 'discard' }] },
        { key: 'INTERNAL', enabled: false, value: 'unused-draft-value' },
        { key: 'API_KEY', value: 'must-not-publish' },
      ],
    };
    const catalog = await publishedDocsService.publicationVariableCatalog(user.uid, input.requestIDs, input.environmentID);
    expect(catalog).toEqual(expect.arrayContaining([
      { key: 'API_KEY', secret: true, uses: requests.map(({ id }) => ({ id })) },
      { key: 'BASE_URL', secret: false, uses: requests.map(({ id }) => ({ id, value: 'https://staging.example.test' })) },
    ]));
    const saved = await publishedDocsService.savePublication(user.uid, input);
    expect(saved.variableSettings?.map(({ key }) => key)).toEqual(['BASE_URL', 'INTERNAL']);
    const row = { ...existingSnapshot, ...mockPrisma.publishedDocs.create.mock.calls[0][0].data } as DBPublishedDocs;
    mockPrisma.publishedDocs.findUnique.mockResolvedValue(row);
    mockPrisma.publishedDocs.findMany.mockResolvedValue([row]);
    mockPrisma.userEnvironment.findUnique.mockClear();
    const opened = await publishedDocsService.publicationDetails(user.uid, row.id);
    expect(opened.variableSettings).toEqual(saved.variableSettings);
    expect(opened.variables).toEqual(expect.arrayContaining([
      { key: 'API_KEY', secret: true, uses: requests.map(({ id }) => ({ id })) },
      { key: 'BASE_URL', secret: false, uses: requests.map(({ id }) => ({ id, value: 'https://staging.example.test' })) },
    ]));
    expect(mockPrisma.userEnvironment.findUnique).not.toHaveBeenCalled();
    const first = await publishedDocsService.publishedSection(row.slug, row.version, 'single');
    const second = await publishedDocsService.publishedSection(row.slug, row.version, 'sibling');
    expect(first).toMatchObject({ right: { variableOverrides: [
      { key: 'BASE_URL', value: 'https://one.example.test' }, { key: 'INTERNAL', value: null },
    ] } });
    expect(second).toMatchObject({ right: { variableOverrides: [
      { key: 'BASE_URL', value: 'https://public.example.test' }, { key: 'INTERNAL', value: null },
    ] } });
    const full = await publishedDocsService.getPublishedDocBySlugPublic(row.slug, row.version);
    const outline = await publishedDocsService.publishedOutline(row.slug, row.version);
    const output = JSON.stringify([first, second, full, outline]);
    for (const hidden of ['private-request-value', 'private-folder-value', 'unused-draft-value', 'must-not-publish', 'https://staging.example.test'])
      expect(output).not.toContain(hidden);
    mockPrisma.publishedDocs.updateMany.mockResolvedValueOnce({ count: 1 });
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
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...existingSnapshot, documentTree,
    });
    const result = await publishedDocsService.publishedOutline(existingSnapshot.slug, existingSnapshot.version);
    expect(result).toMatchObject({ _tag: 'Right', right: {
      overview: { id: other.id, name: 'Public API' },
      directory: { id: other.id, requests: [{ id: 'single', name: 'Standalone', method: 'POST' }] },
    } });
    expect(JSON.stringify(result)).not.toContain('full body');
    expect(mockPrisma.publishedDocs.findMany).not.toHaveBeenCalled();
  });

  test('returns just the requested published section and its ancestor properties', async () => {
    const request = { id: 'public', name: 'Published request', method: 'GET', description: 'Public detail' };
    const folder = { ...other, data: '{"description":"Overview"}', requests: [request] };
    const documentTree = { id: 'publication-root', name: 'Public API', folders: [folder], requests: [] };
    mockPrisma.publishedDocs.findUnique.mockResolvedValue({ ...existingSnapshot, documentTree, environmentVariables: environment.variables });
    const result = await publishedDocsService.publishedSection(existingSnapshot.slug, existingSnapshot.version, request.id);
    expect(result).toMatchObject({ _tag: 'Right', right: {
      type: 'request', request,
      ancestors: [{ id: folder.id, name: 'Public API', data: folder.data }],
      environmentVariables: publishedEnvironment.environmentVariables,
    } });
    expect(await publishedDocsService.publishedSection(existingSnapshot.slug, existingSnapshot.version, 'private-request'))
      .toEqualLeft(PUBLISHED_DOCS_NOT_FOUND);
    expect(mockUserCollectionService.exportUserCollectionToJSONObject).not.toHaveBeenCalled();
  });
});

describe('createPublishedDoc - environment support', () => {
  const createArgs: CreatePublishedDocsArgs = {
    title: 'New API Documentation',
    version: '1.0.0',
    autoSync: true,
    workspaceType: WorkspaceType.USER,
    workspaceID: user.uid,
    collectionID: 'collection_1',
    metadata: '{}',
  };

  test('should create published doc with environment for user workspace', async () => {
    const envData = {
      id: 'env_1',
      userUid: user.uid,
      name: 'Production',
      variables: [{ key: 'BASE_URL', value: 'https://api.example.com' }],
      isGlobal: false,
    };

    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(envData as any);
    mockPrisma.publishedDocs.create.mockResolvedValueOnce({
      ...userPublishedDoc,
      environmentID: 'env_1',
      environmentName: 'Production',
      environmentVariables: envData.variables,
    });

    const result = await publishedDocsService.createPublishedDoc(
      { ...createArgs, environmentID: 'env_1' },
      user,
    );

    expect(E.isRight(result)).toBe(true);
    expect(mockPrisma.publishedDocs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          environmentID: 'env_1',
          environmentName: 'Production',
          environmentVariables: envData.variables,
        }),
      }),
    );
  });

  void 0;

  test('should return error when user environment ID is invalid', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.createPublishedDoc(
      { ...createArgs, environmentID: 'invalid_env' },
      user,
    );

    expect(result).toEqualLeft(USER_ENVIRONMENT_NOT_FOUND);
  });

  void 0;

  test('should create published doc without environment when environmentID is not provided', async () => {
    mockPrisma.userCollection.findUnique.mockResolvedValueOnce({
      id: 'collection_1',
      userUid: user.uid,
    } as any);
    mockPrisma.publishedDocs.findFirst.mockResolvedValueOnce(null);
    mockPrisma.publishedDocs.create.mockResolvedValueOnce(userPublishedDoc);

    const result = await publishedDocsService.createPublishedDoc(
      createArgs,
      user,
    );

    expect(E.isRight(result)).toBe(true);
    expect(mockPrisma.publishedDocs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          environmentID: null,
          environmentName: null,
          environmentVariables: null,
        }),
      }),
    );
  });
});

describe('updatePublishedDoc - environment support', () => {
  test('should update published doc with new environment', async () => {
    const envData = {
      id: 'env_2',
      userUid: user.uid,
      name: 'Staging',
      variables: [{ key: 'API_URL', value: 'https://staging.example.com' }],
      isGlobal: false,
    };

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(envData as any);
    mockPrisma.publishedDocs.update.mockResolvedValueOnce({
      ...userPublishedDoc,
      environmentID: 'env_2',
      environmentName: 'Staging',
      environmentVariables: envData.variables,
    });

    const result = await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      { environmentID: 'env_2' },
      user,
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.environmentName).toBe('Staging');
      expect(result.right.environmentVariables).toBe(
        JSON.stringify(envData.variables),
      );
    }
  });

  test('should remove environment when environmentID is set to null', async () => {
    const docWithEnv = {
      ...userPublishedDoc,
      environmentID: 'env_1',
      environmentName: 'Production',
      environmentVariables: [
        { key: 'BASE_URL', value: 'https://api.example.com' },
      ],
    };

    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(docWithEnv);
    mockPrisma.publishedDocs.update.mockResolvedValueOnce({
      ...docWithEnv,
      environmentID: null,
      environmentName: null,
      environmentVariables: null,
    });

    const result = await publishedDocsService.updatePublishedDoc(
      docWithEnv.id,
      { environmentID: null },
      user,
    );

    expect(E.isRight(result)).toBe(true);
    expect(mockPrisma.publishedDocs.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          environmentID: null,
          environmentName: null,
          environmentVariables: null,
        }),
      }),
    );
  });

  test('should return error when updating with invalid environment ID', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      { environmentID: 'invalid_env' },
      user,
    );

    expect(result).toEqualLeft(USER_ENVIRONMENT_NOT_FOUND);
  });

  test('should not change environment when environmentID is not provided in update args', async () => {
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockPrisma.publishedDocs.update.mockResolvedValueOnce(userPublishedDoc);

    await publishedDocsService.updatePublishedDoc(
      userPublishedDoc.id,
      { title: 'Updated Title' },
      user,
    );

    expect(mockPrisma.publishedDocs.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          environmentID: undefined,
          environmentName: undefined,
          environmentVariables: undefined,
        }),
      }),
    );
  });

  void 0;
});

describe('getPublishedDocBySlugPublic - environment support', () => {
  test('should re-fetch environment when autoSync is true and environmentID is set', async () => {
    const collectionData = {
      id: 'collection_1',
      name: 'Test Collection',
      folders: [],
      requests: [],
    };
    const envData = {
      id: 'env_1',
      userUid: user.uid,
      name: 'Updated Env Name',
      variables: [{ key: 'BASE_URL', value: 'https://updated.example.com' }],
      isGlobal: false,
    };
    const docWithEnv = {
      ...userPublishedDoc,
      autoSync: true,
      environmentID: 'env_1',
      environmentName: 'Old Env Name',
      environmentVariables: [
        { key: 'BASE_URL', value: 'https://old.example.com' },
      ],
    };

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      docWithEnv,
    ] as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(docWithEnv);
    mockUserCollectionService.exportUserCollectionToJSONObject.mockResolvedValueOnce(
      E.right(collectionData as any),
    );
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(envData as any);

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'slug-collection-1',
      '1.0.0',
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.environmentName).toBe('Updated Env Name');
      expect(result.right.environmentVariables).toBe(
        JSON.stringify(envData.variables),
      );
    }
  });

  test('should not re-fetch environment when autoSync is false', async () => {
    const docWithEnv = {
      ...userPublishedDoc,
      autoSync: false,
      environmentID: 'env_1',
      environmentName: 'Production',
      environmentVariables: [
        { key: 'BASE_URL', value: 'https://api.example.com' },
      ],
    };

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      docWithEnv,
    ] as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(docWithEnv);

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'slug-collection-1',
      '1.0.0',
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.environmentName).toBe('Production');
      expect(result.right.environmentVariables).toBe(
        JSON.stringify(docWithEnv.environmentVariables),
      );
    }
    // Should not attempt to fetch environment
    expect(mockPrisma.userEnvironment.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.teamEnvironment.findFirst).not.toHaveBeenCalled();
  });

  test('should not re-fetch environment when autoSync is true but no environmentID', async () => {
    const collectionData = {
      id: 'collection_1',
      name: 'Test Collection',
      folders: [],
      requests: [],
    };

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      userPublishedDoc,
    ] as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(userPublishedDoc);
    mockUserCollectionService.exportUserCollectionToJSONObject.mockResolvedValueOnce(
      E.right(collectionData as any),
    );

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'slug-collection-1',
      '1.0.0',
    );

    expect(E.isRight(result)).toBe(true);
    expect(mockPrisma.userEnvironment.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.teamEnvironment.findFirst).not.toHaveBeenCalled();
  });

  test('should return error when re-fetch of environment fails', async () => {
    const collectionData = {
      id: 'collection_1',
      name: 'Test Collection',
      folders: [],
      requests: [],
    };
    const docWithEnv = {
      ...userPublishedDoc,
      autoSync: true,
      environmentID: 'env_deleted',
      environmentName: 'Deleted Env',
      environmentVariables: [{ key: 'OLD', value: 'data' }],
    };

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      docWithEnv,
    ] as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce(docWithEnv);
    mockUserCollectionService.exportUserCollectionToJSONObject.mockResolvedValueOnce(
      E.right(collectionData as any),
    );
    // Environment not found — fetchEnvironment returns Left
    mockPrisma.userEnvironment.findUnique.mockResolvedValueOnce(null);

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'slug-collection-1',
      '1.0.0',
    );

    expect(result).toEqualLeft(USER_ENVIRONMENT_NOT_FOUND);
  });

  test('should return null environment fields when no environment is associated', async () => {
    const storedDocTree = { folders: [], requests: [] };

    mockPrisma.publishedDocs.findMany.mockResolvedValueOnce([
      userPublishedDoc,
    ] as any);
    mockPrisma.publishedDocs.findUnique.mockResolvedValueOnce({
      ...userPublishedDoc,
      autoSync: false,
      documentTree: storedDocTree,
    });

    const result = await publishedDocsService.getPublishedDocBySlugPublic(
      'slug-collection-1',
      '1.0.0',
    );

    expect(E.isRight(result)).toBe(true);
    if (E.isRight(result)) {
      expect(result.right.environmentName).toBeNull();
      expect(result.right.environmentVariables).toBeNull();
    }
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
