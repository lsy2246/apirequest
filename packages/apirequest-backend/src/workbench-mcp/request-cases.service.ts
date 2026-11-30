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

type Summary = Pick<RequestCase, 'id' | 'name' | 'timeoutMs'>;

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
      select: { id: true },
    });
    if (!request) throw new NotFoundException('Request not found');
    const row = await this.prisma.workbenchRequestCases.findUnique({
      where: { requestID },
    });
    return {
      requestID,
      revision: row?.revision ?? 0,
      cases: row ? this.decode(row.value) : [],
    };
  }

  async batch(ownerUid: string, rawIDs: unknown) {
    return (await this.batchSnapshot(ownerUid, rawIDs)).cases;
  }

  async batchSnapshot(ownerUid: string, rawIDs: unknown) {
    const ids = this.ids(rawIDs);
    const rows = await this.prisma.workbenchRequestCases.findMany({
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

  async catalog(ownerUid: string, rawSelected: unknown) {
    const selected = this.ids(rawSelected);
    const rows = await this.prisma.workbenchRequestCases.findMany({
      where: { ownerUid },
      select: { requestID: true, summary: true, revision: true },
    });
    const cases: Record<string, Summary[]> = {};
    for (const row of rows) {
      const summary = row.summary as Summary[];
      if (Array.isArray(summary) && summary.length)
        cases[row.requestID] = summary;
    }
    const ids = [...new Set([...Object.keys(cases), ...selected])];
    const [index, requests] = await Promise.all([
      this.workspaceIndex.index(ownerUid, true),
      this.prisma.userRequestSummary.findMany({
        where: { userUid: ownerUid, id: { in: ids }, gql: false },
        orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      index: { ...index, lazyRequests: false, requests },
      cases,
      revisions: Object.fromEntries(
        rows.map((row) => [row.requestID, row.revision]),
      ),
    };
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
      const updated = await this.prisma.workbenchRequestCases.updateMany({
        where: { requestID, ownerUid, revision },
        data: { value, summary, revision: { increment: 1 } },
      });
      if (!updated.count)
        throw new ConflictException('Cases changed; reopen and try again');
    }
    workbenchEvents.publish(ownerUid, 'request-cases', requestID);
    return { requestID, revision: revision + 1, cases: parsed.data };
  }
}
