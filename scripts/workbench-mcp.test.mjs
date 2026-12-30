import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../packages/apirequest-backend/package.json', import.meta.url))
require('reflect-metadata')
const { Test } = require('@nestjs/testing')
const { ConfigService } = require('@nestjs/config')
const { ConflictException, UnauthorizedException, VersioningType } = require('@nestjs/common')
const { ThrottlerBehindProxyGuard } = require('./dist/src/guards/throttler-behind-proxy.guard')
const { McpHttpController } = require('./dist/src/workbench-mcp/mcp-http.controller')
const { WorkbenchMcpService } = require('./dist/src/workbench-mcp/mcp.service')

const version = '2025-11-25'
const headers = {
  Authorization: 'Bearer fixture',
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
}
async function fixture(t) {
  const service = {
    permissions: [{ resource: 'collection', access: 'read' }, { resource: 'mock', access: 'write' }],
    prompt: 'Current guide',
    authorize: async token => {
      if (token !== 'fixture' || service.revoked) throw new UnauthorizedException()
      return { uid: 'owner', epoch: 'one', permissions: service.permissions }
    },
    instructions: async () => service.prompt,
    tool: async (name, args) => ({ name, args }),
  }
  const values = { VITE_BASE_URL: 'http://127.0.0.1:3000' }
  const module = await Test.createTestingModule({
    controllers: [McpHttpController],
    providers: [
      { provide: WorkbenchMcpService, useValue: service },
      { provide: ConfigService, useValue: { get: key => values[key] } },
    ],
  }).overrideGuard(ThrottlerBehindProxyGuard).useValue({ canActivate: () => true }).compile()
  const app = module.createNestApplication()
  app.enableVersioning({ type: VersioningType.URI })
  await app.listen(0, '127.0.0.1')
  t.after(() => app.close())
  const base = await app.getUrl()
  values.VITE_BACKEND_GQL_URL = base + '/graphql'
  const post = (body, custom = headers) => fetch(base + '/mcp', {
    method: 'POST', headers: custom, body: JSON.stringify(body),
  })
  const rpc = async (method, params = {}) => {
    const response = await post({ jsonrpc: '2.0', id: 0, method, params })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const data = await response.json()
    assert.equal(data.id, 0)
    assert.equal(data.jsonrpc, '2.0')
    return data
  }
  return { service, post, rpc, base }
}

test('native clients may omit Origin, but every POST requires a valid token', async t => {
  const { post, service } = await fixture(t)
  const msg = { jsonrpc: '2.0', id: 'one', method: 'ping' }
  assert.equal((await post(msg)).status, 200)
  assert.equal((await post(msg, { ...headers, Origin: 'https://untrusted.example' })).status, 403)
  assert.equal((await post(msg, { ...headers, Origin: 'http://127.0.0.1:3000' })).status, 200)
  const denied = await post(msg, { 'Content-Type': 'application/json', 'X-Workbench-Local': '1' })
  assert.equal(denied.status, 401)
  assert.equal(denied.headers.get('www-authenticate'), 'Bearer')
  service.revoked = true
  assert.equal((await post({ ...msg, method: 'tools/list' })).status, 401)
})

test('stateless Streamable HTTP negotiates JSON responses and accepts notifications without a body', async t => {
  const { base, post, rpc } = await fixture(t)
  const get = await fetch(base + '/mcp', { headers })
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  const init = await rpc('initialize', { protocolVersion: version })
  assert.equal(init.result.protocolVersion, version)
  assert.deepEqual(init.result.capabilities, { tools: {}, resources: {}, prompts: {} })
  const notification = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(notification.status, 202)
  assert.equal(await notification.text(), '')
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
  assert.equal((await post(ping, { ...headers, 'MCP-Protocol-Version': 'unsupported' })).status, 400)
  assert.equal((await post(ping, { ...headers, Accept: 'text/plain' })).status, 406)
  assert.equal((await post(ping, { ...headers, 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await post([ping])).status, 400)
  assert.equal((await post({ ...ping, id: null })).status, 400)
  assert.equal((await rpc('unknown')).error.code, -32601)
})

test('discovery scopes entity lists to current permissions without modifying the shared catalog', async t => {
  const { service, rpc } = await fixture(t)
  const list = async () => (await rpc('tools/list')).result.tools
  const tools = await list()
  const entities = name => tools.find(t => t.name === name).inputSchema.properties.items.items.properties.entity.enum
  assert.deepEqual(entities('workbench_get'), ['collection', 'mock'])
  assert.deepEqual(entities('workbench_propose_change'), ['mock'])
  assert.ok(!tools.some(t => /approve|policy|token|workbench_state/.test(t.name)))
  service.permissions = [{ resource: 'workspace', access: 'full' }, { resource: 'request', access: 'full' }]
  const full = await list()
  assert.ok(full.some(t => t.name === 'workbench_state'))
  assert.ok(full.some(t => t.name === 'workbench_cancel'))
  const meta = ['workbench_actions', 'workbench_help', 'workbench_state']
  assert.equal(full.filter(tool => !meta.includes(tool.name)).length, 7)
  for (const { name, inputSchema } of full) {
    if (meta.includes(name)) {
      assert.equal(inputSchema.properties.items, undefined)
      continue
    }
    assert.deepEqual(Object.keys(inputSchema.properties), ['items'])
    assert.deepEqual(inputSchema.required, ['items'])
    assert.equal(inputSchema.properties.items.minItems, 1)
  }
  assert.deepEqual(full.find(t => t.name === 'workbench_get').inputSchema.properties.items.items.properties.entity.enum, ['request'])
  service.permissions = [{ resource: 'collection', access: 'read' }]
  assert.ok(!(await list()).some(t => t.name === 'workbench_propose_change'))
})

test('initialization, resource reads and prompt requests use the current instructions', async t => {
  const { service, rpc } = await fixture(t)
  assert.equal((await rpc('initialize', { protocolVersion: version })).result.instructions, service.prompt)
  service.prompt = 'Updated guide'
  const { uri } = (await rpc('resources/list')).result.resources[0]
  const { name } = (await rpc('prompts/list')).result.prompts[0]
  assert.equal((await rpc('resources/read', { uri })).result.contents[0].text, service.prompt)
  assert.equal((await rpc('prompts/get', { name })).result.messages[0].content.text, service.prompt)
})

test('only catalog tools run, preserving tool data and separating protocol and tool errors', async t => {
  const { service, rpc } = await fixture(t)
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args })
  const result = (await call('workbench_list', { items: [{ entity: 'collection' }] })).result
  assert.equal(result.isError, false)
  assert.deepEqual(JSON.parse(result.content[0].text), { name: 'workbench_list', args: { items: [{ entity: 'collection' }] } })
  assert.equal((await call('approve')).error.code, -32602)
  assert.equal((await call('workbench_list', [])).error.code, -32602)
  service.tool = async () => { throw new ConflictException('Conflict') }
  const failed = (await call('workbench_list')).result
  assert.equal(failed.isError, true)
  assert.equal(failed.content[0].text, 'Conflict')
  service.tool = async () => { throw new Error('private exception') }
  assert.doesNotMatch(JSON.stringify(await call('workbench_list')), /private exception/)
})
