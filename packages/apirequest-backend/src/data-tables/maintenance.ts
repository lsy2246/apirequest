import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { tablePolicy, tableCutoff } from '@apirequest/data';
import { readLimits, storageError } from './limits';

const { sql } = Prisma;
type Db = Prisma.TransactionClient;
export async function policy(db: Db, owner: string) {
  const record = await db.workbenchConfig.findUnique({
    where: { id: 'data-retention:' + owner },
  });
  return {
    revision: record?.revision ?? 0,
    values: tablePolicy(record ? JSON.parse(record.value) : null),
  };
}
export async function savePolicy(db: Db, owner: string, c: any) {
  const id = 'data-retention:' + owner;
  if (!c.values || !Number.isSafeInteger(c.revision) || c.revision < 0)
    throw new BadRequestException();
  let values;
  try {
    values = tablePolicy(c.values);
  } catch (e) {
    throw new BadRequestException(e.message);
  }
  const value = JSON.stringify(values);
  try {
    const saved =
      c.revision === 0
        ? await db.workbenchConfig.create({
            data: { id, kind: 'data-retention', ownerUid: owner, value },
          })
        : await db.workbenchConfig.update({
            where: { id, ownerUid: owner, revision: c.revision },
            data: { value, revision: { increment: 1 } },
          });
    return { revision: saved.revision, values };
  } catch (e) {
    if (['P2002', 'P2025'].includes(e.code))
      throw new ConflictException('清理设置已变更，请重新加载');
    throw e;
  }
}

// 保留当前行、字段默认值和任一可恢复版本使用的附件。
function used(id: string) {
  return sql`SELECT v FROM "DataRow" r, LATERAL jsonb_each_text(r.value) AS x(k,v) WHERE r."tableId"=${id}
 UNION SELECT v FROM "DataChange" h, LATERAL jsonb_each_text(nullif(h.value->'before','null'::jsonb)) AS x(k,v) WHERE h."tableId"=${id}
 UNION SELECT v FROM "DataChange" h, LATERAL jsonb_each_text(nullif(h.value->'after','null'::jsonb)) AS x(k,v) WHERE h."tableId"=${id}
 UNION SELECT f->>'default' FROM "DataTable" t,LATERAL jsonb_array_elements(t.meta->'fields') f WHERE t.id=${id}`;
}
export async function usage(db: Db, owner: string, code: string) {
  const table = await db.dataTable.findUnique({
    where: { owner_code: { owner, code } },
    select: { id: true },
  });
  if (!table) throw new NotFoundException();
  const { id } = table;
  const [info] = await db.$queryRaw<any[]>`SELECT * FROM
 (SELECT count(*) FILTER (WHERE expires IS NULL OR expires>now())::float8 AS rows,
 count(*) FILTER (WHERE expires<=now())::float8 AS expired,coalesce(sum(octet_length(value::text)),0)::float8 AS "rowBytes" FROM "DataRow" WHERE "tableId"=${id}) r,
 (SELECT count(*)::float8 AS history,coalesce(sum(octet_length(value::text)),0)::float8 AS "historyBytes" FROM "DataChange" WHERE "tableId"=${id}) h,
 (SELECT count(*)::float8 AS files,coalesce(sum(octet_length(bytes)),0)::float8 AS bytes FROM "DataFile" WHERE "tableId"=${id}) f`;
  const [orphans] = info.files
    ? await db.$queryRaw<any[]>(sql`WITH refs AS MATERIALIZED (${used(id)})
 SELECT count(*)::float8 AS unused,coalesce(sum(octet_length(bytes)),0)::float8 AS "unusedBytes" FROM "DataFile" f
 WHERE "tableId"=${id} AND NOT EXISTS(SELECT 1 FROM refs WHERE v=f.id)`)
    : [{ unused: 0, unusedBytes: 0 }];
  return {
    ...info,
    ...orphans,
    totalBytes: info.rowBytes + info.historyBytes + info.bytes,
  };
}
async function prune(tx: Db, owner: string, table: any, c: any, now: number) {
  const { revision, values } = await policy(tx, owner);
  const auto = c.op === 'expire';
  const at = c.op === 'cleanup' ? c.preview?.at : now;
  if (!Number.isSafeInteger(at) || at < 0 || at > now)
    throw new BadRequestException('请重新预览');
  const { id, version } = table;
  const cut = tableCutoff(values, id, at, auto);
  if (!cut) {
    if (auto) return 0;
    throw new BadRequestException('已排除此表');
  }
  const ranked = sql`WITH ranked AS (
 SELECT seq,value->>'time' AS stamp,octet_length(value::text) AS size,row_number() OVER w AS pos,
 sum(octet_length(value::text)) OVER w AS total FROM "DataChange" WHERE "tableId"=${id} WINDOW w AS (ORDER BY seq DESC)
 ), victims AS(SELECT seq,size FROM ranked WHERE stamp<${cut.date} OR (${cut.count}>0 AND pos>${cut.count}) OR (${cut.bytes}>0 AND total>${cut.bytes})) `;
  if (auto)
    return tx.$executeRaw(
      sql`${ranked} DELETE FROM "DataChange" USING victims v WHERE "DataChange".seq=v.seq`,
    );
  const [summary] = await tx.$queryRaw<any[]>(
    sql`${ranked} SELECT count(*)::float8 AS count, coalesce(sum(size),0)::float8 AS bytes FROM victims`,
  );
  const preview = { ...summary, id, version, at, revision };
  if (c.op === 'cleanupPreview') return preview;
  if (Object.keys(preview).some((k) => preview[k] !== c.preview[k]))
    throw new ConflictException('数据已变更，请重新预览');
  if (summary.count)
    await tx.$executeRaw(
      sql`${ranked} DELETE FROM "DataChange" USING victims v WHERE "DataChange".seq=v.seq`,
    );
  return summary.count;
}
export async function maintain(db: PrismaService, owner: string, c: any) {
  return db
    .$transaction(
      async (tx) => {
        const [table] = await tx.$queryRaw<
          any[]
        >`SELECT id,version,meta FROM "DataTable" WHERE owner=${owner} AND code=${c.table} FOR UPDATE`;
        if (!table) throw new NotFoundException();
        const { id } = table,
          now = Date.now();
        if (c.op === 'clear' && (c.id !== id || c.ifVersion !== table.version))
          throw new ConflictException('版本冲突');
        if (c.op === 'cleanupPreview') return prune(tx, owner, table, c, now);
        let changed = 0,
          count = 0;
        if (c.op === 'clear' || c.op === 'expire') {
          const condition =
            c.op === 'expire'
              ? sql` AND expires<=${new Date(now)}`
              : Prisma.empty;
          // 历史和删除由一个数据库语句完成。大表清空不把快照传回应用。
          count = await tx.$executeRaw(sql`WITH removed AS (
 DELETE FROM "DataRow" WHERE "tableId"=${id}${condition} RETURNING id,value
 ), keys AS (DELETE FROM "DataKey" k USING removed r WHERE k."tableId"=${id} AND k."rowId"=r.id),
 archived AS MATERIALIZED (SELECT id,value,gen_random_uuid()::text AS change FROM removed)
 INSERT INTO "DataChange"("tableId","changeId","rowId",value)
 SELECT ${id},change,id,jsonb_build_object('id',change,'rowId',id,'source','owner','action',${c.op}::text,
 'version',(value->>'version')::bigint+1,'time',${new Date(now).toISOString()}::text,'before',value,'after',NULL,
 'changed',ARRAY(SELECT k FROM unnest(${table.meta.fields.map((f) => f.name)}::text[]) k WHERE value ? k))
 FROM archived`);
          changed += count;
        }
        if (c.op !== 'clear') changed += await prune(tx, owner, table, c, now);
        if (c.op === 'expire') {
          const { values } = await readLimits(tx as PrismaService, owner);
          const cutoff = new Date(
            Math.max(0, now - values.unusedHours * 3600000),
          );
          changed +=
            await tx.$executeRaw(sql`WITH refs AS MATERIALIZED (${used(id)}) DELETE FROM "DataFile" f WHERE "tableId"=${id} AND created<${cutoff}
 AND NOT EXISTS(SELECT 1 FROM refs WHERE v=f.id)`);
        }
        if (changed)
          await tx.dataTable.update({
            where: { id },
            data: { version: { increment: 1 } },
          });
        return c.op === 'cleanup' ? changed : count;
      },
      { timeout: 120000 },
    )
    .catch(storageError);
}
