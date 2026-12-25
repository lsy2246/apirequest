import type { PublicVersion } from './public-snapshot';
import {
  publicationDisplayRoot,
  publicationID,
  readPublicationOptions,
  revisionSummary,
  type RevisionContent,
  type RevisionDelivery,
  type RevisionInfo,
  type PublicationOptions,
} from '@apirequest/data';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import {
  Prisma,
  PublishedDocs,
  PublicationRevision,
} from 'src/generated/prisma/client';
import { CollectionFolder } from 'src/types/CollectionFolder';

export function historyOptions(metadata: unknown) {
  return readPublicationOptions(
    (metadata as { publicationOptions?: unknown })?.publicationOptions,
  );
}

function stable(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(
    value,
    (_, v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((key) => [key, v[key]]),
      );
    },
    2,
  );
}

type Snapshot = Pick<PublishedDocs, 'environmentName' | 'documentTree'>;

export function displayContent(doc: Snapshot): RevisionContent {
  const root = publicationDisplayRoot(
    doc.documentTree as unknown as CollectionFolder,
  );
  const result: RevisionContent = [];
  function visit(
    folder: CollectionFolder,
    path: string[],
    inherited: unknown[],
    inheritedAuth?: string,
  ) {
    let props: Record<string, any> = {};
    try {
      props = JSON.parse(folder.data || '{}') || {};
    } catch {
      /* no displayed properties */
    }
    const fields: Record<string, string> = {};
    if (path.length) fields['目录'] = path.join(' / ');
    if (props.description) fields['说明'] = String(props.description);
    if (folder === root && doc.environmentName)
      fields['环境'] = doc.environmentName;
    result.push({
      kind: folder === root ? 'document' : 'folder',
      id: folder === root ? 'root' : publicationID(folder) || folder.name,
      name: folder.name,
      fields,
    });
    const headers = inherited.concat(
      Array.isArray(props.headers) ? props.headers : [],
    );
    const auth =
      props.auth?.authType === 'inherit' || !props.auth
        ? inheritedAuth
        : props.auth.authType;
    for (const raw of folder.requests) {
      const id = publicationID(raw);
      const request = raw;
      const display: Record<string, string> = {};
      const add = (name: string, value: unknown) => {
        if (
          value == null ||
          value === '' ||
          (typeof value === 'object' && !Object.keys(value).length)
        )
          return;
        display[name] = stable(value);
      };
      if (path.length) display['目录'] = path.join(' / ');
      add(
        '请求',
        [request.method || 'GraphQL', request.endpoint ?? request.url]
          .join(' ')
          .trim(),
      );
      if (request.description) display['说明'] = request.description;
      add('参数', request.params);
      add(
        '请求头',
        headers.concat(request.headers ?? []).map((header: any) => {
          const { key, value, description, active } = header;
          return {
            key,
            description,
            active,
            value,
          };
        }),
      );
      const authType =
        request.auth?.authType === 'inherit' ? auth : request.auth?.authType;
      if (authType && authType !== 'none') display['认证方式'] = authType;
      if (request.body?.contentType) add('请求体', request.body);
      add('字段说明', request.documentation);
      add('查询', request.query);
      add('变量', request.variables);
      add(
        '响应示例',
        Object.entries(request.responses ?? {}).map(
          ([name, response]: [string, any]) => ({
            name: response?.name ?? name,
            description: response?.description,
            position: response?.position,
            status: response?.status,
            code: response?.code,
            headers: response?.headers,
            body: response?.body,
          }),
        ),
      );
      result.push({ kind: 'request', id, name: request.name, fields: display });
    }
    for (const child of folder.folders)
      visit(child, [...path, child.name], headers, auth);
  }
  visit(root, [], []);
  return result;
}

export function revisionInfo(
  row: Omit<PublicationRevision, 'content' | 'publicSnapshot' | 'markdownSnapshot'>,
  owner: boolean,
): RevisionInfo {
  return {
    revision: row.revision,
    ...(row.publicHash ? { hash: row.publicHash } : {}),
    createdOn: row.createdOn.toISOString(),
    trigger: row.trigger as RevisionInfo['trigger'],
    summary: row.summary as RevisionInfo['summary'],
    ...(owner ? { deliveries: row.deliveries as RevisionDelivery[] } : {}),
  };
}

export async function recordRevision(
  tx: Prisma.TransactionClient,
  id: string,
  content: RevisionContent,
  trigger: RevisionInfo['trigger'],
  options: PublicationOptions,
  publication: PublicVersion,
) {
  const last = trigger === 'publish' ? null : await tx.publicationRevision.findFirst({
    where: { publicationID: id },
    orderBy: { revision: 'desc' },
    select: { revision: true, publicHash: true, content: true, createdOn: true },
  });
  if (last?.publicHash === publication.hash)
    return { revision: last.revision, changed: false, publicHash: publication.hash, createdOn: last.createdOn };
  const summary = revisionSummary((last?.content ?? []) as RevisionContent, content)
    ?? { added: 0, modified: 0, moved: 0, removed: 0, documentChanged: true };
  const revision = (last?.revision ?? 0) + 1;
  const deliveries = options.channelIDs.map((channelID) => ({
    channelID,
    eventId: randomUUID(),
    status: 'pending',
    attempts: 0,
  }));
  const saved = await tx.publicationRevision.create({
    select: { createdOn: true },
    data: {
      publicationID: id,
      revision,
      publicHash: publication.hash,
      publicSnapshot: publication.snapshot as unknown as Prisma.InputJsonValue,
      content,
      summary,
      trigger,
      deliveries,
      pending: !!deliveries.length,
    },
  });
  return { revision, changed: true, publicHash: publication.hash, createdOn: saved.createdOn };
}

export function requireSnapshot(row: PublishedDocs | null, shared: boolean) {
  if (
    !row ||
    !row.documentTree ||
    !(row.metadata as any)?.scopedRequestCount ||
    (shared && !historyOptions(row.metadata).shareHistory)
  )
    throw new NotFoundException('Publication history not found');
  return row;
}
