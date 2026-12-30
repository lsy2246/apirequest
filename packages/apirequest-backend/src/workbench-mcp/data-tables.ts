import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { queryRows, loadDependencies } from './table-queries';
import { MiB, readLimits, saveLimits, storageError } from './table-limits';
import { dataLimits, tableCommand } from '@apirequest/data';
import { PrismaService } from 'src/prisma/prisma.service';

type Snapshot = {
  meta: any;
  recordMiB: number;
  sweep?: boolean;
  changes: any[];
  legacyCount: number;
  restoreChange?: any;
  restoreVersion?: number;
  rows: any[];
  keys?: any[];
  dirty: Set<string>;
  files: any[];
  schema: boolean;
  deleted?: boolean;
  uploads: any[];
};
const readOps = ['find', 'findOne', 'count', 'get'];
const writes = [
  'insert',
  'insertMany',
  'update',
  'upsert',
  'increment',
  'delete',
];
const fileInfo = {
  id: true,
  name: true,
  mime: true,
  created: true,
  retained: true,
};
const tableInfo = { id: true, code: true, version: true, meta: true };
const metadata = (t: any) => ({
  ...t.meta,
  id: t.id,
  version: t.version,
  // 旧字段按文件展示，历史中的附件引用保持不变。
  fields: t.meta.fields.map((f) =>
    f.type === 'files' ? { ...f, type: 'file' } : f,
  ),
});
const conflict = () => new ConflictException('数据版本冲突，请刷新后再试');

// 沙盒运行期间只保留短期快照。校验响应后才开始写事务，按固定表序锁定全部读依赖。
export class TableSession {
  private states = new Map<string, Snapshot>();
  private calls = 0;
  private limits?: typeof dataLimits;
  private uploaded = 0;
  private bytes = 0;
  private now = Date.now();
  private failed = false;
  constructor(
    private prisma: PrismaService,
    private owner: string,
    private source: string,
  ) {}
  async run(c: any) {
    try {
      const admin = this.source === 'owner';
      this.limits ??= (await readLimits(this.prisma, this.owner)).values;
      const limits = this.limits;
      if (
        !c ||
        typeof c.table !== 'string' ||
        typeof c.op !== 'string' ||
        (!admin && ++this.calls > limits.scriptCalls)
      )
        throw new BadRequestException('无效的数据操作或超过调用限制');
      if (
        !admin &&
        ![...readOps, ...writes, 'download', 'upload'].includes(c.op)
      )
        throw new ForbiddenException();
      let s = this.states.get(c.table);
      if (!s) {
        const head = await this.prisma.dataTable.findUnique({
          where: { owner_code: { owner: this.owner, code: c.table } },
          select: { ...tableInfo, changes: true },
        });
        // 宿主绑定工作区，脚本只允许记录和附件操作，MCP 仍由入口校验作用域和审批。
        if (!head) throw new ForbiddenException('数据表不存在或未授权');
        s = {
          meta: metadata(head),
          recordMiB: limits.recordMiB,
          changes: head.changes as any[],
          legacyCount: (head.changes as any[]).length,
          rows: [],
          files: [],
          uploads: [],
          dirty: new Set(),
          schema: false,
        };
        this.states.set(c.table, s);
      }
      // 幂等键可能携带原始请求内容。普通查询和更新无需加载或回写整份键列表。
      if (
        !s.keys &&
        ((c.op === 'insert' && c.idempotencyKey != null) ||
          c.op === 'delete' ||
          c.op === 'expire')
      ) {
        const saved = await this.prisma.dataTable.findUnique({
          where: { id: s.meta.id, version: s.meta.version },
          select: { keys: true },
        });
        if (!saved) throw conflict();
        s.keys = saved.keys as any[];
      }
      if (admin && c.op === 'restore') {
        if (typeof c.change !== 'string') throw new BadRequestException();
        const tableId = s.meta.id;
        const saved = await this.prisma.dataChange.findUnique({
          where: { tableId_changeId: { tableId, changeId: c.change } },
          select: { rowId: true, value: true },
        });
        s.restoreChange = saved?.value;
        // 已删除的行也要从最后一次写入继续编号，不复用已失效的版本。
        if (saved?.rowId) {
          const latest = await this.prisma.dataChange.findFirst({
            where: { tableId, rowId: saved.rowId },
            orderBy: { seq: 'desc' },
            select: { value: true },
          });
          s.restoreVersion = (latest?.value as any)?.version;
        }
      }
      if (admin && c.op === 'drop') {
        if (s.meta.version !== c.ifVersion || s.meta.id !== c.id)
          throw conflict();
        s.deleted = true;
        return { deleted: true };
      }
      if (admin && c.op === 'files') {
        const ids = Array.isArray(c.ids) ? c.ids : undefined;
        return this.prisma.dataFile.findMany({
          where: { tableId: s.meta.id, ...(ids ? { id: { in: ids } } : {}) },
          select: fileInfo,
        });
      }
      if (c.op === 'upload') {
        if (
          typeof c.base64 !== 'string' ||
          c.base64.length > Math.ceil((limits.fileMiB * MiB) / 3) * 4 ||
          !c.name ||
          typeof c.name !== 'string' ||
          c.name.length > 200 ||
          typeof c.mime !== 'string' ||
          c.mime.length > 100
        )
          throw new BadRequestException('文件信息无效');
        const bytes = Buffer.from(c.base64, 'base64');
        if (
          bytes.length > limits.fileMiB * MiB ||
          bytes.toString('base64') !== c.base64
        )
          throw new BadRequestException(
            '文件无效或超过 ' + limits.fileMiB + ' MiB',
          );
        const file = { id: randomUUID(), name: c.name, mime: c.mime };
        if (
          !admin &&
          (this.uploaded += bytes.length) > limits.scriptUploadMiB * MiB
        )
          throw new BadRequestException('超出脚本累计上传上限');
        s.files.push({ ...file, created: new Date(this.now) });
        s.uploads.push({ ...file, bytes, tableId: s.meta.id });
        return file;
      }
      if (c.op === 'download') {
        if (typeof c.id !== 'string') throw new BadRequestException();
        let file = s.uploads.find((f) => f.id === c.id);
        if (!file) {
          // 先检查剩余额度，避免脚本请求超大附件时先把整份内容读进内存。
          const remaining = admin
            ? Number.MAX_SAFE_INTEGER
            : Math.min(
                limits.fileMiB * MiB,
                limits.scriptReadMiB * MiB - this.bytes,
              );
          [file] = await this.prisma.$queryRaw<
            any[]
          >`SELECT name,mime,CASE WHEN octet_length(bytes)<=${remaining} THEN bytes END AS bytes FROM "DataFile" WHERE id=${c.id} AND "tableId"=${s.meta.id}`;
          if (file && !file.bytes)
            throw new BadRequestException('超出脚本文件读取上限');
        }
        if (!file) throw new NotFoundException();
        if (
          !admin &&
          (this.bytes += file.bytes.length) > limits.scriptReadMiB * MiB
        )
          throw new BadRequestException('超出脚本文件读取上限');
        return {
          name: file.name,
          mime: file.mime,
          base64: Buffer.from(file.bytes).toString('base64'),
        };
      }
      if (
        admin &&
        c.op === 'insertMany' &&
        Buffer.byteLength(JSON.stringify(c.items ?? [])) >
          limits.importMiB * MiB
      )
        throw new BadRequestException('导入文件超过上限');
      if (c.op === 'create') throw new BadRequestException();
      if (c.op === 'schema') s.schema = true;
      let result: any;
      if (['find', 'findOne', 'count'].includes(c.op)) {
        result = await queryRows(this.prisma, s, c, this.now);
      } else {
        if (c.op === 'expire') s.sweep = true;
        await loadDependencies(this.prisma, s, c, this.source, this.now);
        // 查询当前命令需要验证的附件，避免读取同表全部文件及无关二进制内容。
        const fileFields =
          (c.op === 'schema' ? c.meta?.fields : s.meta.fields)?.filter(
            (f) => f.type === 'file',
          ) ?? [];
        if (fileFields.length) {
          const refs = new Set<string>();
          for (const r of [
            ...s.rows,
            ...(Array.isArray(c.items) ? c.items : [c.data]),
            s.restoreChange?.before,
          ]) {
            for (const f of fileFields) {
              const v = r?.[f.name] ?? f.default;
              for (const id of Array.isArray(v) ? v : [v])
                if (typeof id === 'string') refs.add(id);
            }
          }
          for (const f of s.files) refs.delete(f.id);
          if (refs.size)
            s.files.push(
              ...(await this.prisma.dataFile.findMany({
                where: { tableId: s.meta.id, id: { in: [...refs] } },
                select: fileInfo,
              })),
            );
        }
        result = tableCommand(s, c, this.now, randomUUID, this.source);
      }
      if (
        !admin &&
        (this.bytes += Buffer.byteLength(JSON.stringify(result))) >
          limits.scriptReadMiB * MiB
      )
        throw new BadRequestException('数据结果过大，请缩小范围');
      return result;
    } catch (error) {
      this.failed = true;
      if (error instanceof Error && error.message.includes('冲突'))
        throw conflict();
      if (error instanceof Error && error.constructor === Error)
        throw new BadRequestException(error.message);
      throw error;
    }
  }
  async commit(mock?: { id: string; version: string }) {
    if (this.failed)
      throw new BadRequestException('数据操作失败，已撤销本次写入');
    const states = [...this.states.values()].sort((a, b) =>
      a.meta.id.localeCompare(b.meta.id),
    );
    if (!states.length) return;
    await this.prisma
      .$transaction(async (tx) => {
        if (mock) {
          const live = await tx.$queryRaw<
            any[]
          >`SELECT id FROM "MockServer" WHERE id=${mock.id} AND "workspaceID"=${this.owner} AND "configVersion"=${mock.version}::uuid AND "isActive" AND "deletedAt" IS NULL FOR SHARE`;
          if (!live.length) throw conflict();
        }
        for (const s of states) {
          const { id, version, ...meta } = s.meta;
          const [current] = await tx.$queryRaw<
            any[]
          >`SELECT version FROM "DataTable" WHERE id=${id} AND owner=${this.owner} FOR UPDATE`;
          if (current?.version !== version) throw conflict();
          if (s.deleted) {
            await tx.dataTable.delete({ where: { id } });
            continue;
          }
          const used = new Set<string>();
          // 历史和当前记录共用附件。仅清理任务允许回收，不能从局部快照推断引用已消失。
          const keep = (row: any) => {
            if (row)
              for (const value of Object.values(row)) {
                if (typeof value === 'string') used.add(value);
                if (Array.isArray(value))
                  for (const v of value) if (typeof v === 'string') used.add(v);
              }
          };
          for (const c of s.changes) {
            keep(c.before);
            keep(c.after);
          }
          const retained = [...used].filter((v) => /^[a-f0-9-]{36}$/i.test(v));
          if (!s.dirty.size && !s.schema && !s.uploads.length && !s.sweep)
            continue;
          if (s.uploads.length)
            await tx.dataFile.createMany({ data: s.uploads });
          // 历史和旧版内嵌记录同事务转存，按最早到最新追加。只标记实际被历史引用的附件。
          for (let i = 0; i < retained.length; i += 4000)
            await tx.dataFile.updateMany({
              where: { tableId: id, id: { in: retained.slice(i, i + 4000) } },
              data: { retained: true },
            });
          if (s.sweep) {
            const cutoff = new Date(
              Math.max(
                -8640000000000000,
                this.now - this.limits.unusedHours * 3600000,
              ),
            );
            const deleted =
              await tx.$executeRaw`DELETE FROM "DataFile" f WHERE f."tableId"=${id} AND NOT f.retained AND f.created<${cutoff}
            AND NOT EXISTS(SELECT 1 FROM "DataRow" r WHERE r."tableId"=f."tableId" AND strpos(r.value::text,f.id)>0)`;
            if (!deleted && !s.dirty.size) continue;
          }
          const archive = s.changes.slice().reverse();
          for (let i = 0; i < archive.length; i += 250) {
            await tx.dataChange.createMany({
              data: archive.slice(i, i + 250).map((value) => ({
                tableId: id,
                changeId: value.id,
                rowId: value.rowId ?? null,
                value,
              })),
            });
          }
          if (s.dirty.size) {
            const data = s.rows
              .filter((r) => s.dirty.has(r.id))
              .map((value) => ({
                tableId: id,
                id: value.id,
                value,
                expires: value.expiresAt ? new Date(value.expiresAt) : null,
              }));
            // 常规编辑直接按主键更新。批量新增跳过无意义的预删除，混合命令按最终状态提交。
            if (s.dirty.size === 1 && data.length === 1) {
              const row = data[0];
              await tx.dataRow.upsert({
                where: { tableId_id: { tableId: id, id: row.id } },
                create: row,
                update: { value: row.value, expires: row.expires },
              });
            } else {
              const newIds = new Set(
                archive
                  .slice(s.legacyCount)
                  .filter((v) => v.action === 'insert' && !v.before)
                  .map((v) => v.rowId),
              );
              const ids = [...s.dirty].filter((rowId) => !newIds.has(rowId));
              for (let i = 0; i < ids.length; i += 4000) {
                await tx.dataRow.deleteMany({
                  where: { tableId: id, id: { in: ids.slice(i, i + 4000) } },
                });
              }
              for (let i = 0; i < data.length; i += 500)
                await tx.dataRow.createMany({ data: data.slice(i, i + 500) });
            }
          }
          await tx.dataTable.update({
            where: { id },
            data: {
              meta,
              ...(s.keys ? { keys: s.keys } : {}),
              changes: [],
              version: { increment: 1 },
            },
          });
        }
      })
      .catch(storageError);
  }
}
@Injectable()
export class DataTables {
  constructor(private prisma: PrismaService) {}
  async handle(owner: string, c: any) {
    if (!c || typeof c.op !== 'string') throw new BadRequestException();
    if (c.op === 'limits') return readLimits(this.prisma, owner);
    if (c.op === 'saveLimits') return saveLimits(this.prisma, owner, c);
    if (c.op === 'history') {
      const { table, offset = 0, limit } = c;
      if (
        typeof table !== 'string' ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        (limit !== undefined &&
          (!Number.isSafeInteger(limit) || limit < 1 || limit > 500))
      )
        throw new BadRequestException('历史分页无效');
      // 在同一快照读取两种存储，避免并发写入首次转存旧历史时出现重复或缺页。
      return this.prisma.$transaction(
        async (tx) => {
          const head = await tx.dataTable.findUnique({
            where: { owner_code: { owner, code: table } },
            select: { id: true, changes: true },
          });
          if (!head) throw new NotFoundException();
          const legacy = head.changes as any[];
          if (legacy.length)
            return legacy.slice(offset, offset + (limit ?? 50));
          const page = await tx.dataChange.findMany({
            where: { tableId: head.id },
            orderBy: { seq: 'desc' },
            skip: offset,
            take: limit ?? 50,
            select: { value: true },
          });
          return page.map((item) => item.value);
        },
        { isolationLevel: 'RepeatableRead' },
      );
    }
    if (c.op === 'tables') {
      const tables = await this.prisma.dataTable.findMany({
        where: { owner },
        select: {
          ...tableInfo,
          _count: { select: { rows: true, files: true } },
        },
      });
      return tables.map((t) => ({ ...metadata(t), counts: t._count }));
    }
    if (c.op === 'catalog' || c.op === 'folder') {
      const id = 'data-folders:' + owner;
      return this.prisma.$transaction(async (tx) => {
        // 文件夹改名和子表归属一起提交，避免并发脚本覆盖移动结果。
        if (c.op === 'folder') {
          await tx.$queryRaw`SELECT uid FROM "User" WHERE uid=${owner} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM "DataTable" WHERE owner=${owner} ORDER BY id FOR UPDATE`;
        }
        const config = await tx.workbenchConfig.findUnique({ where: { id } });
        const items = await tx.dataTable.findMany({
          where: { owner },
          select: {
            ...tableInfo,
            _count: { select: { rows: true, files: true } },
          },
        });
        const tables = items.map((t) => ({ ...metadata(t), counts: t._count }));
        const state = { tables, folders: JSON.parse(config?.value ?? '[]') };
        let result: any;
        try {
          result = tableCommand(state, c, Date.now(), randomUUID);
        } catch (e) {
          throw new BadRequestException(e.message);
        }
        if (c.op === 'catalog')
          return {
            ...result,
            limits: (await readLimits(tx as PrismaService, owner)).values,
          };
        const value = JSON.stringify(result.folders);
        await tx.workbenchConfig.upsert({
          where: { id },
          create: { id, ownerUid: owner, kind: 'data-folders', value },
          update: { value, revision: { increment: 1 } },
        });
        for (const move of result.moved) {
          const t = items.find((t) => t.code === move.code)!;
          await tx.dataTable.update({
            where: { id: t.id },
            data: {
              meta: { ...(t.meta as object), folder: move.folder },
              version: { increment: 1 },
            },
          });
        }
        return result.folders;
      });
    }
    if (c.op === 'usage') {
      const [info] = await this.prisma.$queryRaw<
        any[]
      >`SELECT COALESCE(sum(octet_length(f.bytes)),0)::float8 AS bytes FROM "DataFile" f JOIN "DataTable" t ON t.id=f."tableId" WHERE t.owner=${owner} AND t.code=${c.table}`;
      return info;
    }
    if (c.op === 'create') {
      const meta: any = {};
      try {
        tableCommand({ meta, rows: [] }, c, Date.now(), randomUUID);
      } catch (e) {
        throw new BadRequestException(e.message);
      }
      try {
        return metadata(
          await this.prisma.dataTable.create({
            data: { id: randomUUID(), owner, code: meta.code, meta },
          }),
        );
      } catch (e) {
        if (e.code === 'P2002') throw new ConflictException('表代码已存在');
        throw e;
      }
    }
    const session = new TableSession(this.prisma, owner, 'owner');
    const results = [];
    if (c.op === 'batch') {
      if (!Array.isArray(c.items)) throw new BadRequestException();
      for (const cmd of c.items) {
        if (!writes.includes(cmd.op)) throw new BadRequestException();
        results.push(await session.run({ ...cmd, table: c.table }));
      }
    } else results.push(await session.run(c));
    await session.commit();
    return c.op === 'batch' ? results : results[0];
  }
  private lastSweep = new Map<string, number>();
  @Cron('17 * * * * *', { waitForCompletion: true })
  async expire() {
    const owners = await this.prisma.dataTable.findMany({
      select: { owner: true },
      distinct: ['owner'],
    });
    for (const { owner } of owners) {
      const { values } = await readLimits(this.prisma, owner);
      const now = Date.now();
      if (
        now - (this.lastSweep.get(owner) ?? 0) <
        values.cleanupMinutes * 60000 - 1000
      )
        continue;
      this.lastSweep.set(owner, now);
      const tables = await this.prisma.dataTable.findMany({
        where: {
          owner,
          OR: [
            { rows: { some: { expires: { lte: new Date(now) } } } },
            {
              files: {
                some: {
                  retained: false,
                  created: {
                    lt: new Date(
                      Math.max(
                        -8640000000000000,
                        now - values.unusedHours * 3600000,
                      ),
                    ),
                  },
                },
              },
            },
          ],
        },
        select: { code: true },
      });
      for (const t of tables) {
        try {
          await this.handle(owner, { table: t.code, op: 'expire' });
        } catch (e) {
          Logger.warn('数据表清理延后 ' + e.name, 'DataTables');
        }
      }
    }
  }
}

export function scriptTables(
  prisma: PrismaService,
  owner: string,
  caller: 'workspace' | 'automation',
) {
  const active = new Map<string, TableSession>();
  return async ({ key, raw, finish }) => {
    if (typeof finish === 'boolean') {
      const session = active.get(key);
      active.delete(key);
      if (finish) await session?.commit();
      return true;
    }
    if (!active.has(key))
      active.set(key, new TableSession(prisma, owner, 'request:' + caller));
    return active.get(key).run(JSON.parse(raw));
  };
}
