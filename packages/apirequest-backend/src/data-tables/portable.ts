import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { tableOptions, tableEntry, planTable } from '@apirequest/data';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { readLimits, saveLimits, MiB } from './limits';

type Db = Prisma.TransactionClient;
async function parts(db: Db, tableId: string, options: any) {
  const result: any = {};
  if (options.rows)
    result.rows = (
      await db.dataRow.findMany({
        where: { tableId },
        select: { value: true },
        orderBy: { id: 'asc' },
      })
    ).map((r) => r.value);
  if (options.history)
    result.history = (
      await db.dataChange.findMany({
        where: { tableId },
        select: { value: true },
        orderBy: { seq: 'asc' },
      })
    ).map((r) => r.value);
  if (options.files)
    result.files = (
      await db.dataFile.findMany({
        where: { tableId },
        select: { id: true, name: true, mime: true, bytes: true },
        orderBy: { id: 'asc' },
      })
    ).map(({ bytes, ...file }) => ({
      ...file,
      base64: Buffer.from(bytes).toString('base64'),
    }));
  return result;
}
export async function exportTables(
  db: PrismaService,
  owner: string,
  opts?: unknown,
) {
  const options = tableOptions(opts);
  return db.$transaction(
    async (tx) => {
      const folders = await tx.workbenchConfig.findUnique({
        where: { id: 'data-folders:' + owner },
      });
      const catalog: any = { folders: JSON.parse(folders?.value ?? '[]') };
      if (options.settings)
        catalog.settings = (
          await readLimits(tx as PrismaService, owner)
        ).values;
      const entries = [tableEntry({}, catalog)];
      for (const t of await tx.dataTable.findMany({
        where: { owner },
        orderBy: { code: 'asc' },
      }))
        entries.push(tableEntry(t.meta, await parts(tx, t.id, options)));
      return entries;
    },
    { isolationLevel: 'RepeatableRead', timeout: 120000 },
  );
}

export async function importTables(tx: Db, owner: string, entries: any[]) {
  if (!entries.length) return;
  const limits = await readLimits(tx as PrismaService, owner);
  if (
    Buffer.byteLength(JSON.stringify(entries)) >
    limits.values.importMiB * MiB
  )
    throw new BadRequestException('数据表导入超过上限');
  await tx.$queryRaw`SELECT uid FROM "User" WHERE uid=${owner} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "DataTable" WHERE owner=${owner} ORDER BY id FOR UPDATE`;
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.id)) throw new BadRequestException('重复的数据表');
    seen.add(entry.id);
    const data = entry.data;
    if (entry.id === 'table:@catalog') {
      const id = 'data-folders:' + owner;
      const saved = await tx.workbenchConfig.findUnique({ where: { id } });
      if (
        !Array.isArray(data.folders) ||
        data.folders.some(
          (p) =>
            typeof p !== 'string' ||
            p
              .split('/')
              .some(
                (x) => !x.trim() || x !== x.trim() || ['.', '..'].includes(x),
              ),
        )
      )
        throw new BadRequestException('无效的数据表目录');
      const value = JSON.stringify([
        ...new Set([...JSON.parse(saved?.value ?? '[]'), ...data.folders]),
      ]);
      await tx.workbenchConfig.upsert({
        where: { id },
        create: { id, kind: 'data-folders', ownerUid: owner, value },
        update: { value, revision: { increment: 1 } },
      });
      if (data.settings)
        await saveLimits(tx as PrismaService, owner, {
          values: data.settings,
          revision: limits.revision,
        });
      continue;
    }
    const code = data.meta?.code;
    if (typeof code !== 'string') throw new BadRequestException('无效表代码');
    const old = await tx.dataTable.findUnique({
      where: { owner_code: { owner, code } },
      include: {
        _count: { select: { rows: true, history: true, files: true } },
      },
    });
    const tableId = old?.id ?? randomUUID();
    const existing = old
      ? await parts(tx, tableId, {
          rows: data.rows?.length,
          files: data.files?.length,
          history: data.history?.length,
        })
      : {};
    const index = (rows: any[] = []) => new Map(rows.map((r) => [r.id, r]));
    const current = old
      ? {
          meta: old.meta,
          populated: old._count.rows + old._count.history,
          rows: index(existing.rows),
          files: index(existing.files),
          history: index(existing.history),
        }
      : undefined;
    if (current && !existing.files && old._count.files)
      current.files = index(
        await tx.dataFile.findMany({
          where: { tableId },
          select: { id: true },
        }),
      );
    let plan;
    try {
      plan = planTable(entry, current, limits.values, Date.now(), randomUUID);
    } catch (e) {
      throw new BadRequestException(e.message);
    }
    const { meta, rows, files, history } = plan;
    if (!old)
      await tx.dataTable.create({ data: { id: tableId, code, meta, owner } });
    else
      await tx.dataTable.update({
        where: { id: tableId },
        data: {
          meta,
          version: { increment: 1 },
          schemaVersion: { increment: 1 },
        },
      });
    for (const f of files) {
      const bytes = Buffer.from(f.base64, 'base64');
      if (
        bytes.toString('base64') !== f.base64 ||
        bytes.length > limits.values.fileMiB * MiB
      )
        throw new BadRequestException('文件无效或过大');
      await tx.dataFile.create({
        data: { tableId, id: f.id, name: f.name, mime: f.mime, bytes },
      });
    }
    for (let i = 0; i < rows.length; i += 500)
      await tx.dataRow.createMany({
        data: rows
          .slice(i, i + 500)
          .map((value) => ({
            tableId,
            id: value.id,
            value,
            expires: value.expiresAt ? new Date(value.expiresAt) : null,
          })),
      });
    for (let i = 0; i < history.length; i += 250)
      await tx.dataChange.createMany({
        data: history
          .slice(i, i + 250)
          .map((value) => ({
            tableId,
            changeId: value.id,
            rowId: value.rowId,
            value,
          })),
      });
  }
}
