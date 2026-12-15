import {
  publicationDisplayRoot,
  publicationID,
  publicationVariables,
  publicationVariableOverrides,
  readPublicationVariableSettings,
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
import { publishedRequestWithoutVariableValues } from './published-docs-content';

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

type Snapshot = Pick<
  PublishedDocs,
  | 'title'
  | 'environmentName'
  | 'metadata'
  | 'documentTree'
  | 'environmentVariables'
>;

export function displayContent(doc: Snapshot): RevisionContent {
  const root = publicationDisplayRoot(
    doc.documentTree as unknown as CollectionFolder,
  );
  const settings = readPublicationVariableSettings(
    (doc.metadata as any)?.variableSettings,
  );
  const variables = publicationVariables(
    root,
    doc.environmentVariables,
    undefined,
  );
  const values = new Map<string, Map<string, string>>();
  for (const variable of variables) {
    if (variable.secret) continue;
    for (const use of variable.uses) {
      if (use.value == null) continue;
      if (!values.has(use.id)) values.set(use.id, new Map());
      values.get(use.id).set(variable.key, use.value);
    }
  }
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
      const overrides = publicationVariableOverrides(settings, id);
      const request = publishedRequestWithoutVariableValues(
        raw,
        new Set(overrides.map((item) => item.key)),
      ) as Record<string, any>;
      const substitutions = values.get(id) ?? new Map<string, string>();
      for (const override of overrides) {
        if (override.value === null) substitutions.delete(override.key);
        else substitutions.set(override.key, override.value);
      }
      const display: Record<string, string> = {};
      const add = (name: string, value: unknown) => {
        if (
          value == null ||
          value === '' ||
          (typeof value === 'object' && !Object.keys(value).length)
        )
          return;
        display[name] = stable(value).replace(
          /<<([^<>]+)>>/g,
          (all, key) => substitutions.get(key) ?? all,
        );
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
      if (request.requestVariables?.length)
        display['请求变量'] = stable(
          request.requestVariables.map(({ key, value, active }) => ({
            key,
            value,
            active,
          })),
        );
      add(
        '请求头',
        headers.concat(request.headers ?? []).map((header: any) => {
          const { key, value, description, active } = header;
          return {
            key,
            description,
            active,
            value:
              /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i.test(
                key,
              )
                ? '••••••'
                : value,
          };
        }),
      );
      const authType =
        request.auth?.authType === 'inherit' ? auth : request.auth?.authType;
      if (authType && authType !== 'none') display['认证方式'] = authType;
      if (request.body?.contentType) add('请求体', request.body);
      add('查询', request.query);
      add('变量', request.variables);
      add(
        '响应示例',
        Object.entries(request.responses ?? {}).map(
          ([name, response]: [string, any]) => ({
            name: response?.name ?? name,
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
  row: Omit<PublicationRevision, 'content'>,
  owner: boolean,
): RevisionInfo {
  return {
    revision: row.revision,
    createdOn: row.createdOn.toISOString(),
    trigger: row.trigger as RevisionInfo['trigger'],
    summary: row.summary as RevisionInfo['summary'],
    ...(owner ? { deliveries: row.deliveries as RevisionDelivery[] } : {}),
  };
}

export function baseline(doc: PublishedDocs) {
  const content = displayContent(doc);
  return {
    revision: 1,
    createdOn: doc.updatedOn,
    trigger: 'baseline',
    content,
    summary: revisionSummary([], content)!,
    deliveries: [],
    pending: false,
  };
}

export async function recordRevision(
  tx: Prisma.TransactionClient,
  id: string,
  prior: PublishedDocs | undefined,
  content: RevisionContent,
  trigger: RevisionInfo['trigger'],
  options: PublicationOptions,
) {
  let last = prior
    ? await tx.publicationRevision.findFirst({
        where: { publicationID: id },
        orderBy: { revision: 'desc' },
      })
    : undefined;
  if (
    !last &&
    prior &&
    (prior.metadata as any)?.scopedRequestCount &&
    prior.documentTree
  ) {
    const initial = { ...baseline(prior), publicationID: id };
    await tx.publicationRevision.create({ data: initial });
    last = initial;
  }
  const summary = revisionSummary(
    (last?.content ?? []) as RevisionContent,
    content,
  );
  if (!summary) return { revision: last.revision, changed: false };
  const revision = (last?.revision ?? 0) + 1;
  const deliveries = options.channelIDs.map((channelID) => ({
    channelID,
    eventId: randomUUID(),
    status: 'pending',
    attempts: 0,
  }));
  await tx.publicationRevision.create({
    data: {
      publicationID: id,
      revision,
      content,
      summary,
      trigger,
      deliveries,
      pending: !!deliveries.length,
    },
  });
  return { revision, changed: true };
}

export function requireSnapshot(row: PublishedDocs | null, shared: boolean) {
  if (
    !row ||
    row.autoSync ||
    !row.documentTree ||
    !(row.metadata as any)?.scopedRequestCount ||
    (shared && !historyOptions(row.metadata).shareHistory)
  )
    throw new NotFoundException('Publication history not found');
  return row;
}
