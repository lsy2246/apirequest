import { projectSnapshot, snapshotTree } from './public-snapshot';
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
  endpoint: 'public/orders',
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
  expect(content[1].fields['请求头']).toContain('private-token');
  expect(JSON.stringify(content)).not.toMatch(/private-url|private-script/);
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

it('records a new snapshot exactly once and notifies only on content changes', async () => {
  const publication = projectSnapshot(doc.title, doc.documentTree, null, [], []);
  const create = jest.fn().mockResolvedValue({ createdOn: doc.updatedOn });
  const findFirst = jest.fn();
  const tx = { publicationRevision: { findFirst, create } } as any;
  await recordRevision(tx, doc.id, content, 'publish', options, publication);
  expect(findFirst).not.toHaveBeenCalled();
  expect(create.mock.calls[0][0].data).toMatchObject({
    revision: 1, trigger: 'publish', publicHash: publication.hash,
  });
  findFirst.mockResolvedValue({ ...create.mock.calls[0][0].data, createdOn: doc.updatedOn });
  expect(await recordRevision(tx, doc.id, content, 'refresh', options, publication))
    .toMatchObject({ revision: 1, changed: false });
  expect(create).toHaveBeenCalledTimes(1);
  const changed = projectSnapshot(doc.title, { ...doc.documentTree, requests: [] }, null, [], []);
  await recordRevision(tx, doc.id, content.slice(0, 1), 'refresh', options, changed);
  expect(create.mock.calls[1][0].data).toMatchObject({
    revision: 2, summary: { removed: 1 }, pending: true,
    deliveries: [{ channelID: 'group', status: 'pending' }],
  });
});

it('verifies live permission on every public request and scopes the revision to the resolved document', async () => {
  const publicScope = { slug: 's' };
  const row = {
    ...doc,
    metadata: { ...doc.metadata, publicationOptions: { ...options } },
  };
  const findUnique = jest.fn().mockResolvedValue({ content });
  const db = {
    publishedDocs: { findUnique: jest.fn().mockResolvedValue(row), findFirst: jest.fn().mockResolvedValue(row) },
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
      publication: { creatorUid: 'owner', slug: 'orders' },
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
    expect(payload.url).toBe(base + 'view/orders');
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
      hash: '8f3a21bc1234567890abcdef',
    },
    item.eventId,
    'web',
    'http://127.0.0.1:3517/view/orders',
    historyTree(content, content.slice(0, 1), true),
    true,
  );
  const text = feishuWebhookBody(payload, '100', 'secret');
  expect(text).toContain('/view/orders/8f3a21bc1234567890abcdef');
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

it('按共享开关和唯一 Hash 匹配公开快照，关闭、冲突及缺失时回到最新发布', async () => {
  const row = { ...doc, slug: 'demo', metadata: { ...doc.metadata, publicationOptions: { ...options } } };
  const groupBy = jest.fn();
  const publication = projectSnapshot(doc.title, doc.documentTree, null, [], []);
  const findFirst = jest.fn().mockResolvedValue({
    publicSnapshot: publication.snapshot, publicHash: publication.hash, createdOn: doc.updatedOn,
  });
  const db = {
    publishedDocs: { findFirst: jest.fn().mockResolvedValue(row), findUnique: jest.fn().mockResolvedValue(row) },
    publicationRevision: { groupBy, findFirst },
  };
  const service = new PublishedDocsService(db as never, null, null);
  const current = await service.publicJSONText('demo', 'latest');
  expect(publication.hash).toMatch(/^[a-f0-9]{24}$/);
  expect(JSON.parse(current)).toMatchObject({
    name: 'API', folders: [], documents: [{ id: 'orders', name: 'Orders', content: expect.stringContaining('private-token') }],
  });
  expect(JSON.stringify(current)).not.toMatch(/private-url|private-script/);
  const prefix = '8f3a21bc';
  expect(await service.publicJSONText('demo', prefix)).toEqual(current);
  expect(groupBy).not.toHaveBeenCalled();
  row.metadata.publicationOptions.shareHistory = true;
  const publicHash = prefix + '1234567890abcdef';
  groupBy.mockResolvedValue([{ publicHash }]);
  const historical = { markdownSnapshot: '# Old', publicSnapshot: { ...publication.snapshot, title: 'Old', name: 'Old' }, createdOn: new Date() };
  findFirst.mockResolvedValueOnce(historical).mockResolvedValueOnce(historical);
  const old = await service.publicJSONText('demo', prefix);
  expect(JSON.parse(old).name).toBe('Old');
  expect(old).not.toContain('# Old');
  expect(await service.publishedOutline('demo', publicHash)).toMatchObject({ right: { title: 'Old' } });
  row.metadata.publicationOptions.shareHistory = false;
  expect(await service.publicJSONText('demo', prefix)).toEqual(current);
  row.metadata.publicationOptions.shareHistory = true;
  findFirst.mockResolvedValueOnce(null);
  expect(await service.publicJSONText('demo', prefix)).toEqual(current);
  groupBy.mockResolvedValue([{ publicHash }, { publicHash: prefix + 'a'.repeat(16) }]);
  expect(await service.publicJSONText('demo', prefix)).toEqual(current);
});

it('修改地址只更新当前发布，冲突和非法地址不会覆盖其他文档', async () => {
  const row = { ...doc, slug: 'before' };
  const db = {
    publishedDocs: {
      findUnique: jest.fn().mockResolvedValue(row),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const service = new PublishedDocsService(db as never, null, { url: (s: string) => '/' + s } as never);
  const change = (slug: string) => service.updateOptions('owner', doc.id, { ...options, slug });
  for (const name of ['', 'a.json', 'x/y', 'a?key=1', 'a'.repeat(65)]) {
    await expect(change(name)).rejects.toThrow('发布地址');
  }
  expect(db.publishedDocs.updateMany).not.toHaveBeenCalled();
  await expect(change('a')).resolves.toMatchObject({ url: '/view/a' });
  const saved = db.publishedDocs.updateMany.mock.calls[0][0];
  expect(saved.where).toMatchObject({ id: doc.id, creatorUid: 'owner', updatedOn: row.updatedOn });
  expect(saved.data).toEqual({ metadata: doc.metadata, slug: 'a' });
  db.publishedDocs.findFirst.mockResolvedValueOnce({ id: 'other' });
  await expect(change('taken')).rejects.toThrow('已被使用');
  expect(db.publishedDocs.updateMany).toHaveBeenCalledTimes(1);
  db.publishedDocs.updateMany.mockRejectedValueOnce({ code: 'P2002' });
  await expect(change('concurrent')).rejects.toThrow('已被使用');
});

it('相同快照复用缓存和修订，不产生重复通知', async () => {
  const publication = projectSnapshot(doc.title, doc.documentTree as any, null, [], doc.metadata.variableSettings);
  const previous = {
    revision: 7, content, publicHash: publication.hash,
    publicSnapshot: publication.snapshot,
    createdOn: new Date(),
  };
  const db = {
    publishedDocs: { findUnique: jest.fn().mockResolvedValue(doc) },
    publicationRevision: {
      findFirst: jest.fn().mockResolvedValue(previous),
      create: jest.fn(),
    },
  };
  const service = new PublishedDocsService(db as never, null, null);
  const read = () => service.publicJSONText('demo', 'latest');
  const [a, b] = await Promise.all([read(), read()]);
  expect(JSON.parse(a).documents[0].id).toBe('orders');
  expect(b).toBe(a);
  expect(await read()).toBe(a);
  expect(db.publishedDocs.findUnique).toHaveBeenCalledTimes(1);
  expect(db.publishedDocs.findUnique).toHaveBeenCalledWith(expect.objectContaining({
    omit: { documentTree: true, environmentVariables: true },
  }));
  expect(db.publicationRevision.findFirst).toHaveBeenCalledTimes(1);
  const result = await recordRevision(db as any, doc.id, content, 'refresh', options, publication);
  expect(result).toEqual({ changed: false, revision: 7, publicHash: previous.publicHash, createdOn: previous.createdOn });
  expect(db.publicationRevision.create).not.toHaveBeenCalled();
});

it('GraphQL 发布只保留接口定义的查询和变量', async () => {
  const { getDefaultGQLRequest, designSnapshot, LATEST_RESPONSE_NAME } = await import('@apirequest/data');
  const base = {
    ...getDefaultGQLRequest(), id: 'gql', query: 'query A { id }', url: 'https://gql.test/',
    headers: [{ key: 'Authorization', value: 'Bearer example', active: true, description: '' }],
    preRequestScript: 'private-script', auth: { authType: 'bearer', authActive: true, token: 'private-token' },
  };
  const sample = {
    code: 200, name: 'Order', status: 'OK', headers: [], body: '{"key": "example"}',
    originalRequest: { ...base, query: 'query B { name }', variables: '{"id": 3}' },
  };
  const tree = designSnapshot({ id: 'root', name: 'Example', folders: [], requests: [{
    ...base, responses: { order: sample, [LATEST_RESPONSE_NAME]: { ...sample, body: 'private-last' } },
  }] });
  const { snapshot } = projectSnapshot('Example', tree, null, [], []);
  const value = snapshotTree(snapshot).requests[0];
  expect(value.query).toBe(base.query);
  expect(value.variables).toBe(base.variables);
  expect(value.responses.order.body).toBe(sample.body);
  expect(JSON.stringify([snapshot, tree])).not.toMatch(/originalRequest|query B/);
  expect(JSON.stringify([snapshot, tree])).not.toContain('private-');
});
