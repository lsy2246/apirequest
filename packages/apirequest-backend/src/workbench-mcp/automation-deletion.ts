import { automationSelection } from './automation-selection';
import { ConflictException } from '@nestjs/common';
import {
  emptyAutomationPlan,
  removeAutomationReferences,
  type AutomationDeletion,
  type AutomationDeletionImpact,
  type AutomationDeletionTarget,
  type AutomationTarget,
} from '@apirequest/data';
import type { Prisma } from 'src/generated/prisma/client';
import { decrypt, encrypt } from 'src/utils';
import { workbenchEvents } from '../workbench-events';

type Tx = Prisma.TransactionClient;
type Target =
  | AutomationDeletionTarget
  | { kind: 'cases'; requestID: string; keep: Set<string> };

// Serialize changes to the owner's plan selections, including new plans which
// cannot be protected by checking the revision of an existing row.
export async function lockSelections(tx: Tx, owner: string) {
  await tx.$queryRaw`SELECT "uid" FROM "User" WHERE "uid" = ${owner} FOR UPDATE`;
}

export function publishDeletion(owner: string) {
  workbenchEvents.publish(owner, 'plans');
  workbenchEvents.publish(owner, 'automation');
  workbenchEvents.publish(owner, 'request-cases');
}

export async function automationDeletion(
  tx: Tx,
  ownerUid: string,
  target: Target,
  apply: boolean,
): Promise<AutomationDeletionImpact> {
  const impact = { cases: 0, plans: 0, schedules: 0 };
  if (apply) await lockSelections(tx, ownerUid);
  const deletion: AutomationDeletion = {
    collections: new Set(),
    requests: new Map(),
  };
  if (target.kind === 'collection') {
    const subtree = await tx.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE subtree AS (
        SELECT id FROM "UserCollection" WHERE "userUid"=${ownerUid} AND id=${target.id}
        UNION
        SELECT c.id FROM "UserCollection" c JOIN subtree s ON c."parentID"=s.id
        WHERE c."userUid"=${ownerUid}
      ) SELECT id FROM subtree`;
    for (const { id } of subtree) deletion.collections.add(id);
    if (!subtree.length) return impact;
  }
  const rows = await tx.userRequest.findMany({
    where: {
      userUid: ownerUid,
      ...(target.kind === 'collection'
        ? { collectionID: { in: [...deletion.collections] } }
        : {
            id:
              target.kind === 'case' || target.kind === 'cases'
                ? target.requestID
                : target.id,
          }),
    },
    select: { id: true, workbenchCases: { select: { summary: true } } },
  });
  for (const { id, workbenchCases } of rows) {
    const ids = ((workbenchCases?.summary ?? []) as { id: string }[]).map(
      (entry) => entry.id,
    );
    if (target.kind === 'case' || target.kind === 'cases') {
      const retain = (key: string) =>
        target.kind === 'case' ? key !== target.id : target.keep.has(key);
      const removed = ids.filter((key) => !retain(key));
      if (!removed.length) continue;
      deletion.requests.set(id, { removed, remaining: ids.filter(retain) });
      impact.cases += removed.length;
    } else {
      deletion.requests.set(id, { removed: ids });
      impact.cases += ids.length;
    }
  }
  if (!deletion.requests.size && !deletion.collections.size) return impact;
  const plans = await tx.workbenchConfig.findMany({
    where: { ownerUid, kind: 'automation' },
    select: { id: true, value: true, revision: true },
    orderBy: { id: 'asc' },
  });
  const changes = new Map<string, AutomationTarget>();
  const parents = new Set<string>();
  const empty: string[] = [];
  let resolve: Awaited<ReturnType<typeof automationSelection>> | undefined;
  for (const row of plans) {
    const plan: AutomationTarget = JSON.parse(decrypt(row.value));
    if (plan.config?.followSelection) {
      resolve ??= await automationSelection(tx, ownerUid);
      plan.config = resolve(plan.config);
    }
    const updated = removeAutomationReferences(plan, deletion);
    if (!updated) continue;
    const first = updated.config?.selectedRequestIDs?.[0] ?? updated.requestID;
    if (first) parents.add(first);
    changes.set(row.id, updated);
    if (emptyAutomationPlan(updated)) empty.push(row.id + ':schedule');
  }
  impact.plans = changes.size;
  const schedules = empty.length
    ? await tx.workbenchConfig.findMany({
        where: { ownerUid, kind: 'automation_schedule', id: { in: empty } },
        select: { id: true, value: true, revision: true },
      })
    : [];
  const update = async (
    row: { id: string; revision: number },
    kind: string,
    data: unknown,
  ) => {
    const { count } = await tx.workbenchConfig.updateMany({
      where: { ownerUid, kind, id: row.id, revision: row.revision },
      data: {
        value: encrypt(JSON.stringify(data)),
        revision: { increment: 1 },
      },
    });
    if (count !== 1)
      throw new ConflictException('Automation changed; retry deletion');
  };
  if (apply && changes.size) {
    const current = parents.size
      ? await tx.userRequest.findMany({
          where: { userUid: ownerUid, id: { in: [...parents] } },
          select: { id: true, collectionID: true },
        })
      : [];
    const byID = new Map(current.map((row) => [row.id, row.collectionID]));
    for (const row of plans) {
      const plan = changes.get(row.id);
      if (!plan) continue;
      const first = plan.config?.selectedRequestIDs?.[0] ?? plan.requestID;
      if (first) plan.collectionID = byID.get(first) ?? plan.collectionID;
      await update(row, 'automation', plan);
    }
  }
  for (const row of schedules) {
    const schedule = JSON.parse(decrypt(row.value));
    if (!schedule.rule && !schedule.nextRunAt) continue;
    impact.schedules++;
    if (apply)
      await update(row, 'automation_schedule', {
        ...schedule,
        draftRule: schedule.rule ?? schedule.draftRule,
        rule: null,
        nextRunAt: null,
      });
  }
  return impact;
}
