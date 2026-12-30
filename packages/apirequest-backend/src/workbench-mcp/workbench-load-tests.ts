import { BadRequestException, GoneException, Injectable, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  LoadTestRunner,freezeLoadBodies,type LoadTableSample,
  LoadTestServiceLimitError,
  LoadTestTimeoutError,
  setLoadTestLimits,
  validateLoadTestConfig,
  type LoadTestConfig,
  type LoadTestReport,
} from '@apirequest/data';
import { PrismaService } from 'src/prisma/prisma.service';
import { CapacityService } from 'src/capacity/capacity.service';
import { getLocalWorkspaceConfig } from 'src/auth/local-workspace/policy';
import { withLocalRelayResponse } from 'src/auth/local-workspace/local-relay';
import { decrypt, encrypt } from 'src/utils';
import { object } from './contract';
import { workbenchEvents } from '../workbench-events';

const kind = 'load_test_report';
const reportOrder = [{ createdOn: 'desc' }, { id: 'desc' }] as const;
type Record = {
  id: string;
  name: string;
  kind: 'load';
  createdAt: string;
  status: 'running' | 'completed' | 'stopped' | 'interrupted';
  summary: { completed: number; failed: number; elapsedMs: number };
  load?: LoadTestReport;
};

@Injectable()
export class WorkbenchLoadTests implements OnModuleDestroy {
  hasActiveRun(id: string) {
    return this.running.has(id);
  }
  private readonly running = new Map<string, { owner: string; runner: LoadTestRunner; record: Record }>();
  constructor(
    private readonly prisma: PrismaService,
    private readonly capacity: CapacityService,
    private readonly config: ConfigService,
  ) {}

  async start(owner: string, body: unknown) {
    object(body);
    const { id, name, request, config } = body;
    object(request);
    object(config);
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id) || typeof name !== 'string' ||
      typeof request.url !== 'string' || typeof request.method !== 'string')
      throw new BadRequestException('Invalid load test');
    const current = this.capacity.current;
    setLoadTestLimits({
      concurrency: current.loadMaxConcurrency,
      requests: current.loadMaxRequests,
      durationSeconds: current.loadMaxDurationSeconds,
      timeoutMs: current.loadMaxTimeoutMs,
      attempts: current.loadMaxAttempts,
    });
    try {
      validateLoadTestConfig(config as LoadTestConfig);
      if (!['http:', 'https:'].includes(new URL(request.url).protocol)) throw new Error();
    } catch {
      throw new BadRequestException('Invalid load test configuration');
    }
    const jobID = 'load:' + id;
    const existing = await this.prisma.workbenchConfig.findFirst({ where: { id: jobID, ownerUid: owner, kind: { in: [kind, 'load_receipt'] } } });
    if (existing?.kind === 'load_receipt') throw new GoneException('Report removed');
    if (existing) return { id: jobID };
    // Distinct jobs have independent runners and share the relay queue.
    if (this.running.has(jobID)) return { id: jobID };
    const origin = getLocalWorkspaceConfig(this.config).origins[0];
    const cert = this.config.get<string>('APIREQUEST_TLS_CERT');
    // 压测仅替换已确认的正文，网址、认证和中继配置始终取原请求。
    let next:(()=>string)|undefined;
    if(body.sample!==undefined){
      try{
        if(['GET','HEAD'].includes(request.method.toUpperCase()))throw Error();
        next=freezeLoadBodies(body.sample as LoadTableSample);
      }catch{throw new BadRequestException("压测数据快照无效")}
    }
    const runner = new LoadTestRunner((_, timeout) => {
      const cancel = new AbortController();
      const start = performance.now();
      const response = withLocalRelayResponse(
        { ...request, ...(next?{data:Buffer.from(next()).toString("base64")}:{}), timeout }, this.capacity.current, cancel.signal,
        async (upstream) => {
          let bytes = 0;
          if (upstream.body) for await (const chunk of upstream.body) bytes += chunk.byteLength;
          return { status: upstream.status, durationMs: performance.now() - start, bytes };
        }, origin, cert,
      ).catch((error) => {
        const status = error?.getStatus?.();
        if (status === 504) throw new LoadTestTimeoutError();
        if (status === 429 || status === 503) throw new LoadTestServiceLimitError(status);
        throw error;
      });
      return { response, cancel: () => cancel.abort() };
    });
    const record: Record = {
      id: jobID, name, kind: 'load', createdAt: new Date().toISOString(), status: 'running',
      summary: { completed: 0, failed: 0, elapsedMs: 0 },
    };
    this.running.set(jobID, { owner, runner, record });
    try {
      const inserted = await this.prisma.workbenchConfig.createMany({
        data: { id: jobID, ownerUid: owner, kind, value: encrypt(JSON.stringify(record)) },
        skipDuplicates: true,
      });
      if (!inserted.count) {
        this.running.delete(jobID);
        return { id: jobID };
      }
    } catch (error) {
      this.running.delete(jobID);
      throw error;
    }
    const update = (load: LoadTestReport) => {
      record.load = load;
      record.summary = { completed: load.completed, failed: load.failed, elapsedMs: load.elapsedMs };
    };
    void runner.run(config as LoadTestConfig, update).then((load) => {
      update(load);
      record.status = load.state === 'stopped' ? 'stopped' : 'completed';
    }, () => {
      record.status = 'interrupted';
    }).then(async () => {
      await this.prisma.workbenchConfig.updateMany({
        where: { id: jobID, ownerUid: owner, kind },
        data: { value: encrypt(JSON.stringify(record)) },
      });
    }).catch(() => {}).finally(() => {
      this.running.delete(jobID);
      workbenchEvents.publish(owner, 'automation', jobID);
    });
    workbenchEvents.publish(owner, 'automation', jobID);
    return { id: jobID };
  }

  async list(owner: string, cursor?: unknown) {
    const pageSize = this.capacity.current.loadReportPageSize;
    let before: { createdOn: Date; id: string } | undefined;
    if (cursor !== undefined) {
      const [time, id, ...extra] = typeof cursor === 'string' ? cursor.split('~') : [];
      const createdOn = new Date(time);
      if (!id || id.length > 256 || extra.length || !Number.isFinite(createdOn.getTime()))
        throw new BadRequestException('Invalid load report cursor');
      before = { createdOn, id };
    }
    const rows = await this.prisma.workbenchConfig.findMany({
      where: {
        ownerUid: owner,
        kind,
        ...(before && { OR: [
          { createdOn: { lt: before.createdOn } },
          { createdOn: before.createdOn, id: { lt: before.id } },
        ] }),
      },
      orderBy: [...reportOrder],
      take: pageSize + 1,
    });
    const page = rows.slice(0, pageSize);
    const last = page.at(-1);
    return {
      items: page.map((row) => this.summary(row)),
      nextCursor: rows.length > pageSize && last
        ? `${last.createdOn.toISOString()}~${last.id}`
        : null,
    };
  }

  async listByOffset(owner: string, limit: number, offset: number) {
    const rows = await this.prisma.workbenchConfig.findMany({
      where: { ownerUid: owner, kind },
      orderBy: [...reportOrder],
      skip: offset,
      take: limit + 1,
    });
    return {
      items: rows.slice(0, limit).map(({ id, value }) => ({ ...this.read(id, value), backendStored: true })),
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }

  private summary({ id, value }: { id: string; value: string }) {
    const { load: _load, ...summary } = this.read(id, value);
    return { ...summary, backendStored: true };
  }

  async detail(owner: string, id: string) {
    const row = await this.prisma.workbenchConfig.findFirst({ where: { ownerUid: owner, id, kind } });
    if (!row) throw new NotFoundException('Load test not found');
    return { ...this.read(id, row.value), backendStored: true };
  }

  private read(id: string, value: string): Record {
    const running = this.running.get(id);
    if (running) return running.record;
    const record = JSON.parse(decrypt(value)) as Record;
    if (record.status === 'running') record.status = 'interrupted';
    return record;
  }

  async stop(owner: string, id: string) {
    const job = this.running.get(id);
    if (job?.owner === owner) job.runner.stop();
    return this.detail(owner, id);
  }

  async remove(owner: string, id: string) {
    const job = this.running.get(id);
    if (job?.owner === owner) throw new BadRequestException('Stop the load test before deleting its report');
    await this.prisma.workbenchConfig.deleteMany({ where: { ownerUid: owner, id, kind } });
    workbenchEvents.publish(owner, 'automation', id);
    return { deleted: true };
  }

  onModuleDestroy() {
    for (const { runner } of this.running.values()) runner.stop();
  }
}
