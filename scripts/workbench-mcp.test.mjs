import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHandler, instructions, tools, lineReader } from './workbench-mcp.mjs'
const env={APIREQUEST_MCP_TOKEN:'unit-test-only',APIREQUEST_BACKEND:'http://127.0.0.1:3171',APIREQUEST_ORIGIN:'http://127.0.0.1:3000'}
const initialize=h=>h({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}})
test('初始化、能力发现和未知方法',async()=>{
 const h=createHandler(env, async () => ({
   ok: true,
   json: async () => ({permissions:[{resource:'collection',access:'read'},{resource:'mock',access:'write'}]})
 }))
 assert.equal((await h({jsonrpc:'2.0',id:1,method:'tools/list'})).error.code,-32002)
 assert.equal((await initialize(h)).result.protocolVersion,'2025-11-25')
 const listed=(await h({jsonrpc:'2.0',id:2,method:'tools/list'})).result.tools
 assert.equal(listed.length,7)
 assert.deepEqual(listed.find(tool=>tool.name==='workbench_get').inputSchema.properties.entity.enum,['collection','mock'])
 assert.deepEqual(listed.find(tool=>tool.name==='workbench_propose_change').inputSchema.properties.entity.enum,['mock'])
 assert.equal((await h({jsonrpc:'2.0',id:3,method:'does/not/exist'})).error.code,-32601)
 assert.equal(await h({jsonrpc:'2.0',method:'notifications/initialized'}),null)
 assert.ok(!tools.some(t=>/approve|policy|token/.test(t.name)))
 assert.ok(listed.some(t=>t.name==="workbench_execute"))
})
test('只向配置的回环后端发送令牌，禁止重定向',async()=>{
 let calls=0
 const h=createHandler(env,async(url,opts)=>{calls++;assert.equal(url.hostname,'127.0.0.1');assert.equal(opts.headers.Authorization,'Bearer unit-test-only');assert.equal(opts.redirect,'error');return {ok:true,json:async()=>({items:[]})}})
 await initialize(h)
 const result=await h({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'workbench_list',arguments:{entity:'collection'}}})
 assert.equal(result.result.isError,false);assert.equal(calls,2)
})
test('初始化、提示词和指南获取最新说明，停用或令牌失效后不会复用旧内容', async () => {
 let current = instructions + '\n\n## Workspace owner instructions\n使用中文'
 const h = createHandler(env, async (_, options) => {
   assert.equal(JSON.parse(options.body).name, 'workbench_help')
   if (!current) return {ok:false,status:401,json:async()=>({})}
   return {ok:true,json:async()=>({instructions:current})}
 })
 assert.equal((await initialize(h)).result.instructions, current)
 const get = async (method, params) => (await h({jsonrpc:'2.0',id:2,method,params})).result
 const read = async () => (await get('resources/read',{uri:'apirequest://guide'})).contents[0].text
 const prompt = async () => (await get('prompts/get',{name:'manage-workbench'})).messages[0].content.text
 current += '，优先复用变量'
 assert.equal(await read(),current)
 assert.equal(await prompt(),current)
 current = instructions
 assert.equal(await prompt(),instructions)
 current = undefined
 assert.equal(await read(),instructions)
})
test('不受信任的地址和缺少令牌不会发出网络请求',async()=>{
 for(const config of [{...env,APIREQUEST_BACKEND:'https://untrusted.example'}, {...env,APIREQUEST_BACKEND:'http://user:password@127.0.0.1:3171'}, {...env,APIREQUEST_MCP_TOKEN:''}]){
 const h=createHandler(config,async()=>{throw new Error('Must not send')});await initialize(h)
 const result=await h({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'workbench_help'}})
 assert.equal(result.result.isError,true)
 assert.ok(!result.result.content[0].text.includes('unit-test-only'))
 }
})
test('远端失败作为工具错误返回，不伪装成功',async()=>{
 const h=createHandler(env,async()=>({ok:false,status:409,json:async()=>({message:'Conflict'})}));await initialize(h)
 const result=await h({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'workbench_help'}})
 assert.equal(result.result.isError,true);assert.equal(result.result.content[0].text,'Conflict')
})

test('工具发现后采用服务端桥接配置', async () => {
  const limits = { concurrency: 8, timeoutMs: 20000, inputChars: 1024 }
  const bridge = { concurrency: 13, timeoutMs: 33000, inputChars: 201 * 1024 * 1024 }
  const h = createHandler(env, async () => ({
    ok: true, json: async () => ({ permissions: [], bridge }),
  }), limits)
  await initialize(h)
  await h({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.deepEqual(limits, bridge)
})

test('授予读写与执行权限后可发现工作台与执行工具，读取字段不脱敏',async()=>{
 const permissions=[{resource:'workspace',access:'full'},{resource:'request',access:'full'}]
 const h=createHandler(env,async(_url,opts)=>{
  const {name}=JSON.parse(opts.body)
  return {ok:true,json:async()=>name==='workbench_help'?{permissions}:{value:'raw-business-value'}}
 })
 await initialize(h)
 const {result}=await h({jsonrpc:'2.0',id:2,method:'tools/list'})
 assert.deepEqual(result.tools.map(tool=>tool.name),tools.map(tool=>tool.name))
 assert.deepEqual(result.tools.find(tool=>tool.name==='workbench_propose_change').inputSchema.properties.entity.enum,['request'])
 const value=await h({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'workbench_execute',arguments:{action:'request.get',params:{id:'one'}}}})
 assert.equal(JSON.parse(value.result.content[0].text).value,'raw-business-value')
})

test('内网桥接只允许证书校验开启的同源私有 IPv4 HTTPS', async () => {
  const trusted = 'https://192.168.1.2:3300'
  async function probe(base, origin, extra = {}) {
    let sent = false
    const h = createHandler({ ...env, APIREQUEST_BACKEND: base, APIREQUEST_ORIGIN: origin, ...extra },
      async (url, options) => {
        sent = true
        assert.equal(url.origin, trusted)
        assert.equal(options.headers.Origin, trusted)
        assert.equal(options.redirect, 'error')
        return { ok: true, json: async () => ({}) }
      })
    await initialize(h)
    const { result } = await h({ jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'workbench_help'} })
    assert.equal(result.isError, !sent)
    return sent
  }
  assert.equal(await probe(trusted, trusted), true)
  for (const address of ['http://10.0.0.1', 'https://172.32.1.1', 'https://example.org',
    'https://192.168.example.org', 'https://169.254.169.254', trusted + '/path', trusted + '?a=1'])
    assert.equal(await probe(address, address), false)
  assert.equal(await probe(trusted, 'https://192.168.1.2:3301'), false)
  assert.equal(await probe(trusted, undefined), false)
  assert.equal(await probe(trusted, trusted, { NODE_TLS_REJECT_UNAUTHORIZED: '0' }), false)
})

test('一次超长输入只拒绝当前行，后续调用和分段消息仍可读取', () => {
  const lines = []
  let errors = 0
  const feed = lineReader({ inputChars: 4 }, line => lines.push(line), () => errors++)
  feed('ok\n12345')
  feed('6789\nabcd\n12345\n')
  feed('pi')
  feed('ng\n')
  assert.deepEqual(lines, ['ok', 'abcd', 'ping'])
  assert.equal(errors, 2)
})
