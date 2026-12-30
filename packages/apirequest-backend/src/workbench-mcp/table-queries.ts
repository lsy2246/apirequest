import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { tableCommand } from '@apirequest/data';
import { randomUUID } from 'node:crypto';

const { sql, join, empty } = Prisma;
const operators = { gt: sql`>`, gte: sql`>=`, lt: sql`<`, lte: sql`<=` };
const json = (v: any) => sql`${JSON.stringify(v)}::jsonb`;

// 复用共享引擎校验字段、运算符和分页。列名也作为绑定参数传入，不拼接脚本输入。
export async function queryRows(
  db: PrismaService,
  s: any,
  c: any,
  now: number,
) {
  tableCommand({ ...s, rows: [] }, c, now, randomUUID);
  const {
    where = {},
    search = '',
    sort = 'createdAt',
    desc = true,
    offset = 0,
    limit = 50,
    select,
  } = c;
  const tests: Prisma.Sql[] = [];
  for (const [name, w] of Object.entries(where)) {
    const field = sql`(value -> ${name}::text)`;
    if (w === null || typeof w !== 'object' || Array.isArray(w)) {
      tests.push(sql`${field} = ${json(w)}`);
      continue;
    }
    for (const [op, v] of Object.entries(w)) {
      if (op === 'in') {
        tests.push(
          Array.isArray(v) && v.length
            ? sql`${field} IN (SELECT jsonb_array_elements(${json(v)}))`
            : sql`FALSE`,
        );
      } else {
        tests.push(
          sql`(jsonb_typeof(${field})=jsonb_typeof(${json(v)}) AND ${field} ${operators[op]} ${json(v)})`,
        );
      }
    }
  }
  if (search)
    tests.push(sql`strpos(lower(value::text),lower(${search}::text))>0`);
  // 用会话内的新版本覆盖库中已改动的行，脚本在提交前也能读到自己的写入。
  const pending = s.rows.filter((r) => s.dirty.has(r.id));
  const overlay = s.dirty.size
    ? sql` AND id <> ALL(${[...s.dirty]}::text[])
    UNION ALL SELECT jsonb_array_elements(${json(pending)})`
    : empty;
  const source = sql`WITH visible AS (
    SELECT value FROM "DataRow" WHERE "tableId"=${s.meta.id} AND (expires IS NULL OR expires>${new Date(now)}) ${overlay}
  ), matched AS NOT MATERIALIZED (SELECT value FROM visible ${tests.length ? sql`WHERE ${join(tests, ' AND ')}` : empty})`;
  if (c.op === 'count') {
    const [r] = await db.$queryRaw<any[]>(
      sql`${source} SELECT count(*)::float8 AS total FROM matched`,
    );
    return r.total;
  }
  const direction = desc ? sql`DESC` : sql`ASC`;
  const column = sql`value -> ${sort}::text`;
  const order = sql`ORDER BY NULLIF(${column},'null'::jsonb) ${direction} ${desc ? sql`NULLS LAST` : sql`NULLS FIRST`}, value->>'id' ${direction}`;
  const projection = select
    ? sql`(SELECT COALESCE(jsonb_object_agg(key,element),'{}'::jsonb)
    FROM jsonb_each(value) AS p(key,element) WHERE key=ANY(${select}::text[]))`
    : sql`value`;
  const page = sql`SELECT ${projection} AS item FROM matched ${order} LIMIT ${c.op === 'findOne' ? 1 : limit} OFFSET ${offset}`;
  if (c.op === 'findOne')
    return (await db.$queryRaw<any[]>(sql`${source} ${page}`))[0]?.item ?? null;
  const rows = await db.$queryRaw<any[]>(
    sql`${source} SELECT n.total,p.item FROM (SELECT count(*)::float8 AS total FROM matched) n LEFT JOIN (${page}) p ON true`,
  );
  return {
    total: rows[0].total,
    items: rows.filter((r) => r.item != null).map((r) => r.item),
  };
}

// 普通写入只读取目标行、唯一键冲突和关联依赖。表级变更仍需检查全部现有值。
export async function loadDependencies(
  db: PrismaService,
  s: any,
  c: any,
  source: string,
  now: number,
) {
  const id = s.meta.id;
  const fields = s.meta.fields;
  const tests: Prisma.Sql[] = [];
  const ids = new Set<string>();
  const add = (v: any) => {
    if (typeof v === 'string') ids.add(v);
  };
  const prior = s.restoreChange?.before;
  add(c.id);
  if (c.op === 'restore') add(prior?.id);
  if (c.op === 'insert' && c.idempotencyKey != null)
    for (const k of s.keys)
      if (k.source === source && k.key === c.idempotencyKey) add(k.id);
  const items =
    c.op === 'insertMany' && Array.isArray(c.items)
      ? c.items
      : [c.op === 'restore' ? prior : c.data];
  const full = ['clear', 'schema'].includes(c.op);
  if (c.op === 'expire') tests.push(sql`expires <= ${new Date(now)}`);
  for (const f of fields) {
    if (f.type === 'relation' && c.op === 'delete')
      tests.push(sql`value->>${f.name}::text=${c.id}`);
    if (f.unique && c.op !== 'get') {
      const values = items
        .map((v) => v?.[f.name] ?? f.default)
        .filter((x) => x != null);
      if (values.length)
        tests.push(
          sql`value->${f.name}::text IN (SELECT jsonb_array_elements(${json(values)}))`,
        );
    }
    if (f.type === 'relation')
      for (const v of items) add(v?.[f.name] ?? f.default);
  }
  if (ids.size) tests.push(sql`id=ANY(${[...ids]}::text[])`);
  const loaded = new Set(s.rows.map((r) => r.id));
  async function fetchRows(condition: Prisma.Sql) {
    const rows = await db.$queryRaw<any[]>(
      sql`SELECT value FROM "DataRow" WHERE "tableId"=${id} AND (${condition})`,
    );
    for (const { value } of rows)
      if (!loaded.has(value.id) && !s.dirty.has(value.id)) {
        s.rows.push(value);
        loaded.add(value.id);
      }
  }
  if (full || tests.length)
    await fetchRows(full ? sql`TRUE` : join(tests, ' OR '));
  if (['update', 'increment', 'upsert', 'restore'].includes(c.op)) {
    for (const f of fields)
      if (f.type === 'relation') for (const r of s.rows) add(r[f.name]);
    if (
      c.op === 'increment' &&
      fields.some((f) => f.unique && f.name === c.field) &&
      Number.isSafeInteger(c.by)
    ) {
      const target = s.rows.find((r) => r.id === c.id);
      if (target)
        await fetchRows(
          sql`value->${c.field}::text=${json((target[c.field] ?? 0) + c.by)}`,
        );
    }
    const refs = [...ids].filter((i) => !loaded.has(i) && !s.dirty.has(i));
    if (refs.length) await fetchRows(sql`id=ANY(${refs}::text[])`);
  }
}
