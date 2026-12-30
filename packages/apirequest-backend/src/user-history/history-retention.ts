import {
  historyDefaults,
  retentionDefault,
  type HistoryContent,
  type HistoryExclusions,
  type RetentionPolicy,
  type RetentionRule,
} from '@apirequest/data';
import { Prisma } from 'src/generated/prisma/client';

// 升级时只读合并。旧天数存在历史策略表中，条数和容量在工作区配置中。
// 两个生效范围不能无损折叠时，须由用户重新确认，不自动扩大清理对象。
export function historyRule(
  rules: RetentionPolicy,
  policy: {
    autoCleanup: boolean;
    retentionDays: number;
    excludedRequestIds: string[];
  },
) {
  const full = rules.history ?? retentionDefault('history');
  if (full.content) return { rule: full, conflict: false };
  const partial = rules.responses?.enabled
    ? rules.responses
    : retentionDefault('responses');
  const response = policy.autoCleanup
    ? { ...partial, enabled: true, days: policy.retentionDays }
    : partial;
  const useResponse = !full.enabled && response.enabled;
  const conflict =
    full.enabled &&
    response.enabled &&
    (['days', 'count', 'maxMiB', 'targetMiB'] as const).some(
      (key) => full[key] !== response[key],
    );
  const rule: RetentionRule = {
    ...(useResponse ? response : full),
    enabled: !conflict && (full.enabled || response.enabled),
    content: historyDefaults(!useResponse),
    exclusions: { ids: policy.excludedRequestIds, folders: [], except: [] },
  };
  return { rule, conflict };
}

// 目录按稳定 ID 递归解析，每批重新读取。接口的数据库 ID 与引用 ID 均可命中历史记录。
export async function resolveExclusions(
  db: Prisma.TransactionClient,
  uid: string,
  schema: Prisma.Sql,
  selection: HistoryExclusions,
) {
  const result = new Set(selection.ids);
  if (!selection.folders.length) return [...result];
  const rows = await db.$queryRaw<
    { id: string; ref: string | null }[]
  >(Prisma.sql`
    WITH RECURSIVE folders AS (
      SELECT id FROM ${schema}"UserCollection" WHERE "userUid"=${uid} AND id=ANY(${selection.folders}::text[])
      UNION SELECT c.id FROM ${schema}"UserCollection" c JOIN folders f ON c."parentID"=f.id WHERE c."userUid"=${uid} AND NOT (c.id=ANY(${selection.blocked ?? []}::text[]))
    )
    SELECT q.id,coalesce(s."refID",q.request->>'_ref_id') AS ref FROM ${schema}"UserRequest" q
    JOIN folders f ON q."collectionID"=f.id
    LEFT JOIN ${schema}"UserRequestSummary" s ON s.id=q.id AND s."userUid"=q."userUid" AND s."updatedOn"=q."updatedOn"
    WHERE q."userUid"=${uid}`);
  const except = new Set(selection.except);
  for (const { id, ref } of rows) {
    if (except.has(id) || (ref && except.has(ref))) continue;
    result.add(id);
    if (ref) result.add(ref);
  }
  return [...result];
}

export type PartialFiles = { resultId: string; file: string }[];
// 在历史写锁内只改数据库。只有事务提交后才允许回收文件，回滚必须能完整读取原结果。
export async function clearResponseParts(
  db: Prisma.TransactionClient,
  uid: string,
  ids: string[],
  content: HistoryContent,
  schema: Prisma.Sql,
): Promise<PartialFiles> {
  const where = {
    historyId: { in: ids },
    history: { userUid: uid, isStarred: false },
    cleanedAt: null,
  };
  const files: PartialFiles = [];
  const complete: string[] = [];
  const bodies: string[] = [];
  const attachments: string[] = [];
  const results = await db.workbenchHistoryResult.findMany({
    where,
    select: { id: true, metadata: true, attachments: { select: { id: true } } },
  });
  for (const row of results) {
    const hasBody = !(row.metadata as { bodyCleared?: boolean } | null)
      ?.bodyCleared;
    if (
      (content.body || !hasBody) &&
      (content.attachments || !row.attachments.length)
    ) {
      complete.push(row.id);
    } else if (content.body) {
      bodies.push(row.id);
      files.push({ resultId: row.id, file: 'body' });
    } else {
      attachments.push(row.id);
      for (const file of row.attachments)
        files.push({ resultId: row.id, file: file.id });
    }
  }
  if (complete.length)
    await db.workbenchHistoryResult.updateMany({
      where: { ...where, id: { in: complete } },
      data: { metadata: Prisma.DbNull, size: 0n, cleanedAt: new Date() },
    });
  if (bodies.length)
    await db.$executeRaw(Prisma.sql`
    UPDATE ${schema}"WorkbenchHistoryResult" SET size=0, metadata=coalesce(metadata,'{}'::jsonb) || '{"bodyCleared":true}'::jsonb
    WHERE id=ANY(${bodies}::text[])`);
  if (attachments.length)
    await db.workbenchHistoryAttachment.deleteMany({
      where: { resultId: { in: attachments } },
    });
  return files;
}
