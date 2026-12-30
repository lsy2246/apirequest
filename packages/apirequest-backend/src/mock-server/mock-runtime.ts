import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { PreparedMock, Progress, RuleSet } from './mock-engine';

type Tx = Prisma.TransactionClient;
export const runtimeSelect = {
  kind: true,
  key: true,
  hits: true,
  state: true,
} as const;
type Row = { kind: string; key: string; hits: bigint; state: string | null };
export const hash = (key: string) => createHash('sha256').update(key).digest('hex');

export function progress(rows: Row[]): Progress {
  const hits = Object.create(null),
    states = Object.create(null);
  for (const row of rows) {
    if (row.kind === 'state') states[row.key] = row.state;
    // 内部共享行不计入用户命中统计，也不把 JSON 传给场景列表。
    else if (!row.key.startsWith('@shared:')) hits[row.key] = Number(row.hits);
  }
  return { hits, states };
}
export function withProgress(config: unknown, rows: Row[]): RuleSet {
  return { ...(config as RuleSet), ...progress(rows) };
}

export async function clearProgress(tx: Tx, id: string, ruleID?: string) {
  if (!ruleID)
    return tx.mockRuntime.deleteMany({ where: { mockServerID: id } });
  return tx.mockRuntime.deleteMany({
    where: {
      mockServerID: id,
      kind: 'hit',
      OR: [{ key: ruleID }, { key: { startsWith: ruleID + '|' } }],
    },
  });
}

export async function snapshot(db: Tx, id: string, keys: Set<string>) {
  if (!keys.size) return progress([]);
  const hits: string[] = [],
    states: string[] = [];
  for (const key of keys) {
    const target = key.startsWith('hit:') ? hits : states;
    target.push(hash(key.slice(key.indexOf(':') + 1)));
  }
  const rows = await db.$queryRaw<Row[]>`
    SELECT kind,key,hits,state FROM "MockRuntime"
    WHERE "mockServerID"=${id} AND (
      (kind='hit' AND "keyHash" = ANY(${hits}::text[])) OR
      (kind='state' AND "keyHash" = ANY(${states}::text[]))
    )`;
  return progress(rows);
}

type Ticket = {
  key: string;
  resolve: (n: number | null) => void;
  reject: (e: unknown) => void;
};
// Coalesce concurrent hits before returning an ordinal to each caller. No
// delayed increments can resurrect counters after a completed reset or move.
export class HitAllocator {
  private batches = new Map<string, Ticket[]>();
  constructor(private readonly db: PrismaService) {}
  allocate(id: string, version: string, key: string) {
    return new Promise<number | null>((resolve, reject) => {
      const group = id + ':' + version;
      const batch = this.batches.get(group) ?? [];
      if (!batch.length) {
        this.batches.set(group, batch);
        setImmediate(() => {
          this.batches.delete(group);
          void this.flush(id, version, batch).catch((e) =>
            batch.forEach((t) => t.reject(e)),
          );
        });
      }
      batch.push({ key, resolve, reject });
    });
  }
  private async flush(id: string, version: string, batch: Ticket[]) {
    const counts = new Map<string, number>();
    for (const { key } of batch) counts.set(key, (counts.get(key) ?? 0) + 1);
    const input = [...counts].map(([key, n]) => ({
      key,
      n,
      digest: hash(key),
    }));
    // Shared configuration lock only conflicts with management operations.
    // Sort all upserts identically to avoid multi-key batch deadlocks.
    const rows = await this.db.$queryRaw<{ key: string; hits: bigint }[]>`
      WITH live AS (
        SELECT id FROM "MockServer" WHERE id=${id} AND "configVersion"=${version}::uuid
          AND "isActive" AND "deletedAt" IS NULL FOR SHARE
      )
      INSERT INTO "MockRuntime" ("mockServerID",kind,"keyHash",key,hits)
      SELECT live.id,'hit',d.digest,d.key,d.n FROM live CROSS JOIN
        jsonb_to_recordset(${JSON.stringify(input)}::jsonb) d(key text,n bigint,digest text)
      ORDER BY d.digest
      ON CONFLICT ("mockServerID",kind,"keyHash") DO UPDATE
        SET hits="MockRuntime".hits + EXCLUDED.hits
      RETURNING key,hits`;
    const next = new Map(
      rows.map((row) => [row.key, Number(row.hits) - counts.get(row.key)!]),
    );
    for (const { key, resolve } of batch) {
      if (!next.has(key)) {
        resolve(null);
        continue;
      }
      const n = next.get(key)! + 1;
      next.set(key, n);
      resolve(n);
    }
  }
}

export async function advanceShared(
  db: PrismaService,
  id: string,
  version: string,
  prepared: PreparedMock,
  timing: Record<string, number>,
  render: (selected: ReturnType<PreparedMock['select']>) => void,
) {
  const locks = new Set<string>();
  const keys = new Set(prepared.diagnosticKeys);
  for (const { rule, sequential, hitKey, stateKey } of prepared.candidates) {
    if (sequential) locks.add('hit:' + hitKey);
    if (rule.scenario) locks.add('state:' + stateKey);
  }
  for (const key of locks) keys.add(key);
  const names = [...locks].map((k) => JSON.stringify([id, k]));
  const start = performance.now();
  const result = await db.$transaction(
    async (tx) => {
      const began = performance.now();
      timing.acquireMs = began - start;
      // Serialize only actual dependencies, including absent keys and shared
      // scenarios. Acquire locks in the same order across all workers.
      const [live] = await tx.$queryRaw<{ id: string }[]>`
      WITH live AS (
        SELECT id FROM "MockServer" WHERE id=${id} AND "configVersion"=${version}::uuid
          AND "isActive" AND "deletedAt" IS NULL FOR SHARE
      )
      SELECT live.id, count(*)::int FROM live CROSS JOIN LATERAL (
        SELECT pg_advisory_xact_lock(k) FROM (
          SELECT DISTINCT hashtextextended(name,0) k FROM unnest(${names}::text[]) name
          WHERE live.id IS NOT NULL ORDER BY k
        ) sorted
      ) held GROUP BY live.id`;
      timing.lockQueryMs = performance.now() - began;
      if (!live) return null;
      // READ COMMITTED takes a fresh snapshot *after* waiting for the locks.
      const before = await snapshot(tx, id, keys);
      const selected = prepared.select(before);
      if (selected) {
        render(selected);
        const data = [
          {
            kind: 'hit',
            key: selected.hitKey,
            digest: hash(selected.hitKey),
            hits: 1,
            state: null,
          },
        ];
        if (selected.rule.scenario?.nextState)
          data.push({
            kind: 'state',
            key: selected.stateKey,
            digest: hash(selected.stateKey),
            hits: 0,
            state: selected.rule.scenario.nextState,
          });
        // 命中行还可保存脚本资源。普通计数只累加 hits，不能用空值覆盖前一次写入。
        const rows = await tx.$queryRaw<Row[]>`
        INSERT INTO "MockRuntime" ("mockServerID",kind,"keyHash",key,hits,state)
        SELECT ${id},kind,digest,key,hits,state FROM jsonb_to_recordset(${JSON.stringify(data)}::jsonb)
          AS d(kind text,digest text,key text,hits bigint,state text)
        ON CONFLICT ("mockServerID",kind,"keyHash") DO UPDATE
          SET hits="MockRuntime".hits+EXCLUDED.hits,state=COALESCE(EXCLUDED.state,"MockRuntime".state)
        RETURNING kind,key,state,hits`;
        selected.hit = Number(rows.find((r) => r.kind === 'hit')!.hits);
      }
      return { selected, before };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
  timing.transactionMs = performance.now() - start - timing.acquireMs;
  return result;
}
