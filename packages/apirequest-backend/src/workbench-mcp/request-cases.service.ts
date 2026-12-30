import { automationDeletion, publishDeletion } from './automation-deletion';
import type { AutomationDeletionTarget } from '@apirequest/data';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CaseSchema, type RequestCase } from '@apirequest/data';
import { PrismaService } from 'src/prisma/prisma.service';
import { decrypt, encrypt } from 'src/utils';
import { workbenchEvents } from '../workbench-events';
import { WorkspaceIndexService } from './workspace-index.service';
import { Prisma } from 'src/generated/prisma/client';

type Summary = Pick<RequestCase, 'id' | 'name' | 'timeoutMs'>;
type CatalogRow = { requestID: string; summary: unknown; revision: number; hasCases?: boolean };
type CatalogIndex = Awaited<ReturnType<WorkspaceIndexService['index']>>;

@Injectable()
export class WorkbenchRequestCasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaceIndex: WorkspaceIndexService,
  ) {}

  private ids(value: unknown): string[] {
    if (
      !Array.isArray(value) ||
      value.some((id) => typeof id !== 'string' || !id || id.length > 200)
    )
      throw new BadRequestException('Invalid request IDs');
    return [...new Set(value as string[])];
  }

  private decode(value: string): RequestCase[] {
    return CaseSchema.array().parse(JSON.parse(decrypt(value)));
  }

  async one(ownerUid: string, requestID: string) {
    const request = await this.prisma.userRequest.findFirst({
      where: { id: requestID, userUid: ownerUid, type: 'REST' },
      select: { id: true, title: true },
    });
    if (!request) throw new NotFoundException('Request not found');
    const row = await this.prisma.workbenchRequestCases.findUnique({
      where: { requestID },
    });
    return {
      requestID,
      title: request.title,
      revision: row?.revision ?? 0,
      cases: row ? this.decode(row.value) : [],
    };
  }

  async batch(ownerUid: string, rawIDs: unknown) {
    return (await this.batchSnapshot(ownerUid, rawIDs)).cases;
  }

  async batchSnapshot(
    ownerUid: string,
    rawIDs: unknown,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const ids = this.ids(rawIDs);
    const rows = await tx.workbenchRequestCases.findMany({
      where: { ownerUid, requestID: { in: ids } },
    });
    return {
      cases: Object.fromEntries(
        rows.map((row) => [row.requestID, this.decode(row.value)]),
      ),
      revisions: Object.fromEntries(
        rows.map((row) => [row.requestID, row.revision]),
      ),
    };
  }

  async all(ownerUid: string) {
    const rows = await this.prisma.workbenchRequestCases.findMany({
      where: { ownerUid },
    });
    return Object.fromEntries(
      rows.map((row) => [row.requestID, this.decode(row.value)]),
    );
  }

  async catalog(ownerUid: string, rawSelected: unknown, rawScope?: unknown) {
    const selected = this.ids(rawSelected);
    let rows: CatalogRow[];
    let catalogIndex: CatalogIndex | undefined;
    let coverage: { folderIDs: string[]; requestIDs: string[] } | undefined;
    if (rawScope === undefined) {
      rows = await this.prisma.workbenchRequestCases.findMany({
        where: { ownerUid },
        select: { requestID: true, summary: true, revision: true },
      });
    } else {
      if (!rawScope || typeof rawScope !== 'object' || Array.isArray(rawScope))
        throw new BadRequestException('Invalid catalog scope');
      const scope = rawScope as Record<string, unknown>;
      if (scope.type === 'selection') {
        const ids =
          scope.caseIDs === undefined ? undefined : this.ids(scope.caseIDs);
        if (!selected.length) rows = [];
        else if (!ids?.length) {
          rows = await this.prisma.workbenchRequestCases.findMany({
            where: { ownerUid, requestID: { in: selected } },
            select: { requestID: true, summary: true, revision: true },
          });
          coverage = { folderIDs: [], requestIDs: selected };
        } else {
          rows = await this.prisma.$queryRaw<CatalogRow[]>`
          SELECT cases."requestID", cases."revision", jsonb_array_length(cases."summary") > 0 AS "hasCases", (
            SELECT jsonb_agg(item.entry ORDER BY item.position)
            FROM jsonb_array_elements(cases."summary") WITH ORDINALITY AS item(entry, position)
            WHERE item.entry->>'id' IN (${Prisma.join(ids)})
          ) AS "summary"
          FROM "WorkbenchRequestCases" cases
          WHERE cases."ownerUid" = ${ownerUid} AND cases."requestID" IN (${Prisma.join(selected)})
        `;
          // 只返回已选用例时，不能把过滤后为空的接口误认成没有用例。
          const populated = new Set(rows.filter(row => row.hasCases || (Array.isArray(row.summary) && row.summary.length)).map(row => row.requestID));
          coverage = { folderIDs: [], requestIDs: selected.filter(id => !populated.has(id)) };
        }
      } else if (
        scope.type === 'folder' &&
        typeof scope.collectionID === 'string' &&
        scope.collectionID.length <= 200 &&
        scope.collectionID &&
        (scope.recursive === undefined || typeof scope.recursive === 'boolean')
      ) {
        let folderIDs = [scope.collectionID];
        if (scope.recursive) {
          catalogIndex = await this.workspaceIndex.index(ownerUid, true);
          folderIDs = this.subtreeIDs(
            catalogIndex.collections,
            scope.collectionID,
          );
        }
        const requests = await this.prisma.userRequestSummary.findMany({
          where: {
            userUid: ownerUid,
            collectionID: scope.recursive
              ? { in: folderIDs }
              : scope.collectionID,
            gql: false,
          },
          select: { id: true },
        });
        coverage = { folderIDs, requestIDs: requests.map(({ id }) => id) };
        rows = await this.prisma.workbenchRequestCases.findMany({
          where: { ownerUid, requestID: { in: coverage.requestIDs } },
          select: { requestID: true, summary: true, revision: true },
        });
      } else if (
        scope.type === 'search' &&
        typeof scope.query === 'string' &&
        scope.query.trim()
      ) {
        const pattern = `%${scope.query.trim().replace(/[\\%_]/g, '\\$&')}%`;
        const matches = await this.prisma.$queryRaw<
          { requestID: string; revision: number; entry: Summary | null }[]
        >`
          SELECT summary."id" AS "requestID", COALESCE(cases."revision", 0) AS "revision", item.entry
          FROM "UserRequestSummary" summary
          LEFT JOIN "WorkbenchRequestCases" cases ON summary."id" = cases."requestID" AND summary."userUid" = cases."ownerUid"
          LEFT JOIN LATERAL jsonb_array_elements(cases."summary") WITH ORDINALITY AS item(entry, position) ON TRUE
          WHERE summary."userUid" = ${ownerUid} AND NOT summary."gql"
            AND (item.entry->>'name' ILIKE ${pattern} OR summary."title" ILIKE ${pattern})
          ORDER BY summary."orderIndex", cases."requestID", item.position
        `;
        const grouped = new Map<
          string,
          { requestID: string; summary: Summary[]; revision: number }
        >();
        const rowsFromEmpty: CatalogRow[] = [];
        coverage = { folderIDs: [], requestIDs: [] };
        for (const { requestID, revision, entry } of matches) {
          if (!entry) {
            coverage.requestIDs.push(requestID);
            if (revision) rowsFromEmpty.push({ requestID, revision, summary: [] });
            continue;
          }
          const current = grouped.get(requestID) ?? {
            requestID,
            summary: [],
            revision,
          };
          current.summary.push(entry);
          grouped.set(requestID, current);
        }
        rows = [...grouped.values(), ...rowsFromEmpty];
      } else throw new BadRequestException('Invalid catalog scope');
    }
    const cases: Record<string, Summary[]> = {};
    for (const row of rows) {
      const summary = row.summary as Summary[];
      if (Array.isArray(summary) && summary.length)
        cases[row.requestID] = summary;
    }
    const ids = [...new Set([...Object.keys(cases), ...selected, ...(coverage?.requestIDs ?? [])])];
    const [index, requests] = await Promise.all([
      catalogIndex ?? this.workspaceIndex.index(ownerUid, true),
      this.prisma.userRequestSummary.findMany({
        where: { userUid: ownerUid, ...(rawScope === undefined ? {} : { id: { in: ids } }), gql: false },
        orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      index: { ...index, lazyRequests: false, requests },
      cases,
      revisions: Object.fromEntries(
        rows.map((row) => [row.requestID, row.revision]),
      ),
      ...(coverage ? { coverage } : {}),
    };
  }

  private subtreeIDs(collections: CatalogIndex['collections'], root: string) {
    if (!collections.some(({ id }) => id === root))
      throw new NotFoundException('Collection not found');

    const children = new Map<string, string[]>();
    for (const { id, parentID } of collections) {
      if (!parentID) continue;
      const siblings = children.get(parentID);
      if (siblings) siblings.push(id);
      else children.set(parentID, [id]);
    }
    const visited = new Set([root]);
    for (const id of visited) {
      for (const child of children.get(id) ?? []) visited.add(child);
    }
    return [...visited];
  }

  async deletionImpact(ownerUid: string, target: AutomationDeletionTarget) {
    const valid = (id: unknown) =>
      typeof id === 'string' && !!id && id.length <= 200;
    if (
      !target ||
      !valid(target.id) ||
      !['request', 'collection', 'case'].includes(target.kind) ||
      (target.kind === 'case' && !valid(target.requestID))
    )
      throw new BadRequestException('Invalid deletion target');
    return automationDeletion(this.prisma, ownerUid, target, false);
  }

  async replace(ownerUid: string, requestID: string, body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new BadRequestException('Invalid cases');
    const input = body as { revision?: unknown; cases?: unknown };
    if (!Number.isSafeInteger(input.revision) || Number(input.revision) < 0)
      throw new BadRequestException('Invalid case revision');
    const parsed = CaseSchema.array().safeParse(input.cases);
    if (
      !parsed.success ||
      new Set(parsed.data.map((entry) => entry.id)).size !== parsed.data.length
    )
      throw new BadRequestException('Invalid cases');
    const request = await this.prisma.userRequest.findFirst({
      where: { id: requestID, userUid: ownerUid, type: 'REST' },
      select: { id: true },
    });
    if (!request) throw new NotFoundException('Request not found');
    const value = encrypt(JSON.stringify(parsed.data));
    const summary = parsed.data.map(({ id, name, timeoutMs }) => ({
      id,
      name,
      ...(timeoutMs ? { timeoutMs } : {}),
    }));
    const revision = Number(input.revision);
    if (revision === 0) {
      try {
        await this.prisma.workbenchRequestCases.create({
          data: { requestID, ownerUid, value, summary },
        });
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002')
          throw new ConflictException('Cases changed; reopen and try again');
        throw error;
      }
    } else {
      const impact = await this.prisma.$transaction(async (tx) => {
        const impact = await automationDeletion(
          tx,
          ownerUid,
          {
            kind: 'cases',
            requestID,
            keep: new Set(summary.map((entry) => entry.id)),
          },
          true,
        );
        const updated = await tx.workbenchRequestCases.updateMany({
          where: { requestID, ownerUid, revision },
          data: { value, summary, revision: { increment: 1 } },
        });
        if (!updated.count)
          throw new ConflictException('Cases changed; reopen and try again');
        return impact;
      });
      if (impact.plans) publishDeletion(ownerUid);
    }
    workbenchEvents.publish(ownerUid, 'request-cases', requestID);
    return { requestID, revision: revision + 1, cases: parsed.data };
  }
}
