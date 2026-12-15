import { displayContent, recordRevision } from './publication-history';
import { PublishedDocsService } from './published-docs.service';
import {
  revisionSummary,
  historyTree,
  revisionDiff,
  revisionPayload,
  deliverRevision,
  type RevisionDelivery,
} from '@apirequest/data';
import { feishuWebhookBody } from '../workbench-mcp/feishu-webhook';
import { PublicationNotifications } from '../workbench-mcp/publication-notifications';

const options = { shareHistory: false, channelIDs: ['group'] };
const request = {
  id: 'orders',
  name: 'Orders',
  method: 'GET',
  endpoint: '<<HOST>>/orders',
  headers: [{ key: 'Authorization', value: 'private-token', active: true }],
  requestVariables: [{ key: 'HOST', value: 'private-url', active: true }],
  description: 'original',
  testScript: 'private-script',
};
const doc = {
  id: 'one',
  title: 'API',
  updatedOn: new Date(),
  environmentName: null,
  environmentVariables: [],
  metadata: {
    scopedRequestCount: 1,
    variableSettings: [{ key: 'HOST', value: 'public' }],
    publicationOptions: options,
  },
  documentTree: { id: 'root', name: 'API', requests: [request], folders: [] },
};
const content = displayContent(doc);

it('only compares published fields, matches renames by ID, and hides private defaults', () => {
  expect(JSON.stringify(content)).not.toContain('private-');
  expect(content[1].fields['请求']).toBe('GET public/orders');
  const after = [content[0], { ...content[1], name: 'New title' }];
  expect(revisionSummary(content, after)).toMatchObject({
    modified: 1,
    added: 0,
    removed: 0,
  });
  expect(revisionDiff(content, after)[0].before.name).toBe('Orders');
  expect(revisionSummary(content, content)).toBeUndefined();
});

it('keeps an existing baseline and does not notify on unchanged refreshes', async () => {
  const create = jest.fn();
  const tx = {
    publicationRevision: {
      findFirst: jest.fn().mockResolvedValue(null),
      create,
    },
  } as any;
  expect(
    await recordRevision(tx, doc.id, doc as any, content, 'refresh', options),
  ).toEqual({ revision: 1, changed: false });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0].data).toMatchObject({
    trigger: 'baseline',
    pending: false,
    deliveries: [],
  });
  tx.publicationRevision.findFirst.mockResolvedValue(
    create.mock.calls[0][0].data,
  );
  await recordRevision(
    tx,
    doc.id,
    doc as any,
    content.slice(0, 1),
    'refresh',
    options,
  );
  expect(create.mock.calls[1][0].data).toMatchObject({
    revision: 2,
    summary: { removed: 1 },
    pending: true,
    deliveries: [{ channelID: 'group', status: 'pending' }],
  });
});

it('verifies live permission on every public request and scopes the revision to the resolved document', async () => {
  const publicScope = { slug: 's', version: 'current' };
  const row = {
    ...doc,
    metadata: { ...doc.metadata, publicationOptions: { ...options } },
  };
  const findUnique = jest.fn().mockResolvedValue({ content });
  const db = {
    publishedDocs: { findUnique: jest.fn().mockResolvedValue(row) },
    publicationRevision: {
      findUnique,
      findMany: jest.fn().mockResolvedValue([
        {
          revision: 1,
          createdOn: new Date(),
          trigger: 'publish',
          summary: {},
          deliveries: [{ eventId: 'private' }],
        },
      ]),
    },
  };
  const service = new PublishedDocsService(db as any, null, null);
  await expect(service.history(publicScope, 1)).rejects.toThrow('not found');
  expect(findUnique).not.toHaveBeenCalled();
  row.metadata.publicationOptions.shareHistory = true;
  expect(await service.history(publicScope, 1)).toEqual(content);
  expect(findUnique).toHaveBeenCalledWith({
    where: { publicationID_revision: { publicationID: 'one', revision: 1 } },
    select: { content: true },
  });
  expect(JSON.stringify(await service.history(publicScope))).not.toMatch(
    /deliveries|channelIDs|private/,
  );
  row.metadata.publicationOptions.shareHistory = false;
  await expect(service.history(publicScope, 1)).rejects.toThrow('not found');
  expect(
    JSON.stringify(await service.history({ owner: 'owner', id: doc.id })),
  ).toContain('deliveries');
});

it.each(['localhost', '127.0.0.1', '[::1]'])(
  'includes the document link on %s in both JSON and Feishu notifications',
  async (host) => {
    const base = `http://${host}:3517/`;
    const row = {
      publicationID: 'one',
      publication: { creatorUid: 'owner', slug: 'orders', version: 'current' },
      revision: 1,
      trigger: 'publish',
      createdOn: new Date(),
      summary: revisionSummary([], content),
      content,
      deliveries: [{ eventId: 'a', channelID: 'group', status: 'pending', attempts: 0 }],
    };
    const db = {
      publicationRevision: {
        findFirst: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const deliverPublication = jest.fn().mockResolvedValue({ status: 'sent' });
    const worker = new PublicationNotifications(
      db as any,
      { deliverPublication } as any,
      { url: (path: string) => base + path } as any,
    );
    await worker.drain();
    const payload = deliverPublication.mock.calls[0][2];
    expect(payload.url).toBe(base + 'view/orders/current');
    const message = JSON.parse(feishuWebhookBody(payload, '100', 'secret'));
    expect(message.msg_type).toBe('interactive');
    expect(message.sign).toBeTruthy();
    expect(JSON.stringify(message.card)).toContain(payload.url);
    expect(payload.changes).toMatchObject([{ kind: 'request', action: 'added', name: 'Orders' }]);
    expect(payload.historyUrl).toBeUndefined();
  },
);

it('sends a summary with a link and keeps one event ID through temporary failures', async () => {
  const item: RevisionDelivery = {
    eventId: 'a',
    channelID: 'group',
    status: 'pending',
    attempts: 0,
  };
  const payload = revisionPayload(
    'one',
    'Orders',
    {
      trigger: 'refresh',
      summary: revisionSummary(content, content.slice(0, 1)),
      revision: 2,
      createdOn: '2026-12-14',
    },
    item.eventId,
    'web',
    'http://127.0.0.1:3517/view/orders/current',
    historyTree(content, content.slice(0, 1), true),
    true,
  );
  const text = feishuWebhookBody(payload, '100', 'secret');
  expect(text).toContain('?history=2');
  expect(text).toContain('移除 1');
  expect(text).toContain(payload.url);
  expect(text).not.toMatch(/private|original/);
  const send = jest
    .fn()
    .mockRejectedValueOnce({ retryable: true })
    .mockResolvedValueOnce(undefined);
  expect(await deliverRevision(item, send)).toMatchObject({
    attempts: 2,
    eventId: 'a',
    status: 'sent',
  });
});
