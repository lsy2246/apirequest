import { capacityLimit } from 'src/capacity/capacity.service';
import { requestPayload } from 'src/request-payload';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request } from 'express';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { retentionPolicy } from '@apirequest/data';
import { resolveExclusions, type PartialFiles } from './history-retention';

function bodyCleared(metadata: Prisma.JsonValue | null) {
  return (metadata as { bodyCleared?: boolean } | null)?.bodyCleared === true;
}

const day = 86_400_000;
const kinds = ['json', 'text', 'image', 'video', 'file'] as const;
type Kind = (typeof kinds)[number];
type ResultMetadata = {
  statusCode: number;
  statusText: string;
  duration: number;
  headers: { key: string; value: string }[];
  contentType: string;
};
type CleanupCriteria = {
  days: number;
  kind?: Kind;
  expected?: { count: number; bytes: string };
};
type PolicyInput = {
  autoCleanup: boolean;
  retentionDays: number;
  excludedRequestIds: string[];
};

function validDays(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= capacityLimit('historyRetentionDays')
  );
}

function mimeType(value: string | null | undefined) {
  const mime = value?.split(';', 1)[0]?.trim().toLowerCase();
  return mime && /^[\w.+-]+\/[\w.+-]+$/.test(mime)
    ? mime
    : 'application/octet-stream';
}

function responseKind(type: string): Kind {
  if (type === 'application/json' || type.endsWith('+json')) return 'json';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  return type.startsWith('text/') || type.endsWith('xml') ? 'text' : 'file';
}

function readMetadata(raw: Buffer): ResultMetadata & { requestId?: string } {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new BadRequestException('Invalid response metadata');
  }
  if (
    !value ||
    typeof value.statusCode !== 'number' ||
    !Number.isInteger(value.statusCode) ||
    typeof value.statusText !== 'string' ||
    typeof value.duration !== 'number' ||
    !Number.isFinite(value.duration) ||
    typeof value.contentType !== 'string' ||
    !Array.isArray(value.headers) ||
    !value.headers.every(
      (header) =>
        header &&
        typeof header.key === 'string' &&
        typeof header.value === 'string',
    ) ||
    (value.requestId !== undefined && typeof value.requestId !== 'string')
  ) {
    throw new BadRequestException('Invalid response metadata');
  }

  return {
    statusCode: value.statusCode,
    statusText: value.statusText,
    duration: value.duration,
    headers: value.headers.map(({ key, value }) => ({ key, value })),
    contentType: mimeType(value.contentType),
    requestId: value.requestId as string | undefined,
  };
}

@Injectable()
export class WorkbenchHistoryResultsService {
  private readonly logger = new Logger(WorkbenchHistoryResultsService.name);
  private readonly root: string;
  private readonly historyTable: Prisma.Sql;
  private readonly schema: Prisma.Sql;
  private readonly incoming = new Set<string>();
  private readonly writing = new Map<string,string>();

  isWriting(historyId:string) {
    return [...this.writing.values()].includes(historyId);
  }
  private maintenanceRunning = false;
  private nextOrphanScan = 0;
  private pendingRemoval?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.root =
      config.get<string>('WORKBENCH_HISTORY_RESULTS_DIR') ??
      join(homedir(), '.local', 'share', 'apirequest', 'history-results');
    const schema =
      new URL(config.getOrThrow<string>('DATABASE_URL')).searchParams.get(
        'schema',
      ) || 'public';
    // Prisma 模型查询会限定 schema，历史列表的原生 SQL 也使用同一命名空间。
    const identifier = `"${schema.replaceAll('"', '""')}"`;
    this.schema=Prisma.raw(`${identifier}.`);
    this.historyTable = Prisma.raw(`${identifier}."UserHistory"`);
  }

  private readonly policyFields = {
    uid: true,
    enabled: true,
    autoCleanup: true,
    retentionDays: true,
    excludedRequestIds: true,
    lastCleanupAt: true,
    lastAutoCleanupAt: true,
    lastCleanup: true,
  } as const;

  async policy(uid: string, db: Prisma.TransactionClient = this.prisma) {
    return (
      (await db.workbenchHistoryPolicy.findUnique({
        where: { uid },
        select: this.policyFields,
      })) ?? {
        uid,
        enabled: false,
        autoCleanup: false,
        retentionDays: 30,
        excludedRequestIds: [] as string[],
        lastCleanupAt: null,
        lastAutoCleanupAt: null,
        lastCleanup: null,
      }
    );
  }

  private async lockPolicy(db: Prisma.TransactionClient, uid: string) {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workbench-history:' + uid}))`;
  }

  private async unifiedRule(uid: string, db: Prisma.TransactionClient) {
    const row = await db.workbenchConfig.findFirst({ where: { id: 'retention:' + uid, ownerUid: uid, kind: 'retention' } });
    return row ? retentionPolicy.parse(JSON.parse(row.value)).history : undefined;
  }

  async setPolicy(uid: string, body: Partial<PolicyInput>) {
    if (
      !body ||
      (body.autoCleanup !== undefined &&
        typeof body.autoCleanup !== 'boolean') ||
      (body.retentionDays !== undefined && !validDays(body.retentionDays)) ||
      (body.excludedRequestIds !== undefined &&
        (!Array.isArray(body.excludedRequestIds) ||
          !body.excludedRequestIds.every(
            (id) => typeof id === 'string' && id.length > 0 && id.length <= 256,
          )))
    ) {
      throw new BadRequestException('Invalid history results policy');
    }
    const settings = {
      autoCleanup: body.autoCleanup,
      retentionDays: body.retentionDays,
      excludedRequestIds: body.excludedRequestIds && [
        ...new Set(body.excludedRequestIds),
      ],
    };
    return this.prisma.$transaction(async (db) => {
      await this.lockPolicy(db, uid);
      if ((await this.unifiedRule(uid, db))?.content)
        throw new ConflictException('请在记录清理中统一保存请求历史规则');
      return db.workbenchHistoryPolicy.upsert({
        where: { uid },
        create: { uid, ...settings },
        update: settings,
        select: this.policyFields,
      });
    });
  }

  private async history(uid: string, id: string) {
    const history = await this.prisma.userHistory.findUnique({
      where: { id, userUid: uid },
      include: { workbenchResult: { include: { attachments: true } } },
    });
    if (!history) throw new NotFoundException();
    return history;
  }

  async historyPage(uid: string, options: {
    beforeID?: string;
    beforeTime?: string;
    search?: string;
    starred: boolean;
  }) {
    const { beforeID, beforeTime } = options;
    const date = typeof beforeTime === 'string' ? new Date(beforeTime) : undefined;
    if (
      (beforeID === undefined) !== (beforeTime === undefined) ||
      (beforeTime !== undefined && typeof beforeTime !== 'string') ||
      (date && !Number.isFinite(date.getTime())) ||
      (beforeID !== undefined && (typeof beforeID !== 'string' || beforeID.length === 0 || beforeID.length > 128))
    ) throw new BadRequestException('Invalid history cursor');

    const search = typeof options.search === 'string'
      ? options.search.trim().toLowerCase()
      : '';
    const limit = capacityLimit('historyPageSize');
    const rows = await this.prisma.$queryRaw<{
      id: string;
      reqType: 'REST' | 'GQL';
      executedOn: Date;
      isStarred: boolean;
      endpoint: string;
      method: string;
      queryPreview: string;
      statusCode: string | null;
      duration: string | null;
    }[]>(Prisma.sql`
      WITH page AS MATERIALIZED (
        SELECT "id", "reqType", "executedOn", "isStarred", "request", "responseMetadata"
        FROM ${this.historyTable}
        WHERE "userUid" = ${uid}
          ${options.starred ? Prisma.sql`AND "isStarred"` : Prisma.empty}
          ${date ? Prisma.sql`AND ("executedOn", "id") < (${date}, ${beforeID})` : Prisma.empty}
          ${search ? Prisma.sql`AND position(${search} in lower("request"::text || ' ' || "responseMetadata"::text)) > 0` : Prisma.empty}
        ORDER BY "executedOn" DESC, "id" DESC
        LIMIT ${limit + 1}
      )
      SELECT "id", "reqType"::text AS "reqType", "executedOn", "isStarred",
        COALESCE("request"->>'endpoint', "request"->>'url', '') AS endpoint,
        COALESCE("request"->>'method', '') AS method,
        LEFT(COALESCE("request"->>'query', ''), 1000) AS "queryPreview",
        "responseMetadata"->>'statusCode' AS "statusCode",
        "responseMetadata"->>'duration' AS duration
      FROM page
      ORDER BY "executedOn" DESC, "id" DESC
    `);
    const entries = rows.slice(0, limit);
    const last = entries.at(-1);
    return {
      entries,
      next: rows.length > limit && last
        ? { id: last.id, executedAt: last.executedOn.getTime() }
        : null,
    };
  }

  async mcpEntries(uid: string, offset: number, limit: number, id?: string) {
    const rows = await this.prisma.userHistory.findMany({
      where: { userUid: uid, id },
      orderBy: [{ executedOn: 'desc' }, { id: 'desc' }],
      include: { workbenchResult: { include: { attachments: { orderBy: { id: 'asc' } } } } },
      skip: offset,
      take: limit + 1,
    });
    const items = [];
    for (const { workbenchResult: result, ...entry } of rows.slice(0, limit)) {
      const metadata = entry.responseMetadata as Partial<ResultMetadata>;
      const request = entry.request as { method?: string };
      const base = {
        ...entry,
        method: request?.method,
        statusCode: metadata?.statusCode,
        duration: metadata?.duration,
      };
      if (!result) {
        items.push({ ...base, workbenchResult: null });
        continue;
      }
      const content = (file: string) =>
        result.cleanedAt || result.filesRemoved
          ? undefined
          : readFile(join(this.root, result.id, file), 'base64');
      const attachments = await Promise.all(result.attachments.map(async file => ({
        ...file, size: file.size.toString(), base64: await content(file.id),
      })));
      items.push({
        ...base,
        workbenchResult: {
          ...result, size: result.size.toString(), attachments,
          bodyBase64: bodyCleared(result.metadata) ? undefined : await content('body'),
        },
      });
    }
    return { items, nextOffset: rows.length > limit ? offset + limit : null };
  }

  async historyEntry(uid: string, id: string) {
    const entry = await this.prisma.userHistory.findFirst({
      where: { id, userUid: uid },
      select: { id: true, reqType: true, executedOn: true, isStarred: true, request: true, responseMetadata: true },
    });
    if (!entry) throw new NotFoundException('History entry not found');
    return { ...entry, request: requestPayload(entry.request) };
  }

  async detail(uid: string, id: string) {
    const {
      workbenchResult: result,
      responseMetadata,
    } = await this.history(uid, id);
    const summary =
      responseMetadata &&
      typeof responseMetadata === 'object' &&
      !Array.isArray(responseMetadata)
        ? {
            statusCode: responseMetadata.statusCode,
            duration: responseMetadata.duration,
          }
        : undefined;
    if (result?.cleanedAt) return { state: 'cleaned', summary };
    if (!result) return { state: 'missing', summary };
    return {
      state: 'saved',
      kind: result.kind,
      size: result.size.toString(),
      metadata: result.metadata,
      bodyCleared: bodyCleared(result.metadata),
      canAttach: true,
      attachments: result.attachments.map(
        ({ id, name, contentType, size }) => ({
          id,
          name,
          contentType,
          size: size.toString(),
        }),
      ),
    };
  }

  async body(uid: string, historyId: string, attachmentId?: string) {
    const { workbenchResult: result } = await this.history(uid, historyId);
    if (!result || result.cleanedAt) throw new NotFoundException();
    if (attachmentId) {
      const attachment = result.attachments.find(
        ({ id }) => id === attachmentId,
      );
      if (!attachment) throw new NotFoundException();
      return {
        path: join(this.root, result.id, attachment.id),
        size: attachment.size,
        contentType: attachment.contentType,
        name: attachment.name,
      };
    }
    if (bodyCleared(result.metadata)) throw new NotFoundException();
    const { contentType } = result.metadata as ResultMetadata;
    const extension =
      contentType.split('/')[1]?.replace(/[^a-z\d]/gi, '') || 'bin';
    return {
      path: join(this.root, result.id, 'body'),
      size: result.size,
      contentType,
      name: `response.${extension}`,
    };
  }

  async save(uid: string, historyId: string, request: Request) {
    if (!request.is('application/octet-stream'))
      throw new BadRequestException();
    return this.saveStream(uid, historyId, request);
  }

  async saveStream(uid: string, historyId: string, source: AsyncIterable<Uint8Array | string>) {
    const history = await this.history(uid, historyId);
    if (history.workbenchResult)
      throw new ConflictException('Result already exists');
    const id = randomUUID();
    const directory = join(this.root, id);
    this.incoming.add(id);
    this.writing.set(id,historyId);

    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      let metadata: ReturnType<typeof readMetadata> | undefined;
      let prefix = Buffer.alloc(0);
      let size = 0n;
      // 首行是 JSON 元数据，其余字节按原样写入文件，避免整段响应在服务端内存中复制。
      async function* content() {
        for await (const chunk of source) {
          let data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (!metadata) {
            const newline = data.indexOf(10);
            const prefixEnd = newline === -1 ? data.length : newline;
            if (prefix.length + prefixEnd > capacityLimit('historyMetadataKiB') * 1024) {
              throw new BadRequestException('Response metadata is too large');
            }
            prefix = Buffer.concat([prefix, data.subarray(0, prefixEnd)]);
            if (newline === -1) continue;
            metadata = readMetadata(prefix);
            data = data.subarray(newline + 1);
          }
          size += BigInt(data.length);
          yield data;
        }
      }
      await pipeline(
        Readable.from(content()),
        createWriteStream(join(directory, 'body'), {
          flags: 'wx',
          mode: 0o600,
        }),
      );
      if (!metadata) throw new BadRequestException('Missing response metadata');
      const { requestId, ...response } = metadata as ReturnType<
        typeof readMetadata
      >;
      await this.prisma.$transaction(async (db) => {
        await this.lockPolicy(db, uid);
        await db.workbenchHistoryResult.create({
          data: {
            id,
            historyId,
            requestId,
            metadata: response,
            size,
            kind: responseKind(response.contentType),
          },
        });
      });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    } finally {
      this.incoming.delete(id);
      this.writing.delete(id);
    }
    return { saved: true };
  }

  async attach(uid: string, historyId: string, input: unknown) {
    const history = await this.history(uid, historyId);
    const result = history.workbenchResult;
    if (!result || result.cleanedAt) throw new NotFoundException();
    let target: URL;
    try {
      if (typeof input !== 'string') throw new Error();
      target = new URL(input);
    } catch {
      throw new BadRequestException('Invalid file URL');
    }
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      target.username ||
      target.password
    ) {
      throw new BadRequestException('Invalid file URL');
    }
    const id = randomUUID();
    const temporary = join(this.root, `upload-${id}`);
    const path = join(this.root, result.id, id);
    this.incoming.add(`upload-${id}`);
    this.writing.set(id,historyId);
    try {
      // 仅处理用户显式保存的链接。请求不携带工作台 Cookie 或接口认证头。
      const response = await fetch(target, {
        signal: AbortSignal.timeout(capacityLimit('historyDownloadMs')),
      });
      if (!response.ok || !response.body)
        throw new BadRequestException('Could not fetch the file');
      await pipeline(
        response.body,
        createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
      );
      const { size } = await stat(temporary, { bigint: true });
      const name = target.pathname.split('/').at(-1) || 'attachment';
      const contentType = mimeType(response.headers.get('content-type'));
      await this.prisma.$transaction(async (db) => {
        await this.lockPolicy(db, uid);
        const current = await db.workbenchHistoryResult.findUnique({
          where: { id: result.id, historyId, cleanedAt: null },
        });
        if (!current) throw new NotFoundException();
        await rename(temporary, path);
        await db.workbenchHistoryAttachment.create({
          data: { id, resultId: result.id, name, contentType, size },
        });
      });
      return { saved: true };
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    } finally {
      this.incoming.delete(`upload-${id}`);
      this.writing.delete(id);
      await rm(temporary, { force: true });
    }
  }

  async cleanup(
    uid: string,
    input: CleanupCriteria,
    preview: boolean,

  ) {
    if (
      !input ||
      !validDays(input.days) ||
      (input.kind !== undefined && !kinds.includes(input.kind))
    ) {
      throw new BadRequestException('Invalid history cleanup criteria');
    }
    const report = await this.prisma.$transaction(async (db) => {
      await this.lockPolicy(db, uid);
      const policy = await this.policy(uid, db);
      // MCP 的按天手动清理也必须遵守同一目录排除规则。
      const rule = await this.unifiedRule(uid,db);
      const exclude = rule?.exclusions
        ? await resolveExclusions(db, uid, this.schema, rule.exclusions)
        : policy.excludedRequestIds;
      const protectedRows = exclude.length ? await db.$queryRaw<{id:string}[]>(Prisma.sql`
        SELECT id FROM ${this.historyTable} WHERE "userUid"=${uid}
        AND ARRAY[request->>'id',request->>'_ref_id']::text[] && ${exclude}::text[]
      `) : [];
      const now = new Date();
      const before = new Date(now.getTime() - input.days * day);
      const where: Prisma.WorkbenchHistoryResultWhereInput = {
        history: { userUid: uid, isStarred: false, id:{notIn:[...this.writing.values(),...protectedRows.map(r=>r.id)]} },
        cleanedAt: null,
        savedAt: { lt: before },
        ...(input.kind ? { kind: input.kind } : {}),
        OR: [
          { requestId: null },
          { requestId: { notIn: exclude } },
        ],
      };
      const bodies = await db.workbenchHistoryResult.aggregate({
        where,
        _sum: { size: true },
        _count: true,
      });
      const attachments = await db.workbenchHistoryAttachment.aggregate({
        where: { result: where },
        _sum: { size: true },
      });

      const result = {
        count: bodies._count,
        bytes: ((bodies._sum.size ?? 0n) + (attachments._sum.size ?? 0n)).toString(),
      };
      if (preview) return result;
      if (
        (input.expected?.count !== result.count ||
          input.expected?.bytes !== result.bytes)
      ) {
        throw new ConflictException('History cleanup preview has changed');
      }
      await db.workbenchHistoryResult.updateMany({
        where,
        data: { cleanedAt: now, metadata: Prisma.DbNull, size: 0n },
      });
      const report = {
        lastCleanupAt: now,
        lastCleanup: result,
      };
      await db.workbenchHistoryPolicy.upsert({
        where: { uid },
        create: { uid, ...report },
        update: report,
      });
      return result;
    });
    if (!preview && report) await this.reapDeletedHistory();
    return report;
  }

  // 事务提交后只删除已解绑的文件，失败的文件交由孤儿扫描重试。
  async removePartialFiles(files: PartialFiles) {
    for (const {resultId, file} of files) {
      if (!/^[0-9a-f-]{36}$/.test(resultId) || (file !== 'body' && !/^[0-9a-f-]{36}$/.test(file))) continue;
      await rm(join(this.root,resultId,file),{force:true}).catch(() =>
        this.logger.warn('History result file removal will be retried')
      );
    }
  }

  reapDeletedHistory() {
    this.pendingRemoval ??= this.removeDeletedFiles()
      .catch(() =>
        this.logger.warn('History result file removal will be retried'),
      )
      .finally(() => {
        this.pendingRemoval = undefined;
      });
    return this.pendingRemoval;
  }

  private async removeDeletedFiles() {
    let after: string | undefined;
    for (;;) {
      const rows = await this.prisma.workbenchHistoryResult.findMany({
        where: {
          ...(after ? { id: { gt: after } } : {}),
          OR: [
            { historyId: null },
            { cleanedAt: { not: null }, filesRemoved: false },
          ],
        },
        select: { id: true, historyId: true },
        orderBy: { id: 'asc' },
        take: 100,
      });
      if (!rows.length) return;
      for (const row of rows) {
        try {
          await rm(join(this.root, row.id), { recursive: true, force: true });
          if (row.historyId === null) {
            await this.prisma.workbenchHistoryResult.deleteMany({
              where: { id: row.id, historyId: null },
            });
          } else {
            await this.prisma.workbenchHistoryAttachment.deleteMany({
              where: { resultId: row.id },
            });
            await this.prisma.workbenchHistoryResult.updateMany({
              where: { id: row.id },
              data: { filesRemoved: true },
            });
          }
        } catch {
          this.logger.warn('History result file removal will be retried');
        }
      }
      after = rows.at(-1)!.id;
    }
  }

  @Cron('0 * * * * *')
  async maintenance() {
    if (this.maintenanceRunning) return;
    this.maintenanceRunning = true;
    try {
      // 过期策略统一由 RetentionService 执行，此处只回收已提交清理的物理文件。
      await this.reapDeletedHistory();

      if (Date.now() < this.nextOrphanScan) return;
      // 重启后收回写盘后还未完成数据库登记的文件。
      const paths = await readdir(this.root, { withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of paths) {
        if (
          !/^(?:upload-)?[0-9a-f-]{36}$/.test(entry.name) ||
          this.incoming.has(entry.name)
        )
          continue;
        const path = join(this.root, entry.name);
        const info = await stat(path).catch(() => null);
        if (!info || Date.now() - info.mtimeMs < day) continue;
        const result = entry.isDirectory()
          ? await this.prisma.workbenchHistoryResult.findUnique({
              where: { id: entry.name },
              select: { metadata:true, attachments: { select: { id: true } } },
            })
          : null;
        if (result) {
          if (bodyCleared(result.metadata)) await rm(join(path,'body'),{force:true});
          const referenced = new Set(result.attachments.map(({ id }) => id));
          for (const file of await readdir(path)) {
            if (!/^[0-9a-f-]{36}$/.test(file) || referenced.has(file)) continue;
            const filePath = join(path, file);
            const attachment = await stat(filePath).catch(() => null);
            if (attachment && Date.now() - attachment.mtimeMs >= day) {
              await rm(filePath, { force: true });
            }
          }
          continue;
        }
        await rm(path, { recursive: true, force: true });
      }
      this.nextOrphanScan = Date.now() + day;
    } catch {
      this.logger.warn('History results maintenance did not complete');
    } finally {
      this.maintenanceRunning = false;
    }
  }
}
