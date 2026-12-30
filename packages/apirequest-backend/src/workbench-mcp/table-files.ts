import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import { PrismaService } from 'src/prisma/prisma.service';
import { MiB, readLimits, storageError } from './table-limits';

export async function uploadAttachment(
  db: PrismaService,
  owner: string,
  code: string,
  req: Request,
) {
  const name = req.query.name,
    mime = req.query.mime ?? '';
  if (
    typeof name !== 'string' ||
    !name ||
    name.length > 200 ||
    typeof mime !== 'string' ||
    mime.length > 100 ||
    !req.is('application/octet-stream')
  )
    throw new BadRequestException('文件信息无效');
  const table = await db.dataTable.findUnique({
    where: { owner_code: { owner, code } },
    select: { id: true },
  });
  if (!table) throw new NotFoundException();
  const limit = (await readLimits(db, owner)).values.fileMiB * MiB;
  if (Number(req.headers['content-length']) > limit)
    throw new PayloadTooLargeException('文件超过上传上限');
  const id = randomUUID();
  // 数据库在本次事务内顺序合并二进制块，避免整个文件在 Node 中进行 Base64 编解码。
  // 只有上传结束才锁定表，连接中断或超限时临时分块随事务一起回滚。
  return db
    .$transaction(
      async (tx) => {
        await tx.$executeRaw`CREATE TEMP TABLE apr_attachment_parts (seq integer, part bytea) ON COMMIT DROP`;
        let size = 0,
          index = 0,
          length = 0;
        const chunks: Buffer[] = [];
        async function flush() {
          const block = Buffer.concat(chunks, length);
          chunks.length = 0;
          length = 0;
          await tx.$executeRaw`INSERT INTO pg_temp.apr_attachment_parts VALUES (${index++},${block})`;
        }
        for await (const chunk of req) {
          size += chunk.length;
          if (size > limit)
            throw new PayloadTooLargeException('文件超过上传上限');
          chunks.push(chunk);
          length += chunk.length;
          if (length >= 2 * MiB) await flush();
        }
        if (length || !index) await flush();
        await tx.dataTable.update({
          where: { id: table.id, owner },
          data: { version: { increment: 1 } },
        });
        await tx.$executeRaw`INSERT INTO "DataFile" ("tableId",id,name,mime,bytes)
      SELECT ${table.id},${id},${name},${mime},string_agg(part,''::bytea ORDER BY seq) FROM pg_temp.apr_attachment_parts`;
        return { id, name, mime };
      },
      { timeout: 120000 },
    )
    .catch(storageError);
}

export async function streamAttachment(
  db: PrismaService,
  owner: string,
  code: string,
  id: string,
  res: Response,
) {
  const [file] = await db.$queryRaw<
    any[]
  >`SELECT f."tableId",octet_length(f.bytes) AS size FROM "DataFile" f JOIN "DataTable" t ON t.id=f."tableId" WHERE t.owner=${owner} AND t.code=${code} AND f.id=${id}`;
  if (!file) throw new NotFoundException();
  res.set({
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(file.size),
    'Cache-Control': 'no-store',
    'Content-Disposition': 'attachment',
  });
  async function* blocks() {
    for (let start = 1; start <= file.size; start += 2 * MiB) {
      const [row] = await db.$queryRaw<
        any[]
      >`SELECT substring(bytes FROM ${start}::int FOR 2097152) AS part FROM "DataFile" WHERE "tableId"=${file.tableId} AND id=${id}`;
      if (!row) throw new NotFoundException();
      yield Buffer.from(row.part);
    }
  }
  await pipeline(Readable.from(blocks()), res);
}
