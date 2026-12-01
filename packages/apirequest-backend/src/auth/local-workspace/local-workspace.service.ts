import { BadRequestException } from '@nestjs/common';
import { UserCollectionService } from 'src/user-collection/user-collection.service';
import { ReqType } from 'src/types/RequestTypes';
import { ReqType as DBReqType } from 'src/generated/prisma/client';
import { Injectable } from '@nestjs/common';
import * as E from 'fp-ts/Either';
import { PrismaService } from 'src/prisma/prisma.service';
import { LOCAL_WORKSPACE_UID } from './policy';

@Injectable()
export class LocalWorkspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collections: UserCollectionService,
  ) {}

  private adoptionQueue: Promise<void> = Promise.resolve();

  async adoptCollections(json: string, type: 'REST' | 'GQL') {
    const incoming: unknown = JSON.parse(json);
    if (
      !Array.isArray(incoming) ||
      incoming.some(
        (item) =>
          !item || typeof item.data?._ref_id !== 'string' || !item.data._ref_id,
      )
    )
      throw new BadRequestException('Invalid local collection identity');
    const previous = this.adoptionQueue;
    let release: () => void;
    this.adoptionQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      // 浏览器多标签可同时首次连接；串行检查稳定引用，避免重复迁入同一份设备集合。
      const existing = await this.prisma.userCollection.findMany({
        where: {
          userUid: LOCAL_WORKSPACE_UID,
          parentID: null,
          type: type as DBReqType,
        },
        select: { data: true },
      });
      const refs = new Set(
        existing.map((item) => (item.data as Record<string, unknown>)?._ref_id),
      );
      const missing = incoming.filter((item) => !refs.has(item.data._ref_id));
      if (missing.length) {
        const imported = await this.collections.importCollectionsFromJSON(
          JSON.stringify(missing),
          LOCAL_WORKSPACE_UID,
          null,
          type as DBReqType,
        );
        if (E.isLeft(imported)) throw new BadRequestException(imported.left);
      }
      const result = await this.collections.exportUserCollectionsToJSON(
        LOCAL_WORKSPACE_UID,
        null,
        type as ReqType,
      );
      if (E.isLeft(result)) throw new BadRequestException(result.left);
      return result.right;
    } finally {
      release();
    }
  }

}
