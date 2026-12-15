import { baseline, displayContent, historyOptions, recordRevision, requireSnapshot, revisionInfo } from './publication-history';
import { readPublicationOptions, type PublicationOptions, type RevisionDelivery } from '@apirequest/data';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  designEnvironmentIDs,
  designSnapshot,
  publicationCatalog,
  publicationDisplayRoot,
  publicationEnvironmentVariables,
  publicationRequests,
  publicationRoot,
  publicationVariableOverrides,
  publicationVariableSnapshot,
  publicationVariables,
  readPublicationVariableSettings,
  scopedPublicationVariableSettings,
  selectPublicationRequests,
  type Publication,
  type PublicationDetails,
  type PublicationFolder,
  type PublicationInput,
  type PublishedDocumentOutline,
  type PublishedDocumentSection,
} from '@apirequest/data';
import * as crypto from 'crypto';
import { CreatePublishedDocsArgs, UpdatePublishedDocsArgs } from './input-type.args';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma, PublishedDocs as DbPublishedDocs } from 'src/generated/prisma/client';
import { User } from 'src/user/user.model';
import { WorkspaceType } from 'src/types/WorkspaceTypes';
import { PUBLISHED_DOCS_CREATION_FAILED, PUBLISHED_DOCS_DELETION_FAILED, PUBLISHED_DOCS_INVALID_COLLECTION, PUBLISHED_DOCS_FORBIDDEN_ENVIRONMENT_ACCESS, PUBLISHED_DOCS_NOT_FOUND, PUBLISHED_DOCS_UPDATE_FAILED, TEAM_INVALID_COLL_ID, USER_COLL_NOT_FOUND, USER_ENVIRONMENT_NOT_FOUND } from 'src/errors';
import * as E from 'fp-ts/Either';
import { PublishedDocs, PublishedDocsVersion } from './published-docs.model';
import { OffsetPaginationArgs } from 'src/types/input-types.args';
import { stringToJson } from 'src/utils';
import { UserCollectionService } from 'src/user-collection/user-collection.service';
import { SiteSettingsService } from 'src/site-settings/site-settings.service';
import { PrismaError } from 'src/prisma/prisma-error-codes';
import { CollectionFolder } from 'src/types/CollectionFolder';
import { plainToInstance } from 'class-transformer';
import { JsonValue } from '@prisma/client/runtime/client';
import {
  findPublishedSection, publishedDirectory, publishedFolderInfo,
  publishedFolderWithoutVariableValues, publishedRequestWithoutVariableValues,
  publishedTreeWithoutVariableValues, withoutPublishedVariableValues,
} from './published-docs-content';

const scopedSlugPrefix = 'publication-';
const publicationSelect = {
  id: true,
  title: true,
  slug: true,
  version: true,
  metadata: true,
  environmentID: true,
  environmentName: true,
  _count: { select: { revisions: true } },
} as const;

function scopedRequestCount(metadata: JsonValue): number | undefined {
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const count = metadata.scopedRequestCount;
    if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0)
      return count;
  }
}

function publicationSettings(metadata: JsonValue) {
  return readPublicationVariableSettings(
    metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? metadata.variableSettings
      : undefined,
  );
}

@Injectable()
export class PublishedDocsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userCollectionService: UserCollectionService,
    private readonly site: SiteSettingsService,
  ) {}
  /**
   * Get or generate slug for a collection
   * - For existing published docs with the same collectionID, reuse the slug
   * - For new collections, generate a new UUID-based slug
   */
  private async getOrGenerateSlug(
    collectionID: string,
    workspaceType: WorkspaceType,
    workspaceID: string,
  ): Promise<string> {
    // Check if there's already a published doc for this collection
    const existingDoc = await this.prisma.publishedDocs.findFirst({
      where: {
        collectionID,
        workspaceType,
        workspaceID,
        NOT: { slug: { startsWith: scopedSlugPrefix } },
      },
      orderBy: {
        createdOn: 'asc', // Get the oldest one
      },
    });
    // If exists, reuse its slug
    if (existingDoc) {
      return existingDoc.slug;
    }
    // Otherwise, generate a new slug using crypto.randomUUID()
    return crypto.randomUUID();
  }
  /**
   * Cast database PublishedDocs to GraphQL PublishedDocs
   */
  private cast(
    doc: DbPublishedDocs,
    versions: PublishedDocsVersion[] = [],
  ): PublishedDocs {
    const metadata = doc.metadata;
    const publicMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== 'variableSettings' && key !== 'publicationOptions'))
      : metadata;
    const keys = new Set(publicationSettings(metadata).map(({ key }) => key));
    const tree = doc.documentTree as unknown as CollectionFolder | null;
    const publicTree = keys.size && tree && Array.isArray(tree.folders) && Array.isArray(tree.requests)
      ? publishedTreeWithoutVariableValues(tree, keys)
      : doc.documentTree;
    return {
      ...doc,
      versions,
      documentTree: JSON.stringify(publicTree),
      metadata: JSON.stringify(publicMetadata),
      environmentName: doc.environmentName ?? null,
      environmentVariables: doc.environmentVariables
        ? JSON.stringify(withoutPublishedVariableValues(doc.environmentVariables, keys))
        : null,
      url: this.publicationURL(doc),
    };
  }

  private publicationURL(doc: { slug: string; version: string }) {
    return this.site.url(
      `view/${encodeURIComponent(doc.slug)}/${encodeURIComponent(doc.version)}`,
    );
  }

  private publicationSummary(
    doc: Pick<DbPublishedDocs, Exclude<keyof typeof publicationSelect, '_count'>> & { _count?: { revisions: number } },
  ): Publication {
    return {
      id: doc.id,
      title: doc.title,
      url: this.publicationURL(doc),
      requestCount: scopedRequestCount(doc.metadata),
      ...(scopedRequestCount(doc.metadata) ? { revision: doc._count?.revisions || 1, options: historyOptions(doc.metadata) } : {}),
    };
  }

  async listPublications(owner: string) {
    const rows = await this.prisma.publishedDocs.findMany({
      where: { creatorUid: owner, workspaceType: WorkspaceType.USER },
      orderBy: [{ createdOn: 'desc' }, { id: 'desc' }],
      select: publicationSelect,
    });
    return rows.map((row) => this.publicationSummary(row));
  }

  async publicationScope(
    owner: string,
    collectionID?: string,
  ): Promise<PublicationFolder> {
    const folders = await this.prisma.userCollection.findMany({
      where: { userUid: owner },
      orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true, parentID: true },
    });
    const nodes = new Map<string, PublicationFolder>(
      folders.map(({ id, title }) => [id, { id, name: title, folders: [], requests: [] }]),
    );
    const roots: PublicationFolder[] = [];
    for (const { id, parentID } of folders) {
      const node = nodes.get(id)!;
      if (parentID) nodes.get(parentID)?.folders.push(node);
      else roots.push(node);
    }
    const root = collectionID ? nodes.get(collectionID) : publicationRoot(roots);
    if (!root) throw new NotFoundException('Collection not found');
    const scoped = new Map<string, PublicationFolder>();
    function visit(folder: PublicationFolder) {
      scoped.set(folder.id, folder);
      folder.folders.forEach(visit);
    }
    visit(root);
    const requests = await this.prisma.userRequestSummary.findMany({
      where: { userUid: owner, collectionID: { in: [...scoped.keys()] } },
      orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true, method: true, gql: true, collectionID: true },
    });
    for (const request of requests) {
      scoped.get(request.collectionID)?.requests.push({
        id: request.id,
        name: request.title,
        method: request.gql ? 'GraphQL' : request.method ?? undefined,
      });
    }
    return root;
  }

  async publicationDetails(
    owner: string,
    id: string,
  ): Promise<PublicationDetails> {
    const row = await this.prisma.publishedDocs.findUnique({
      where: { id, creatorUid: owner, workspaceType: WorkspaceType.USER },
    });
    if (!row) throw new NotFoundException('Publication not found');
    let tree = row.documentTree as unknown as CollectionFolder | null;
    let environmentVariables: unknown = row.environmentVariables;
    let environmentName = row.environmentName;
    if (row.autoSync && !scopedRequestCount(row.metadata)) {
      const [source, environment] = await Promise.all([
        this.userCollectionService.exportUserCollectionToJSONObject(owner, row.collectionID),
        row.environmentID ? this.fetchEnvironment(row.environmentID, WorkspaceType.USER, owner) : undefined,
      ]);
      tree = E.isRight(source) ? source.right : await this.publicationScope(owner, row.collectionID);
      if (environment && E.isRight(environment)) {
        environmentVariables = environment.right.variables;
        environmentName = environment.right.name;
      }
    }
    const requests = tree ? publicationRequests(publicationCatalog(tree)) : [];
    const variableSettings = publicationSettings(row.metadata);
    const variables = tree && requests.length
      ? publicationVariables(tree, environmentVariables, await this.publicationGlobalVariables(owner))
      : [];
    return {
      ...this.publicationSummary(row),
      requestCount: requests.length,
      requests,
      environmentID: row.environmentID,
      environmentName,
      ...(variableSettings.length ? { variableSettings } : {}),
      variables,
    };
  }

  async savePublication(owner: string, input: PublicationInput, id?: string) {
    const { title, requestIDs } = input;
    const where = id
      ? { id, creatorUid: owner, workspaceType: WorkspaceType.USER }
      : undefined;
    const previous = where ? await this.prisma.publishedDocs.findUnique({
      where,
    }) : undefined;
    if (where && !previous) throw new NotFoundException('Publication not found');
    const { tree, environment, snapshot, variableSettings } = await this.prepareSnapshot(owner, input);
    const requests = publicationRequests(publicationCatalog(tree));
    const options = previous && !input.options
      ? historyOptions(previous.metadata)
      : readPublicationOptions(input.options);
    const data = {
      title,
      collectionID: tree.folders[0].id,
      autoSync: false,
      documentTree: tree as unknown as JsonValue,
      metadata: { scopedRequestCount: requests.length, publicationOptions: options, ...(variableSettings.length ? { variableSettings } : {}) },
      ...environment,
      environmentVariables: snapshot.environmentVariables.length ? snapshot.environmentVariables : Prisma.DbNull,
    };
    const content = displayContent({ ...data, environmentVariables: snapshot.environmentVariables });
    const { row, result } = await this.prisma.$transaction(async tx => {
      const row = where
        ? await tx.publishedDocs.update({ where: { ...where, updatedOn: previous.updatedOn }, data, select: publicationSelect })
        : await tx.publishedDocs.create({
            data: {
              ...data, creatorUid: owner, workspaceID: owner, workspaceType: WorkspaceType.USER,
              slug: `${scopedSlugPrefix}${crypto.randomUUID()}`, version: 'current',
            },
            select: publicationSelect,
          });
      const result = await recordRevision(tx, row.id, previous, content, id ? 'settings' : 'publish', options);
      return { row, result };
    });
    return {
      ...this.publicationSummary(row), ...result, requests,
      environmentID: row.environmentID,
      environmentName: row.environmentName,
      ...(variableSettings.length ? { variableSettings } : {}),
    };
  }

  async refreshPublicationSnapshot(owner: string, id: string) {
    const where = { id, creatorUid: owner, workspaceType: WorkspaceType.USER };
    const row = await this.prisma.publishedDocs.findUnique({ where });
    if (!row) throw new NotFoundException('Publication not found');
    const requestCount = scopedRequestCount(row.metadata);
    if (!requestCount || row.autoSync || !row.documentTree)
      throw new BadRequestException('This publication does not have a selected snapshot');
    const previous = row.documentTree as unknown as CollectionFolder;
    const requestIDs = publicationRequests(publicationCatalog(previous)).map(({ id }) => id);
    if (requestIDs.length !== requestCount)
      throw new BadRequestException('The published request selection could not be read');

    const settings = publicationSettings(row.metadata);
    const { tree, environment, snapshot, variableSettings } = await this.prepareSnapshot(owner, {
      title: row.title, requestIDs,
      ...(row.environmentID || settings.length ? { environmentID: row.environmentID, variableSettings: settings } : {}),
    });
    const metadata = settings.length ? {
      ...row.metadata as Prisma.JsonObject, variableSettings,
    } : undefined;
    const data = {
      collectionID: tree.folders[0].id,
      documentTree: tree as unknown as JsonValue,
      ...environment,
      environmentVariables: snapshot.environmentVariables.length ? snapshot.environmentVariables : Prisma.DbNull,
      ...(metadata ? { metadata } : {}),
    };
    const content = displayContent({ ...row, ...data, environmentVariables: snapshot.environmentVariables });
    return this.prisma.$transaction(async tx => {
      const updated = await tx.publishedDocs.updateMany({ where: { ...where, updatedOn: row.updatedOn }, data });
      if (!updated.count) throw new ConflictException('Publication changed while refreshing');
      return recordRevision(tx, id, row, content, 'refresh', historyOptions(row.metadata));
    });
  }

  async updateOptions(owner: string, id: string, options: PublicationOptions) {
    const where = { id, creatorUid: owner, workspaceType: WorkspaceType.USER };
    const row = requireSnapshot(await this.prisma.publishedDocs.findUnique({ where }), false);
    const metadata = { ...row.metadata as Prisma.JsonObject, publicationOptions: readPublicationOptions(options) };
    const result = await this.prisma.publishedDocs.updateMany({
      where: { ...where, updatedOn: row.updatedOn }, data: { metadata },
    });
    if (!result.count) throw new ConflictException('Publication changed');
    return metadata.publicationOptions;
  }

  async history(scope: { owner: string; id: string } | { slug: string; version: string }, revision?: number) {
    const owner = 'owner' in scope;
    const where = owner
      ? { id: scope.id, creatorUid: scope.owner, workspaceType: WorkspaceType.USER }
      : { slug_version: { slug: scope.slug, version: scope.version } };
    const row = requireSnapshot(await this.prisma.publishedDocs.findUnique({ where }), !owner);
    const publicationID = row.id;
    if (revision !== undefined) {
      if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647)
        throw new NotFoundException();
      const saved = await this.prisma.publicationRevision.findUnique({
        where: { publicationID_revision: { publicationID, revision } }, select: { content: true },
      });
      if (saved) return saved.content;
      if (revision === 1) return displayContent(row);
      throw new NotFoundException();
    }
    const entries = await this.prisma.publicationRevision.findMany({
      where: { publicationID }, orderBy: { revision: 'desc' }, omit: { content: true },
    });
    if (!entries.length) entries.push({ ...baseline(row), publicationID });
    return {
      revisions: entries.map(entry => revisionInfo(entry, owner)),
      ...(owner ? { options: historyOptions(row.metadata) } : {}),
    };
  }

  async retryDelivery(owner: string, id: string, eventId: string, revision: number) {
    const key = { publicationID: id, revision };
    const row = await this.prisma.publicationRevision.findFirst({
      where: { ...key, publication: { creatorUid: owner, workspaceType: WorkspaceType.USER } },
      select: { deliveries: true },
    });
    if (!row) throw new NotFoundException();
    const deliveries = structuredClone(row.deliveries) as RevisionDelivery[];
    const delivery = deliveries.find(d => d.eventId === eventId && d.status === 'failed');
    if (!delivery) throw new BadRequestException('Only failed notifications can be retried');
    delivery.status = 'pending';
    delete delivery.error;
    const updated = await this.prisma.publicationRevision.updateMany({
      where: { ...key, pending: false, deliveries: { equals: row.deliveries } }, data: { pending: true, deliveries },
    });
    if (!updated.count) throw new ConflictException('Notification in progress');
    return true;
  }

  async publicationVariableCatalog(owner: string, requestIDs: string[], environmentID?: string | null) {
    const [tree, environment, globals] = await Promise.all([
      this.buildPublicationSnapshot(owner, '', requestIDs),
      this.publicationEnvironment(owner, environmentID),
      this.publicationGlobalVariables(owner),
    ]);
    return publicationVariables(tree, environment.environmentVariables, globals);
  }

  private async prepareSnapshot(owner: string, input: PublicationInput) {
    const source = await this.buildPublicationSnapshot(owner, input.title, input.requestIDs);
    const ids = designEnvironmentIDs(source);
    const useDesign = ids.length > 0 || (input.environmentID === undefined && !input.variableSettings);
    const environment = await this.publicationEnvironment(owner, useDesign ? null : input.environmentID);
    let tree = source;
    if (useDesign) {
      const environments = await Promise.all(ids.map(async id => {
        const selected = await this.publicationEnvironment(owner, id);
        return [id, selected.environmentVariables] as const;
      }));
      tree = designSnapshot(source, new Map(environments));
    }
    const globals = useDesign ? undefined : await this.publicationGlobalVariables(owner);
    const snapshot = publicationVariableSnapshot(tree, environment.environmentVariables, globals);
    const variableSettings = scopedPublicationVariableSettings(useDesign ? [] : input.variableSettings ?? [], snapshot.variables);
    return { tree, environment, snapshot, variableSettings };
  }

  private async publicationGlobalVariables(owner: string) {
    const globals = await this.prisma.userEnvironment.findFirst({
      where: { userUid: owner, isGlobal: true }, select: { variables: true },
    });
    return globals?.variables;
  }

  private async publicationEnvironment(owner: string, environmentID?: string | null) {
    if (environmentID == null) {
      return {
        environmentID: null,
        environmentName: null,
        environmentVariables: [],
      };
    }
    const environment = await this.fetchEnvironment(environmentID, WorkspaceType.USER, owner);
    if (E.isLeft(environment)) throw new BadRequestException('Selected environment is not available in the workspace');
    return {
      environmentID,
      environmentName: environment.right.name,
      environmentVariables: publicationEnvironmentVariables(environment.right.variables),
    };
  }

  private async buildPublicationSnapshot(owner: string, title: string, requestIDs: string[]): Promise<CollectionFolder> {
    const exported = await this.userCollectionService.exportSelectedUserCollections(
      owner, [...new Set(requestIDs)],
    );
    try {
      return selectPublicationRequests(publicationRoot(exported, title), requestIDs);
    } catch {
      throw new BadRequestException('Selected requests are no longer available in the workspace');
    }
  }
  /**
   * Fetch environment by ID based on workspace type
   * Returns the environment name and variables, or an error if not found
   */
  private async fetchEnvironment(
    environmentID: string,
    workspaceType: WorkspaceType,
    workspaceID: string,
  ): Promise<
    E.Either<
      string,
      {
        name: string;
        variables: JsonValue;
      }
    >
  > {
    {
      const env = await this.prisma.userEnvironment.findUnique({
        where: { id: environmentID },
      });
      if (!env) return E.left(USER_ENVIRONMENT_NOT_FOUND);
      // Validate environment exists and belongs to the correct user
      if (env.userUid !== workspaceID) {
        return E.left(PUBLISHED_DOCS_FORBIDDEN_ENVIRONMENT_ACCESS);
      }
      return E.right({
        name: env.name ?? '',
        variables: env.variables,
      });
    }
    return E.left(PUBLISHED_DOCS_FORBIDDEN_ENVIRONMENT_ACCESS);
  }
  /**
   * Validate workspace access permission and existence
   */
  private async validateWorkspace(
    user: User,
    input: {
      workspaceType: WorkspaceType;
      workspaceID: string;
    },
  ) {
    return E.right(true);
  }
  /**
   * Validate collection exists and user has access
   */
  private async validateCollection(
    user: User,
    input: {
      workspaceType: WorkspaceType;
      workspaceID: string;
      collectionID: string;
    },
  ) {
    {
      const collection = await this.prisma.userCollection.findUnique({
        where: { id: input.collectionID, userUid: user.uid },
      });
      if (collection) return E.right(collection);
      return E.left(PUBLISHED_DOCS_INVALID_COLLECTION);
    }
    return E.left(PUBLISHED_DOCS_INVALID_COLLECTION);
  }
  /**
   * Check if user has access to a published docs with specific roles
   */
  async checkPublishedDocsAccess(
    publishedDocs: DbPublishedDocs,
    userUid: string,
  ): Promise<boolean> {
    {
      return publishedDocs.creatorUid === userUid;
    }
    return false;
  }
  /**
   * (Field resolver)
   * Get the creator of a mock server
   */
  async getPublishedDocsCreator(id: string) {
    const publishedDocs = await this.prisma.publishedDocs.findUnique({
      where: { id },
    });
    if (!publishedDocs) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    const user = await this.prisma.user.findUnique({
      where: { uid: publishedDocs.creatorUid },
    });
    const creator = user
      ? {
          ...user,
        }
      : null;
    return E.right(creator);
  }
  /**
   * (Field resolver)
   * Get the collection of a published document
   */
  async getPublishedDocsCollection(id: string) {
    const publishedDocs = await this.prisma.publishedDocs.findUnique({
      where: { id },
    });
    if (!publishedDocs) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    {
      const collection = await this.prisma.userCollection.findUnique({
        where: { id: publishedDocs.collectionID },
      });
      if (!collection) return E.left(PUBLISHED_DOCS_INVALID_COLLECTION);
      return E.right(collection);
    }
    return E.left(PUBLISHED_DOCS_INVALID_COLLECTION);
  }
  /**
   * (Field resolver)
   * Get all versions of a published document by slug
   */
  async getPublishedDocsVersions(slug: string) {
    const allVersions = await this.prisma.publishedDocs.findMany({
      where: { slug },
      orderBy: [{ autoSync: 'desc' }, { createdOn: 'desc' }],
    });
    if (allVersions.length === 0) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    return E.right(allVersions.map((doc) => this.cast(doc)));
  }
  /**
   * Get a published document by ID
   */
  async getPublishedDocByID(id: string, user: User) {
    const publishedDocs = await this.prisma.publishedDocs.findUnique({
      where: { id },
    });
    if (!publishedDocs) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    // Check access permissions
    const hasAccess = await this.checkPublishedDocsAccess(
      publishedDocs,
      user.uid,
    );
    if (!hasAccess) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    return E.right(this.cast(publishedDocs));
  }
  /**
   * Get a published document by slug and version for public access (unauthenticated)
   * @param slug - The slug of the published document
   * @param version - The version of the published document
   */
  async getPublishedDocBySlugPublic(
    slug: string,
    version: string | null,
  ): Promise<E.Either<string, PublishedDocs>> {
    const allVersions = await this.getPublishedDocsVersions(slug);
    if (E.isLeft(allVersions)) return E.left(allVersions.left);
    const publishedDocs = await this.prisma.publishedDocs.findUnique({
      where: {
        slug_version: {
          slug,
          version: version ? version : allVersions.right[0].version, // If version is not specified, get the latest version
        },
      },
    });
    if (!publishedDocs) return E.left(PUBLISHED_DOCS_NOT_FOUND);

    const resolved = await this.resolvePublishedView(publishedDocs);
    if (E.isLeft(resolved)) return resolved;
    return E.right(
      plainToInstance(
        PublishedDocs,
        this.cast(resolved.right, allVersions.right),
        { excludeExtraneousValues: true, enableCircularCheck: true },
      ),
    );
  }

  async publishedOutline(slug: string, version: string): Promise<E.Either<string, PublishedDocumentOutline>> {
    const content = await this.readPublishedContent(slug, version);
    if (E.isLeft(content)) return content;
    const { doc, root } = content.right;
    return E.right({
      id: doc.id,
      title: doc.title,
      version: doc.version,
      updatedOn: doc.updatedOn.toISOString(),
      environmentName: doc.environmentName,
      ...(scopedRequestCount(doc.metadata) && historyOptions(doc.metadata).shareHistory ? { shareHistory: true } : {}),
      overview: publishedFolderWithoutVariableValues(publishedFolderInfo(root),
        new Set(publicationSettings(doc.metadata).map(({ key }) => key))),
      directory: publishedDirectory(root),
    });
  }

  async publishedSection(slug: string, version: string, sectionId: string): Promise<E.Either<string, PublishedDocumentSection>> {
    const content = await this.readPublishedContent(slug, version);
    if (E.isLeft(content)) return content;
    const { doc, root } = content.right;
    const section = findPublishedSection(root, sectionId);
    if (!section) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    const settings = publicationSettings(doc.metadata);
    const variableOverrides = section.type === 'request'
      ? publicationVariableOverrides(settings, sectionId)
      : [];
    const keys = new Set(section.type === 'request'
      ? variableOverrides.map(({ key }) => key)
      : settings.map(({ key }) => key));
    const ancestors = section.ancestors.map((folder) => publishedFolderWithoutVariableValues(folder, keys));
    const contentSection = section.type === 'request'
      ? { ...section, request: publishedRequestWithoutVariableValues(section.request, keys), ancestors }
      : { ...section, folder: publishedFolderWithoutVariableValues(section.folder, keys), ancestors };
    return E.right({
      ...contentSection,
      updatedOn: doc.updatedOn.toISOString(),
      environmentVariables: withoutPublishedVariableValues(doc.environmentVariables, keys),
      ...(variableOverrides.length ? { variableOverrides } : {}),
    });
  }

  private async readPublishedContent(slug: string, version: string) {
    const row = await this.prisma.publishedDocs.findUnique({
      where: { slug_version: { slug, version } },
    });
    if (!row) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    const resolved = await this.resolvePublishedView(row);
    if (E.isLeft(resolved)) return resolved;
    const doc = resolved.right;
    const tree = doc.documentTree as unknown as CollectionFolder | null;
    if (!tree || !Array.isArray(tree.folders) || !Array.isArray(tree.requests))
      return E.left(PUBLISHED_DOCS_NOT_FOUND);
    return E.right({ doc, root: publicationDisplayRoot(tree) });
  }

  private async resolvePublishedView(publishedDocs: DbPublishedDocs): Promise<E.Either<string, DbPublishedDocs>> {
    if (scopedRequestCount(publishedDocs.metadata)) {
      const values = publishedDocs.environmentVariables;
      return E.right({
        ...publishedDocs,
        environmentVariables: values ? publicationEnvironmentVariables(values) : null,
      });
    }
    // if autoSync is enabled, fetch from the collection directly
    if (publishedDocs.autoSync) {
      const collectionResult =
        await this.userCollectionService.exportUserCollectionToJSONObject(
          publishedDocs.creatorUid,
          publishedDocs.collectionID,
        );
      if (E.isLeft(collectionResult)) {
        // Delete the published doc if its collection is missing
        const isCollectionNotFound =
          collectionResult.left === USER_COLL_NOT_FOUND ||
          collectionResult.left === TEAM_INVALID_COLL_ID;
        if (isCollectionNotFound) {
          await this.prisma.publishedDocs.delete({
            where: { id: publishedDocs.id },
          });
        }
        return E.left(collectionResult.left);
      }
      // Re-fetch environment if environmentID is set
      let environmentName = publishedDocs.environmentName;
      let environmentVariables = publishedDocs.environmentVariables;
      if (publishedDocs.environmentID) {
        const workspaceID = publishedDocs.creatorUid;
        const envResult = await this.fetchEnvironment(
          publishedDocs.environmentID,
          publishedDocs.workspaceType as WorkspaceType,
          workspaceID,
        );
        if (E.isLeft(envResult)) return E.left(envResult.left);
        environmentName = envResult.right.name;
        environmentVariables = envResult.right.variables;
      }
      return E.right({
        ...publishedDocs,
        documentTree: collectionResult.right as unknown as JsonValue,
        environmentName,
        environmentVariables,
      });
    }
    return E.right(publishedDocs);
  }
  /**
   * Cleanup orphaned published documents whose collections no longer exist
   */
  private async cleanupOrphanedPublishedDocs(docs: DbPublishedDocs[], existingCollectionIDs: Set<string>) {
    const retained = (doc: DbPublishedDocs) =>
      scopedRequestCount(doc.metadata) !== undefined || existingCollectionIDs.has(doc.collectionID);
    const docsToDelete = docs.filter((doc) => !retained(doc));
    if (docsToDelete.length > 0) {
      const idsToDelete = docsToDelete.map((doc) => doc.id);
      await this.prisma.publishedDocs.deleteMany({
        where: { id: { in: idsToDelete } },
      });
    }
    return docs.filter(retained);
  }
  /**
   * Get all published documents for a user with pagination
   * @param userUid - The UID of the user
   * @param args - Pagination arguments
   */
  async getAllUserPublishedDocs(userUid: string, args: OffsetPaginationArgs) {
    const docs = await this.prisma.publishedDocs.findMany({
      where: {
        workspaceType: WorkspaceType.USER,
        creatorUid: userUid,
      },
      skip: args.skip,
      take: args.take,
      orderBy: {
        createdOn: 'desc',
      },
    });
    if (docs.length === 0) return [];
    // Cross-check if all collections exist
    const collectionIDs = docs.map((doc) => doc.collectionID);
    const existingCollections = await this.prisma.userCollection.findMany({
      where: {
        id: { in: collectionIDs },
        userUid,
      },
      select: { id: true },
    });
    const existingCollectionIDs = new Set(
      existingCollections.map((col) => col.id),
    );
    const validDocs = await this.cleanupOrphanedPublishedDocs(
      docs,
      existingCollectionIDs,
    );
    // Return only docs with existing collections
    return validDocs.map((doc) => this.cast(doc));
  }
  /**
   * Create a new published document
   * @param args - Arguments for creating the published document
   * @param user - The user creating the published document
   */
  async createPublishedDoc(
    args: CreatePublishedDocsArgs,
    user: User,
    retryCount: number = 0,
  ): Promise<E.Either<string, PublishedDocs>> {
    try {
      // Validate workspace type and ID
      const workspaceValidation = await this.validateWorkspace(user, {
        workspaceType: args.workspaceType,
        workspaceID: args.workspaceID,
      });
      if (E.isLeft(workspaceValidation)) {
        return E.left(workspaceValidation.left);
      }
      // Validate collection exists and user has access
      const collectionValidation = await this.validateCollection(user, {
        workspaceType: args.workspaceType,
        workspaceID: args.workspaceID,
        collectionID: args.collectionID,
      });
      if (E.isLeft(collectionValidation)) {
        return E.left(collectionValidation.left);
      }
      const collectionID = collectionValidation.right.id;
      // Parse metadata
      const metadata = stringToJson(args.metadata);
      if (E.isLeft(metadata)) return E.left(metadata.left);
      // Get or generate slug for this collection
      const workspaceID = user.uid;
      // Get or generate slug
      const slug = await this.getOrGenerateSlug(
        collectionID,
        args.workspaceType,
        workspaceID,
      );
      let documentTree: CollectionFolder | null = null;
      // If autoSync is disabled, fetch the latest collection data for snapshot
      if (!args.autoSync) {
        const collectionResult =
          await this.userCollectionService.exportUserCollectionToJSONObject(
            user.uid,
            collectionID,
          );
        if (E.isLeft(collectionResult)) {
          return E.left(collectionResult.left);
        }
        documentTree = collectionResult.right;
      }
      // Fetch environment if environmentID is provided
      let environmentName: string | null = null;
      let environmentVariables: JsonValue | null = null;
      if (args.environmentID) {
        const envResult = await this.fetchEnvironment(
          args.environmentID,
          args.workspaceType,
          workspaceID,
        );
        if (E.isLeft(envResult)) return E.left(envResult.left);
        environmentName = envResult.right.name;
        environmentVariables = envResult.right.variables;
      }
      // Attempt to create the published document
      const newPublishedDoc = await this.prisma.publishedDocs.create({
        data: {
          title: args.title,
          slug: slug,
          collectionID,
          creatorUid: user.uid,
          version: args.version,
          autoSync: args.autoSync,
          workspaceType: args.workspaceType,
          workspaceID: workspaceID,
          documentTree: documentTree as unknown as JsonValue,
          metadata: metadata.right,
          environmentID: args.environmentID ?? null,
          environmentName,
          environmentVariables,
        },
      });
      return E.right(this.cast(newPublishedDoc));
    } catch (error) {
      // Check if it's a unique constraint violation on [slug, version]
      // Allow up to 3 total attempts (initial + 2 retries)
      const maxRetries = 2;
      if (
        error.code === PrismaError.UNIQUE_CONSTRAINT_VIOLATION &&
        retryCount < maxRetries
      ) {
        // Race condition detected: retry with fresh slug generation
        return this.createPublishedDoc(args, user, retryCount + 1);
      }
      console.error('Error creating published document:', error);
      return E.left(PUBLISHED_DOCS_CREATION_FAILED);
    }
  }
  /**
   * Update an existing published document
   * @param id - The ID of the published document to update
   * @param args - Arguments for updating the published document
   * @param user - The user updating the published document
   */
  async updatePublishedDoc(
    id: string,
    args: UpdatePublishedDocsArgs,
    user: User,
  ): Promise<E.Either<string, PublishedDocs>> {
    try {
      const publishedDocs = await this.prisma.publishedDocs.findUnique({
        where: { id },
      });
      if (!publishedDocs) return E.left(PUBLISHED_DOCS_NOT_FOUND);
      // Check access permissions based on workspace type (only OWNER and EDITOR can update)
      const hasAccess = await this.checkPublishedDocsAccess(
        publishedDocs,
        user.uid,
      );
      if (!hasAccess || scopedRequestCount(publishedDocs.metadata))
        return E.left(PUBLISHED_DOCS_UPDATE_FAILED);
      //Parse metadata if provided
      let metadata: E.Either<string, any>;
      if (args.metadata) {
        metadata = stringToJson(args.metadata);
        if (E.isLeft(metadata)) return E.left(metadata.left);
      }
      // Determine documentTree based on autoSync value
      let documentTree: CollectionFolder | null | undefined = undefined; // undefined = no change
      if (args.autoSync === true) {
        // autoSync enabled → clear documentTree (will be generated dynamically)
        documentTree = null;
      } else if (args.autoSync === false && publishedDocs.autoSync === true) {
        // Switching from autoSync true → false: generate a snapshot of the collection
        const collectionResult =
          await this.userCollectionService.exportUserCollectionToJSONObject(
            publishedDocs.creatorUid,
            publishedDocs.collectionID,
          );
        if (E.isLeft(collectionResult)) {
          return E.left(collectionResult.left);
        }
        documentTree = collectionResult.right;
      }
      // Handle environment update if environmentID is provided
      let environmentName: string | null | undefined = undefined; // undefined = no change
      let environmentVariables: JsonValue | undefined = undefined;
      let environmentID: string | null | undefined = undefined;
      if (args.environmentID !== undefined) {
        if (args.environmentID === null) {
          // Explicitly removing environment
          environmentID = null;
          environmentName = null;
          environmentVariables = null;
        } else {
          // Fetch environment data
          const envResult = await this.fetchEnvironment(
            args.environmentID,
            publishedDocs.workspaceType as WorkspaceType,
            publishedDocs.workspaceID,
          );
          if (E.isLeft(envResult)) return E.left(envResult.left);
          environmentID = args.environmentID;
          environmentName = envResult.right.name;
          environmentVariables = envResult.right.variables;
        }
      }
      // Update published document
      const updatedPublishedDoc = await this.prisma.publishedDocs.update({
        where: {
          id,
          updatedOn: publishedDocs.updatedOn,
          metadata: { equals: publishedDocs.metadata ?? Prisma.AnyNull },
        },
        data: {
          title: args.title,
          version: args.version,
          autoSync: args.autoSync,
          documentTree:
            documentTree !== undefined
              ? (documentTree as unknown as JsonValue)
              : undefined,
          metadata:
            metadata && E.isRight(metadata) ? metadata.right : undefined,
          environmentID:
            environmentID !== undefined ? environmentID : undefined,
          environmentName:
            environmentName !== undefined ? environmentName : undefined,
          environmentVariables:
            environmentVariables !== undefined
              ? environmentVariables
              : undefined,
        },
      });
      return E.right(this.cast(updatedPublishedDoc));
    } catch (error) {
      console.error('Error updating published document:', error);
      return E.left(PUBLISHED_DOCS_UPDATE_FAILED);
    }
  }
  /** Delete a published document
   * @param id - The ID of the published document to delete
   * @param user - The user deleting the published document
   */
  async deletePublishedDoc(id: string, user: User) {
    try {
      const publishedDocs = await this.prisma.publishedDocs.findUnique({
        where: { id },
      });
      if (!publishedDocs) return E.left(PUBLISHED_DOCS_NOT_FOUND);
      // Check access permissions based on workspace type (only OWNER and EDITOR can update)
      const hasAccess = await this.checkPublishedDocsAccess(
        publishedDocs,
        user.uid,
      );
      if (!hasAccess) return E.left(PUBLISHED_DOCS_DELETION_FAILED);
      await this.prisma.publishedDocs.delete({
        where: { id },
      });
      return E.right(true);
    } catch (error) {
      console.error('Error deleting published document:', error);
      return E.left(PUBLISHED_DOCS_DELETION_FAILED);
    }
  }
}
