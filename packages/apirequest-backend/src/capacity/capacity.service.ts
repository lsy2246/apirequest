import { workbenchEvents } from '../workbench-events';
import { allowsZeroCapacity, capacityValue, capacityDefaults as defaultValues, setWorkbenchCapacity } from '@apirequest/data';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleInit,
  PayloadTooLargeException,
  SetMetadata,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma } from 'src/generated/prisma/client';

export const KIB = 1024;
export const MIB = KIB * 1024;
const id = 'workbench:service-capacity';

type Setting = keyof typeof defaultValues;
export type CapacityValues = Record<Setting, number>;
let activeCapacity: CapacityValues = { ...defaultValues };
export const capacitySnapshot = () => ({ ...activeCapacity });
export const capacityLimit = (key: Setting) => capacityValue(key, activeCapacity[key]);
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

const timerSettings = new Set<Setting>([
  'rateWindowSeconds',
  'relayTimeoutSeconds',
  'syncTimeoutSeconds',
  'workspaceImportTimeoutSeconds',
  'automationMaxDelaySeconds',
]);
// Node timers roll over to a 1 ms delay above this value.
const maxTimerMs = 2 ** 31 - 1;

@Injectable()
export class CapacityService implements OnModuleInit {
  private state?: { values: CapacityValues; revision: number };

  constructor(private readonly prisma: PrismaService) {}

  private parse(input: unknown): Partial<CapacityValues> {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new BadRequestException('Invalid service capacity');
    const overrides: Partial<CapacityValues> = {};
    for (const [key, value] of Object.entries(input)) {
      if (!Object.hasOwn(defaultValues, key))
        throw new BadRequestException('Unknown capacity setting');
      const setting = key as Setting;
      const allowsZero = allowsZeroCapacity(setting);
      if (!Number.isSafeInteger(value) || value < (allowsZero ? 0 : 1))
        throw new BadRequestException(
          `${key} 必须为${allowsZero ? '非负' : '正'}整数`,
        );
      if (setting.endsWith('Minutes') && !Number.isSafeInteger(value * 60000))
        throw new BadRequestException(`${key} 超出系统可表示的时长`);
      if (setting === 'loadMaxDurationSeconds' && !Number.isSafeInteger(value * 1000))
        throw new BadRequestException('压测时长超出系统可表示的范围');
      if (timerSettings.has(setting) && value * 1000 > maxTimerMs)
        throw new BadRequestException(`${key} 超出系统计时器可表示的时长`);
      if (setting.endsWith('Ms') && setting !== 'caseDefaultTimeoutMs' && value > maxTimerMs)
        throw new BadRequestException(`${key} 超出系统计时器可表示的时长`);
      if (key.endsWith('MiB') && !Number.isSafeInteger(value * 2 * MIB + MIB))
        throw new BadRequestException(`${key} 超出系统可表示的字节数`);
      if (key.endsWith('KiB') && !Number.isSafeInteger(value * KIB))
        throw new BadRequestException(`${key} 超出系统可表示的字节数`);
      overrides[setting] = value;
    }
    return overrides;
  }

  async onModuleInit() {
    const row = await this.prisma.workbenchConfig.findUnique({ where: { id } });
    if (!row) {
      this.state = undefined;
      activeCapacity = defaultValues;
      setWorkbenchCapacity(activeCapacity);
      return;
    }
    const stored = JSON.parse(row.value);
    // 只在读取已保存的配置时跳过已删除的项，保存时仍校验每个键。
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      for (const key of Object.keys(stored))
        if (!Object.hasOwn(defaultValues, key)) delete stored[key];
    }
    const overrides = this.parse(stored);
    this.state = {
      values: { ...defaultValues, ...overrides },
      revision: row.revision,
    };
    activeCapacity = this.state.values;
    setWorkbenchCapacity(activeCapacity);
  }

  get current(): CapacityValues {
    return this.state?.values ?? defaultValues;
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
    if (route.startsWith('/v1/workbench-mcp/execution/socket'))
      return Math.max(defaultLimit, current.socketMessageKiB * KIB * 12 + MIB);
    switch (route) {
      // 脚本和 WebSocket 的信封可能大于普通 JSON 请求。
      case '/v1/workbench-mcp/execution/scripts':
        return Math.max(defaultLimit, current.executionScriptChars * 6 + MIB);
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
    const defaults = defaultValues;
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
      values: { ...defaultValues, ...overrides },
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
      setWorkbenchCapacity(activeCapacity);
      workbenchEvents.publish(ownerUid, 'capacity');
    }
  }
}
