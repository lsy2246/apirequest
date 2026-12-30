import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { dataLimits } from '@apirequest/data';
import { PrismaService } from 'src/prisma/prisma.service';

export const MiB = 1024 * 1024;
export function validateLimits(values: typeof dataLimits) {
  if (
    !values ||
    Object.keys(values).length !== Object.keys(dataLimits).length ||
    Object.keys(dataLimits).some(
      (k) =>
        !Number.isSafeInteger(values[k]) ||
        values[k] < 1 ||
        !Number.isSafeInteger(
          values[k] *
            (k.endsWith('MiB')
              ? MiB
              : k === 'unusedHours'
                ? 3600000
                : k === 'cleanupMinutes'
                  ? 60000
                  : 1),
        ),
    )
  )
    throw new BadRequestException('数据设置必须为有效范围内的正整数');
  if (values.mockMemoryMiB < 8 || values.mockMemoryMiB > 256)
    throw new BadRequestException('Mock 脚本内存应为 8 至 256 MiB');
  return values;
}

export async function readLimits(db: PrismaService, owner: string) {
  const config = await db.workbenchConfig.findUnique({
    where: { id: 'data-limits:' + owner },
  });
  return {
    values: validateLimits({
      ...dataLimits,
      ...JSON.parse(config?.value ?? '{}'),
    }),
    revision: config?.revision ?? 0,
  };
}

export async function saveLimits(db: PrismaService, owner: string, c: any) {
  const id = 'data-limits:' + owner;
  const values = validateLimits(c.values);
  if (!Number.isSafeInteger(c.revision) || c.revision < 0)
    throw new BadRequestException('无效的配置版本');
  const value = JSON.stringify(values);
  try {
    const saved =
      c.revision === 0
        ? await db.workbenchConfig.create({
            data: { id, kind: 'data-limits', ownerUid: owner, value },
          })
        : await db.workbenchConfig.update({
            where: { id, ownerUid: owner, revision: c.revision },
            data: { value, revision: { increment: 1 } },
          });
    return { values, revision: saved.revision };
  } catch (e) {
    if (['P2002', 'P2025'].includes(e.code))
      throw new ConflictException('数据设置已变更，请重新加载');
    throw e;
  }
}

// 存储位于数据库服务器，本机剩余磁盘空间不能代表数据库容量。事务失败时向调用方明确报告空间不足。
export function storageError(error: any): never {
  const code =
    error?.meta?.driverAdapterError?.cause?.originalCode ??
    error?.meta?.code ??
    error?.code;
  if (code === '53100' || code === 'ENOSPC')
    throw new HttpException('数据库存储空间不足，写入已撤销', 507);
  throw error;
}
