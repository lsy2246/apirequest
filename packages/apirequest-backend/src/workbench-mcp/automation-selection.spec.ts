import { McpDomainService } from './domain.service';
import { automationSelection } from './automation-selection';

jest.mock('src/utils', () => ({
  encrypt: (value: string) => value,
  decrypt: (value: string) => value,
}));

const request = (id: string, collectionID: string, ...cases: string[]) => ({
  id, collectionID, workbenchCases: { summary: cases.map(id => ({ id })) },
});

function workspace() {
  const folders = [
    { id: 'root', parentID: null },
    { id: 'login', parentID: 'root' },
    { id: 'users', parentID: 'root' },
  ];
  const requests = [
    request('sms', 'login', 'a'),
    request('password', 'login', 'b'),
    request('get', 'users', 'c', 'd'),
    request('edit', 'users', 'e'),
  ];
  const config = { selectedRequestIDs: ['sms', 'password', 'get'], selectedCaseIDs: ['a','b','c'] };
  const row = { id: 'plan', ownerUid: 'me', revision: 2, value: JSON.stringify({ config }) };
  const db = {
    userCollection: { findMany: jest.fn(async () => folders) },
    userRequest: { findMany: jest.fn(async () => requests) },
    workbenchConfig: {
      findMany: jest.fn(async ({where}) => where.id ? [] : [row]),
      findFirst: jest.fn(async () => row),
      updateMany: jest.fn(async ({data}) => { row.value = data.value; }),
    },
  };
  const domain = new McpDomainService(db as any, null, null, null, null);
  return { db, domain, folders, requests, config, row };
}

it('does not infer follow rules when reading explicit IDs', async () => {
  const { db, config } = workspace();
  const resolve = await automationSelection(db as any, 'me');
  expect(resolve(config)).toEqual(config);
});

it('captures complete groups on save, then resolves current IDs on list and execution reads', async () => {
  const { domain, db, requests, folders, row } = workspace();
  const resolve = await automationSelection(db as any, 'me');
  row.value = JSON.stringify({ config: resolve(JSON.parse(row.value).config, true) });
  expect(JSON.parse(row.value).config.followSelection).toEqual({
    folderIDs: ['login'], requestIDs: ['sms', 'password'],
  });
  folders.push({id: 'nested', parentID: 'login'});
  requests.push(request('oauth', 'nested', 'new'), request('remove', 'users', 'ignore'));
  requests[0] = request('sms', 'login', 'a', 'another');
  requests[2] = request('get', 'users', 'c', 'd', 'unselected');
  const current = await domain.get('automation', 'plan', 'me');
  expect(current.config.selectedRequestIDs).toEqual(['sms', 'password', 'get', 'oauth']);
  expect(current.config.selectedCaseIDs).toEqual(['a', 'b', 'c', 'new', 'another']);
  expect((await domain.list('automation', 'me')).items[0]).toEqual(current);
  expect(db.workbenchConfig.updateMany).not.toHaveBeenCalled();
  expect(JSON.parse(row.value).config.selectedCaseIDs).toEqual(['a', 'b', 'c']);
});

it('recalculates each level on edit, including selecting all cases one by one', async () => {
  const { db, config, requests } = workspace();
  const resolve = await automationSelection(db as any, 'me');
  const full = resolve({ ...config, selectedCaseIDs: ['a','b','c','d','e'],
    selectedRequestIDs: [...config.selectedRequestIDs, 'edit'] }, true);
  expect(full.followSelection.folderIDs).toContain('root');
  const partial = resolve({ ...full, selectedCaseIDs: ['a','b','c','e'] }, true);
  expect(partial.followSelection.folderIDs).toEqual(['login']);
  expect(partial.followSelection.requestIDs).toEqual(['sms','password','edit']);
  requests.push(request('new', 'root', 'skip'));
  requests[3] = request('edit', 'users', 'e', 'accept');
  const updated = (await automationSelection(db as any, 'me'))(partial);
  expect(updated.selectedCaseIDs).toEqual(['a','b','c','e','accept']);
});
