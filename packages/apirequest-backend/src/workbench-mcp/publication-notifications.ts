import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { historyTree, revisionPayload, type RevisionContent } from '@apirequest/data';
import { PrismaService } from 'src/prisma/prisma.service';
import { historyOptions, revisionInfo } from 'src/published-docs/publication-history';
import { SiteSettingsService } from 'src/site-settings/site-settings.service';
import { AutomationWebhookService } from './automation-webhook.service';

@Injectable()
export class PublicationNotifications implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    private prisma: PrismaService,
    private channels: AutomationWebhookService,
    private site: SiteSettingsService,
  ) {}

  onModuleInit() {
    if (process.env.GENERATE_GQL_SCHEMA === 'true') return;
    this.timer = setInterval(() => void this.drain(), 2000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      // Record each outcome before trying the next channel. Pending entries survive a restart.
      const row = await this.prisma.publicationRevision.findFirst({
        where: { pending: true },
        orderBy: { createdOn: 'asc' },
        include: {
          publication: {
            select: { creatorUid: true, slug: true, version: true, metadata: true },
          },
        },
      });
      if (!row) return;
      const { publicationID, revision, publication } = row;
      const info = revisionInfo(row, true);
      const deliveries = info.deliveries;
      const index = deliveries.findIndex((item) => item.status === 'pending');
      if (index < 0) return;
      // Claim the observed state before doing network I/O. Another worker that
      // read the same row loses the conditional write. An interrupted claim
      // expires after the three 10-second attempts plus backoff.
      const current = deliveries[index] as (typeof deliveries)[number] & {
        claimedUntil?: number;
      };
      if (current.claimedUntil && current.claimedUntil > Date.now()) return;
      const previous = revision > 1
        ? await this.prisma.publicationRevision.findUniqueOrThrow({
            where: { publicationID_revision: { publicationID, revision: revision - 1 } },
            select: { content: true },
          })
        : undefined;
      const tree = historyTree(
        (previous?.content ?? []) as RevisionContent,
        row.content as RevisionContent,
        true,
      );
      const claimed = deliveries.slice();
      claimed[index] = Object.assign({}, current, {
        claimedUntil: Date.now() + 60000,
      });
      const lock = await this.prisma.publicationRevision.updateMany({
        where: {
          publicationID,
          revision,
          pending: true,
          deliveries: { equals: deliveries },
        },
        data: { deliveries: claimed },
      });
      if (!lock.count) return;
      delete current.claimedUntil;
      const link = this.site.url(
        `view/${encodeURIComponent(publication.slug)}/${encodeURIComponent(publication.version)}`,
      );
      const payload = revisionPayload(
        publicationID,
        (row.content as RevisionContent)[0].name,
        info,
        deliveries[index].eventId,
        'web',
        link,
        tree,
        historyOptions(publication.metadata).shareHistory,
      );
      deliveries[index] = await this.channels.deliverPublication(
        publication.creatorUid,
        deliveries[index],
        payload,
      );
      await this.prisma.publicationRevision.updateMany({
        where: {
          publicationID,
          revision,
          pending: true,
          deliveries: { equals: claimed },
        },
        data: {
          deliveries: JSON.parse(JSON.stringify(deliveries)),
          pending: deliveries.some((item) => item.status === 'pending'),
        },
      });
    } catch {
      Logger.warn(
        'Could not process document notifications',
        PublicationNotifications.name,
      );
    } finally {
      this.running = false;
    }
  }
}
