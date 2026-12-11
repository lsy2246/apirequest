import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleInit,
  PayloadTooLargeException,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma } from 'src/generated/prisma/client';

export const KIB = 1024;
export const MIB = KIB * 1024;
const id = 'workbench:service-capacity';

const defaultValues = {
  rateWindowSeconds: 10,
  workspaceReads: 100,
  batchReads: 100,
  externalMcp: 100,
  publicMock: 100,
  relayRequests: 100,
  relayConcurrency: 32,
  relayTimeoutSeconds: 120,
  relayBodyMiB: 32,
  responsePreviewKiB: 256,
  collectionImportMiB: 50,
  configImportMiB: 90,
  detailBatchSize: 200,
  eventConnections: 16,
  mcpConfigMiB: 2,
  mcpReasonChars: 2000,
  mcpNameChars: 255,
  folderPageSize: 200,
  searchResultSize: 20,
  configPageSize: 100,
  workspaceImportEntries: 20000,
  workspaceImportTimeoutSeconds: 30,
  syncFileMiB: 90,
  syncTimeoutSeconds: 45,
  mockBodyMiB: 20,
  mockRegexInputKiB: 64,
  mockRuleCount: 1000,
  mockRulesMiB: 1,
  mockFilesMiB: 20,
  automationMaxIterations: 1000,
  automationMaxDelaySeconds: 60,
  notificationChannels: 50,
  loadMaxConcurrency: 32,
  loadMaxRequests: 10000,
  loadMaxDurationSeconds: 300,
  loadMaxTimeoutMs: 120000,
  loadMaxAttempts: 100000,
  jsonBodyMaxMiB: 100,
  graphqlComplexity: 50,
} as const;

type Setting = keyof typeof defaultValues;
export type CapacityValues = Record<Setting, number>;
let activeCapacity: CapacityValues = { ...defaultValues };
export const capacityLimit = (key: Setting) => activeCapacity[key];
export type CapacityRateGroup =
  | 'workspaceReads'
  | 'batchReads'
  | 'externalMcp'
  | 'publicMock'
  | 'relayRequests';

export const CAPACITY_RATE = Symbol('capacity-rate');
export const CapacityRate = (group: CapacityRateGroup) =>
  SetMetadata(CAPACITY_RATE, group);

export type RelayCapacity = Pick<
  CapacityValues,
  'relayConcurrency' | 'relayTimeoutSeconds' | 'relayBodyMiB'
>;

const rateGroups: CapacityRateGroup[] = [
  'workspaceReads',
  'batchReads',
  'externalMcp',
  'publicMock',
  'relayRequests',
];
const rateSettings = new Set<Setting>(rateGroups);
const timerSettings = new Set<Setting>([
  'rateWindowSeconds',
  'relayTimeoutSeconds',
  'syncTimeoutSeconds',
  'workspaceImportTimeoutSeconds',
  'automationMaxDelaySeconds',
  'loadMaxDurationSeconds',
]);
// Node timers roll over to a 1 ms delay above this value.
const maxTimerMs = 2 ** 31 - 1;

@Injectable()
export class CapacityService implements OnModuleInit {
  private baseline?: CapacityValues;
  private state?: { values: CapacityValues; revision: number };

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private defaults(): CapacityValues {
    if (this.baseline) return this.baseline;
    const values: CapacityValues = { ...defaultValues };
    const legacyRate = Number(this.config.get('INFRA.RATE_LIMIT_MAX'));
    const legacyWindow = Number(this.config.get('INFRA.RATE_LIMIT_TTL')) / 1000;
    if (Number.isSafeInteger(legacyRate) && legacyRate > 0)
      for (const key of rateGroups) values[key] = legacyRate;
    if (
      Number.isSafeInteger(legacyWindow) &&
      legacyWindow > 0 &&
      legacyWindow * 1000 <= maxTimerMs
    )
      values.rateWindowSeconds = legacyWindow;
    this.baseline = values;
    return values;
  }

  private parse(input: unknown): Partial<CapacityValues> {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new BadRequestException('Invalid service capacity');
    const overrides: Partial<CapacityValues> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === 'sessionRequests') continue;
      if (!Object.hasOwn(defaultValues, key))
        throw new BadRequestException('Unknown capacity setting');
      const setting = key as Setting;
      const allowsZero = rateSettings.has(setting);
      if (!Number.isSafeInteger(value) || value < (allowsZero ? 0 : 1))
        throw new BadRequestException(
          `${key} 必须为${allowsZero ? '非负' : '正'}整数`,
        );
      if (timerSettings.has(setting) && value * 1000 > maxTimerMs)
        throw new BadRequestException(`${key} 超出系统计时器可表示的时长`);
      if (setting === 'loadMaxTimeoutMs' && value > maxTimerMs)
        throw new BadRequestException(`${key} 超出系统计时器可表示的时长`);
      if (key.endsWith('MiB') && !Number.isSafeInteger(value * 2 * MIB + MIB))
        throw new BadRequestException(`${key} 超出系统可表示的字节数`);
      if (key.endsWith('KiB') && !Number.isSafeInteger(value * KIB))
        throw new BadRequestException(`${key} 超出系统可表示的字节数`);
      overrides[setting] = value;
    }
    const values = { ...this.defaults(), ...overrides };
    if (values.loadMaxRequests > values.loadMaxAttempts)
      throw new BadRequestException('Load request limit exceeds total attempts');
    if (values.mcpConfigMiB * MIB > 100 * MIB - 4096)
      throw new BadRequestException('MCP configuration exceeds bridge input capacity');
    return overrides;
  }

  async onModuleInit() {
    const row = await this.prisma.workbenchConfig.findUnique({ where: { id } });
    if (!row) {
      activeCapacity = this.defaults();
      return;
    }
    const overrides = this.parse(JSON.parse(row.value));
    this.state = {
      values: { ...this.defaults(), ...overrides },
      revision: row.revision,
    };
    activeCapacity = this.state.values;
  }

  get current(): CapacityValues {
    return this.state?.values ?? this.defaults();
  }

  checkCollectionSize(value: string) {
    const limitMiB = this.current.collectionImportMiB;
    if (Buffer.byteLength(value) > limitMiB * MIB)
      throw new PayloadTooLargeException({
        code: 'COLLECTION_IMPORT_TOO_LARGE',
        limitMiB,
        message: `Collection import exceeds ${limitMiB} MiB`,
      });
  }

  jsonBodyLimit(path: string) {
    const current = this.current;
    const defaultLimit = current.jsonBodyMaxMiB * MIB;
    const route = path.toLowerCase().replace(/\/$/, '');
    if (route === '/v1/workbench-mock-rules' ||
      route.startsWith('/v1/workbench-mock-rules/'))
      return Math.max(
        defaultLimit,
        4 * Math.ceil((current.mockFilesMiB * MIB) / 3) +
          current.mockRulesMiB * MIB + MIB,
      );
    switch (route) {
      case '/v1/auth/local-collections':
        // Collection JSON is embedded as a string and may need escaping.
        return Math.max(
          defaultLimit,
          (current.collectionImportMiB * 2 + 1) * MIB,
        );
      case '/v1/auth/local-relay':
      case '/v1/auth/local-execute':
      case '/v1/workbench-mcp/execution/load':
        // Allow space for base64 encoding and the relay request metadata.
        return Math.max(
          defaultLimit,
          4 * Math.ceil((current.relayBodyMiB * MIB) / 3) + MIB,
        );
      case '/v1/workbench-mcp/data/workspace/import':
        return Math.max(defaultLimit, current.configImportMiB * MIB);
      case '/v1/workbench-mcp/data/http':
        // JSON escaping can expand a text sync body beyond its raw byte size.
        return Math.max(defaultLimit, (current.syncFileMiB * 2 + 1) * MIB);
      default:
        return defaultLimit;
    }
  }

  rate(group: CapacityRateGroup) {
    const current = this.current;
    return { limit: current[group], ttl: current.rateWindowSeconds * 1000 };
  }

  view() {
    const defaults = this.defaults();
    return {
      revision: this.state?.revision ?? 0,
      values: this.current,
      fields: Object.fromEntries(
        Object.entries(defaults).map(([key, value]) => [key, { default: value }]),
      ),
    };
  }

  async save(ownerUid: string, input: unknown, revision: unknown) {
    if (
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 0
    )
      throw new BadRequestException('Invalid capacity revision');
    const overrides = this.parse(input);
    const value = JSON.stringify(overrides);
    const next = {
      values: { ...this.defaults(), ...overrides },
      revision: revision + 1,
    };
    if (revision === 0) {
      try {
        await this.prisma.workbenchConfig.create({
          data: {
            id,
            ownerUid,
            kind: 'service_capacity',
            value,
            revision: next.revision,
          },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
          throw new ConflictException(
            'Service capacity changed. Reload and try again.',
          );
        throw error;
      }
    } else {
      const { count } = await this.prisma.workbenchConfig.updateMany({
        where: { id, revision, ownerUid },
        data: { value, revision: next.revision },
      });
      if (!count)
        throw new ConflictException(
          'Service capacity changed. Reload and try again.',
        );
    }
    if (!this.state || this.state.revision < next.revision) {
      this.state = next;
      activeCapacity = next.values;
    }
  }
}
