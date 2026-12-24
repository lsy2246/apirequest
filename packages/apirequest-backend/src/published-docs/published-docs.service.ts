import { projectSnapshot, readSnapshot, snapshotTree, type PublicVersion } from './public-snapshot';
import { LatestJSONCache } from './latest-json-cache';
import { displayContent, historyOptions, recordRevision, requireSnapshot, revisionInfo } from './publication-history';
import { readPublicationOptions, type PublicationOptions, type RevisionDelivery } from '@apirequest/data';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  resolveSelection,
  GlobalEnvironment,
  publicationDefaults,
  fillPublicationValues,
  designSnapshot,
  publicationCatalog,
  publicationCollectionID,
  publicationDisplayRoot,
  publicationRequests,
  publicationRoot,
  publicationSlug,
  publicationVariables,
  readPublicationVariableSettings,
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
import { PUBLISHED_DOCS_CREATION_FAILED, PUBLISHED_DOCS_DELETION_FAILED, PUBLISHED_DOCS_INVALID_COLLECTION, PUBLISHED_DOCS_NOT_FOUND, PUBLISHED_DOCS_UPDATE_FAILED } from 'src/errors';
import * as E from 'fp-ts/Either';
import { PublishedDocs } from './published-docs.model';
import { OffsetPaginationArgs } from 'src/types/input-types.args';
import { UserCollectionService } from 'src/user-collection/user-collection.service';
import { SiteSettingsService } from 'src/site-settings/site-settings.service';
import { PrismaError } from 'src/prisma/prisma-error-codes';
import { CollectionFolder } from 'src/types/CollectionFolder';
import { plainToInstance } from 'class-transformer';
import { JsonValue } from '@prisma/client/runtime/client';
import {
  findPublishedSection, publishedDirectory, publishedFolderInfo,
  publishedTreeWithoutVariableValues, withoutPublishedVariableValues,
} from './published-docs-content';

function publicationConflict(error: unknown): never {
  if (typeof error === 'object' && error && 'code' in error && error.code === PrismaError.UNIQUE_CONSTRAINT_VIOLATION)
    throw new ConflictException('该发布地址已被使用，请换一个名称');
  throw error;
}

const scopedSlugPrefix = 'publication-';
const publicationSelect = {
  id: true,
  title: true,
  slug: true,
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

function followedFolders(metadata: JsonValue): string[] | undefined {
  const ids = (metadata as Prisma.JsonObject)?.followFolderIDs;
  return Array.isArray(ids) && ids.every(id => typeof id === 'string') ? ids as string[] : undefined;
}

function publicPayload(snapshot: PublicVersion['snapshot'], hash: string, updatedOn: Date) {
  // 与目录页共用展示根节点。只调整导出层级，版本标识仍取自发布快照。
  const { title, environmentName, environmentVariables, ...root } = snapshot;
  return {
    ...publicationDisplayRoot(root),
    title, environmentName, environmentVariables,
    hash, updatedOn: updatedOn.toISOString(),
  };
}

@Injectable()
export class PublishedDocsService {
  private readonly latestJSON = new LatestJSONCache();

  constructor(
    private readonly prisma: PrismaService,
    private readonly userCollectionService: UserCollectionService,
    private readonly site: SiteSettingsService,
  ) {}

  private cacheRevision(
    slug: string,
    snapshot: PublicVersion['snapshot'],
    result: Awaited<ReturnType<typeof recordRevision>>,
  ) {
    // 使用实际修订的时间和 Hash，内容未变的刷新也沿用原版本。
    const payload = publicPayload(snapshot, result.publicHash, result.createdOn);
    this.latestJSON.put(slug, JSON.stringify(payload));
  }

  private cast(
    doc: DbPublishedDocs,
  ): PublishedDocs {
    const metadata = doc.metadata;
    const publicMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== 'variableSettings' && key !== 'publicationOptions' && key !== 'followFolderIDs'))
      : metadata;
    const keys = new Set(publicationSettings(metadata).map(({ key }) => key));
    const tree = doc.documentTree as unknown as CollectionFolder | null;
    const publicTree = keys.size && tree && Array.isArray(tree.folders) && Array.isArray(tree.requests)
      ? publishedTreeWithoutVariableValues(tree, keys)
      : doc.documentTree;
    return {
      ...doc,
      documentTree: JSON.stringify(publicTree),
      metadata: JSON.stringify(publicMetadata),
      environmentName: doc.environmentName ?? null,
      environmentVariables: doc.environmentVariables
        ? JSON.stringify(withoutPublishedVariableValues(doc.environmentVariables, keys))
        : null,
      url: this.publicationURL(doc),
    };
  }

  private async checkAddress(slug: string, currentID?: string) {
    if (!publicationSlug.safeParse(slug).success)
      throw new BadRequestException('发布地址只允许 1 至 64 个英文字母、数字、短横线或下划线');
    const existing = await this.prisma.publishedDocs.findFirst({
      where: { slug, ...(currentID ? { id: { not: currentID } } : {}) },
      select: { id: true },
    });
    if (existing) throw new ConflictException('该发布地址已被使用，请换一个名称');
  }

  private publicationURL(doc: { slug: string }) {
    return this.site.url(
      `view/${encodeURIComponent(doc.slug)}`,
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
      ...(scopedRequestCount(doc.metadata) ? { revision: doc._count?.revisions, options: historyOptions(doc.metadata) } : {}),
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
    const tree = row.documentTree as unknown as CollectionFolder | null;
    const { environmentVariables, environmentName } = row;
    const requests = tree ? publicationRequests(publicationCatalog(tree)) : [];
    const variableSettings = publicationSettings(row.metadata);
    const variables = tree && requests.length
      ? publicationVariables(tree, environmentVariables)
      : [];
    return {
      ...this.publicationSummary(row),
      requestCount: requests.length,
      followFolderIDs: followedFolders(row.metadata),
      requests,
      environmentID: row.environmentID,
      environmentName,
      ...(variableSettings.length ? { variableSettings } : {}),
      variables,
    };
  }

  async savePublication(owner: string, input: PublicationInput & { collectionID?: string }, id?: string, preserveSelection = false) {
    const { title, requestIDs } = input;
    if (!title.trim() || !requestIDs.length) throw new BadRequestException('Invalid publication selection');
    const where = id
      ? { id, creatorUid: owner, workspaceType: WorkspaceType.USER }
      : undefined;
    const previous = where ? await this.prisma.publishedDocs.findUnique({
      where,
    }) : undefined;
    if (where && !previous) throw new NotFoundException('Publication not found');
    if (input.slug !== undefined && input.slug !== previous?.slug)
      await this.checkAddress(input.slug, id);
    const slug = input.slug ?? previous?.slug ?? `${scopedSlugPrefix}${crypto.randomUUID()}`;
    const { tree, environment, snapshot, variableSettings } = await this.prepareSnapshot(owner, input);
    const requests = publicationRequests(publicationCatalog(tree));
    const followFolderIDs = (preserveSelection && previous ? followedFolders(previous.metadata) : undefined)
      ?? resolveSelection((await this.publicationScope(owner)).folders, requestIDs).followSelection.folderIDs;
    const options = previous && !input.options
      ? historyOptions(previous.metadata)
      : readPublicationOptions(input.options);
    const data = {
      slug, title,
      collectionID: publicationCollectionID(tree, previous?.collectionID ?? input.collectionID),
      documentTree: tree as unknown as JsonValue,
      metadata: { scopedRequestCount: requests.length, followFolderIDs, publicationOptions: options, ...(variableSettings.length ? { variableSettings } : {}) },
      ...environment,
      environmentVariables: snapshot.environmentVariables.length ? snapshot.environmentVariables : Prisma.DbNull,
    };
    const publication = projectSnapshot(title, tree, environment.environmentName, snapshot.environmentVariables, variableSettings);
    const content = displayContent(data);
    const { row, result } = await this.prisma.$transaction(async tx => {
      const row = where
        ? await tx.publishedDocs.update({ where: { ...where, updatedOn: previous.updatedOn }, data, select: publicationSelect })
        : await tx.publishedDocs.create({
            data: {
              ...data, creatorUid: owner, workspaceID: owner, workspaceType: WorkspaceType.USER,
            },
            select: publicationSelect,
          });
      const result = await recordRevision(tx, row.id, content, id ? 'settings' : 'publish', options, publication);
      return { row, result };
    }).catch(publicationConflict);
    if (previous && previous.slug !== row.slug) this.latestJSON.remove(previous.slug);
    this.cacheRevision(row.slug, publication.snapshot, result);
    return {
      ...this.publicationSummary(row), revision: result.revision, changed: result.changed, requests, followFolderIDs,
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
    if (!requestCount || !row.documentTree)
      throw new BadRequestException('This publication does not have a selected snapshot');
    const previous = row.documentTree as unknown as CollectionFolder;
    const original = publicationRequests(publicationCatalog(previous)).map(({ id }) => id);
    if (original.length !== requestCount)
      throw new BadRequestException('The published request selection could not be read');

    const folderIDs = followedFolders(row.metadata);
    const requestIDs = folderIDs?.length
      ? resolveSelection((await this.publicationScope(owner)).folders, original, { folderIDs, requestIDs: [] }).selectedRequestIDs
      : original;
    const settings = publicationSettings(row.metadata);
    const { tree, environment, snapshot, variableSettings } = await this.prepareSnapshot(owner, {
      title: row.title, requestIDs,
      ...(row.environmentID || settings.length ? { environmentID: row.environmentID, variableSettings: settings } : {}),
    });
    const metadata = settings.length || requestIDs.length !== requestCount ? {
      ...row.metadata as Prisma.JsonObject,
      scopedRequestCount: requestIDs.length,
      ...(settings.length ? { variableSettings } : {}),
    } : undefined;
    const data = {
      collectionID: publicationCollectionID(tree, row.collectionID),
      documentTree: tree as unknown as JsonValue,
      ...environment,
      environmentVariables: snapshot.environmentVariables.length ? snapshot.environmentVariables : Prisma.DbNull,
      ...(metadata ? { metadata } : {}),
    };
    const publication = projectSnapshot(row.title, tree, environment.environmentName, snapshot.environmentVariables, variableSettings);
    const content = displayContent(data);
    const result = await this.prisma.$transaction(async tx => {
      const updated = await tx.publishedDocs.updateMany({ where: { ...where, updatedOn: row.updatedOn }, data });
      if (!updated.count) throw new ConflictException('Publication changed while refreshing');
      return recordRevision(tx, id, content, 'refresh', historyOptions(row.metadata), publication);
    });
    this.cacheRevision(row.slug, publication.snapshot, result);
    return { revision: result.revision, changed: result.changed, requestCount: requestIDs.length };
  }

  async updateOptions(owner: string, id: string, options: PublicationOptions & { slug?: string }) {
    const where = { id, creatorUid: owner, workspaceType: WorkspaceType.USER };
    const row = requireSnapshot(await this.prisma.publishedDocs.findUnique({ where }), false);
    // 单独更换地址不重新拉取工作区，不改变选区、修订、通知或已发布的请求正文。
    const slug = options.slug;
    if (slug !== undefined && slug !== row.slug) await this.checkAddress(slug, id);
    const metadata = { ...row.metadata as Prisma.JsonObject, publicationOptions: readPublicationOptions(options) };
    const result = await this.prisma.publishedDocs.updateMany({
      where: { ...where, updatedOn: row.updatedOn }, data: { metadata, ...(slug ? { slug } : {}) },
    }).catch(publicationConflict);
    if (!result.count) throw new ConflictException('Publication changed');
    if (slug && slug !== row.slug) this.latestJSON.rename(row.slug, slug);
    return slug ? { ...metadata.publicationOptions, url: this.publicationURL({slug}) } : metadata.publicationOptions;
  }

  async history(scope: { owner: string; id: string } | { slug: string }, revision?: number) {
    const owner = 'owner' in scope;
    const record = owner
      ? await this.prisma.publishedDocs.findUnique({
          where: { id: scope.id, creatorUid: scope.owner, workspaceType: WorkspaceType.USER },
        })
      : await this.prisma.publishedDocs.findUnique({ where: { slug: scope.slug } });
    const row = requireSnapshot(record, !owner);
    const publicationID = row.id;
    if (revision !== undefined) {
      if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647)
        throw new NotFoundException();
      const saved = await this.prisma.publicationRevision.findUnique({
        where: { publicationID_revision: { publicationID, revision } }, select: { content: true },
      });
      if (saved) return saved.content;
      throw new NotFoundException();
    }
    const entries = await this.prisma.publicationRevision.findMany({
      where: { publicationID }, orderBy: { revision: 'desc' }, omit: { content: true, publicSnapshot: true },
    });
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

  // 仅预览当前用户的选区，复用实际发布投影，不写版本也不触发通知。
  async previewPublication(owner: string, input: PublicationInput) {
    const { tree, environment, snapshot, variableSettings } = await this.prepareSnapshot(owner, input);
    const version = projectSnapshot(input.title, tree, environment.environmentName, snapshot.environmentVariables, variableSettings);
    return { tree: publicationDisplayRoot(snapshotTree(version.snapshot)) };
  }

  async publicationVariableCatalog(owner: string, requestIDs: string[], environmentID?: string | null) {
    const { snapshot } = await this.prepareSnapshot(owner, {
      title: '', requestIDs, environmentID,
    });
    return snapshot.variables;
  }

  // 配置预览、保存、刷新使用同一个选区和取值顺序。仅保存选中请求实际使用的发布值。
  private async prepareSnapshot(owner: string, input: PublicationInput) {
    const [source, selected] = await Promise.all([
      this.buildPublicationSnapshot(owner, input.title, input.requestIDs),
      this.publicationEnvironment(owner, input.environmentID),
    ]);
    const draft = designSnapshot(source);
    const snapshot = publicationDefaults(
      draft, selected?.variables, selected?.globals, input.variableSettings,
    );
    const tree = fillPublicationValues(draft, snapshot.environmentVariables);
    const environment = {
      environmentID: selected?.id ?? null,
      environmentName: selected?.name ?? null,
    };
    return { tree, environment, snapshot, variableSettings: snapshot.variableSettings };
  }

  private async publicationEnvironment(owner: string, environmentID?: string | null) {
    if (!environmentID) return null;
    const env = await this.prisma.userEnvironment.findUnique({
      where: { id: environmentID },
    });
    if (!env || env.userUid !== owner || env.isGlobal)
      throw new BadRequestException('Selected environment is not available in the workspace');
    const global = await this.prisma.userEnvironment.findFirst({
      where: { userUid: owner, isGlobal: true }, select: { variables: true },
    });
    return {
      id: env.id,
      name: env.name,
      variables: env.variables ?? [],
      globals: global?.variables ? GlobalEnvironment.parse(global.variables).variables : [],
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
  async checkPublishedDocsAccess(publishedDocs: DbPublishedDocs, userUid: string) {
    return publishedDocs.creatorUid === userUid && publishedDocs.workspaceType === WorkspaceType.USER;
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
    const doc = await this.prisma.publishedDocs.findUnique({
      where: { id }, select: { collectionID: true, creatorUid: true },
    });
    if (!doc) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    // 快照不依赖源集合。目录被删除时仅清空关联，不让单条记录阻断整页查询。
    const collection = await this.prisma.userCollection.findUnique({
      where: { id: doc.collectionID, userUid: doc.creatorUid },
      select: { id: true, title: true },
    });
    return E.right(collection);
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
  private async publicVersion(slug: string, hash?: string) {
    const doc = await this.prisma.publishedDocs.findUnique({
      where: { slug },
      omit: { documentTree: true, environmentVariables: true },
    });
    if (!doc) throw new NotFoundException();
    const shared = !!scopedRequestCount(doc.metadata) && historyOptions(doc.metadata).shareHistory;
    if (shared && hash && /^[a-f0-9]{8,24}$/i.test(hash)) {
      const matches = await this.prisma.publicationRevision.groupBy({
        by: ['publicHash'],
        where: { publicationID: doc.id, publicHash: { startsWith: hash.toLowerCase() } },
        orderBy: { publicHash: 'asc' }, take: 2,
      });
      if (matches.length === 1) {
        const publicHash = matches[0].publicHash;
        const hit = await this.prisma.publicationRevision.findFirst({
          where: { publicationID: doc.id, publicHash }, orderBy: { revision: 'desc' },
          select: { publicSnapshot: true, createdOn: true },
        });
        const snapshot = readSnapshot(hit?.publicSnapshot);
        if (snapshot)
          return { doc, snapshot, hash: publicHash, updatedOn: hit.createdOn };
      }
    }
    const latest = await this.prisma.publicationRevision.findFirst({
      where: { publicationID: doc.id }, orderBy: { revision: 'desc' },
      select: { publicSnapshot: true, publicHash: true, createdOn: true },
    });
    const snapshot = readSnapshot(latest?.publicSnapshot);
    if (!snapshot || !latest?.publicHash) throw new NotFoundException();
    return { doc, snapshot, hash: latest.publicHash, updatedOn: latest.createdOn };
  }

  async publicJSON(slug: string, hash: string) {
    const v = await this.publicVersion(slug, hash);
    return publicPayload(v.snapshot, v.hash, v.updatedOn);
  }

  publicJSONText(slug: string, hash: string) {
    const load = async () => JSON.stringify(await this.publicJSON(slug, hash));
    // 历史版本始终实时检查分享权限和 Hash 前缀是否唯一。
    return hash === 'latest' ? this.latestJSON.read(slug, load) : load();
  }

  async publicDocument(slug: string, hash?: string) {
    const { doc, root } = await this.readPublishedContent(slug, hash);
    return plainToInstance(PublishedDocs, this.cast({
      ...doc, metadata: null, documentTree: root as unknown as JsonValue,
    }), { excludeExtraneousValues: true });
  }

  async publishedOutline(slug: string, hash: string): Promise<E.Either<string, PublishedDocumentOutline>> {
    const content = await this.readPublishedContent(slug, hash);
    const { doc, root } = content;
    return E.right({
      id: doc.id,
      title: doc.title,
      updatedOn: doc.updatedOn.toISOString(),
      environmentName: doc.environmentName,
      ...(scopedRequestCount(doc.metadata) && historyOptions(doc.metadata).shareHistory ? { shareHistory: true } : {}),
      overview: publishedFolderInfo(root),
      directory: publishedDirectory(root),
    });
  }

  async publishedSection(slug: string, hash: string, sectionId: string): Promise<E.Either<string, PublishedDocumentSection>> {
    const content = await this.readPublishedContent(slug, hash);
    const { doc, root } = content;
    const section = findPublishedSection(root, sectionId);
    if (!section) return E.left(PUBLISHED_DOCS_NOT_FOUND);
    return E.right({
      ...section,
      updatedOn: doc.updatedOn.toISOString(),
      environmentVariables: doc.environmentVariables,
    });
  }

  private async readPublishedContent(slug: string, hash?: string) {
    const v = await this.publicVersion(slug, hash);
    const doc = {
      ...v.doc, title: v.snapshot.title, updatedOn: v.updatedOn,
      environmentName: v.snapshot.environmentName,
      environmentVariables: v.snapshot.environmentVariables as unknown as JsonValue,
    };
    return { doc, root: publicationDisplayRoot(snapshotTree(v.snapshot)) };
  }

  async getAllUserPublishedDocs(userUid: string, args: OffsetPaginationArgs) {
    // 发布快照独立于源目录，读取列表不能删除历史或触发重新发布。
    const rows = await this.prisma.publishedDocs.findMany({
      where: { workspaceType: WorkspaceType.USER, creatorUid: userUid },
      skip: args.skip, take: args.take, orderBy: { createdOn: 'desc' },
    });
    return rows.map(row => this.cast(row));
  }

  // 集合入口只负责确定选区。发布、历史、通知与文档管理使用同一事务。
  async createPublishedDoc(args: CreatePublishedDocsArgs, user: User): Promise<E.Either<string, PublishedDocs>> {
    if (args.workspaceType !== WorkspaceType.USER || (args.workspaceID && args.workspaceID !== user.uid))
      return E.left(PUBLISHED_DOCS_INVALID_COLLECTION);
    try {
      const scope = await this.publicationScope(user.uid, args.collectionID);
      const requestIDs = publicationRequests(scope).map(({ id }) => id);
      if (!requestIDs.length) return E.left(PUBLISHED_DOCS_INVALID_COLLECTION);
      const saved = await this.savePublication(user.uid, {
        title: args.title.trim(), requestIDs, collectionID: args.collectionID, environmentID: args.environmentID,
      });
      return this.getPublishedDocByID(saved.id, user);
    } catch (error) {
      if (error instanceof NotFoundException) return E.left(PUBLISHED_DOCS_INVALID_COLLECTION);
      return E.left(PUBLISHED_DOCS_CREATION_FAILED);
    }
  }

  async updatePublishedDoc(id: string, args: UpdatePublishedDocsArgs, user: User): Promise<E.Either<string, PublishedDocs>> {
    try {
      const previous = await this.publicationDetails(user.uid, id);
      const requestIDs = previous.requests.map(item => item.id);
      if (!requestIDs.length) return E.left(PUBLISHED_DOCS_UPDATE_FAILED);
      // 更新不扩大选区，避免将目录中新建的未选接口直接公开。
      await this.savePublication(user.uid, {
        title: args.title?.trim() ?? previous.title,
        requestIDs,
        environmentID: args.environmentID === undefined ? previous.environmentID : args.environmentID,
        variableSettings: previous.variableSettings,
      }, id, true);
      return this.getPublishedDocByID(id, user);
    } catch (error) {
      if (error instanceof NotFoundException) return E.left(PUBLISHED_DOCS_NOT_FOUND);
      return E.left(PUBLISHED_DOCS_UPDATE_FAILED);
    }
  }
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
      const removed = await this.prisma.publishedDocs.delete({
        where: { id },
        select: { slug: true },
      });
      this.latestJSON.remove(removed.slug);
      return E.right(true);
    } catch (error) {
      console.error('Error deleting published document:', error);
      return E.left(PUBLISHED_DOCS_DELETION_FAILED);
    }
  }
}
