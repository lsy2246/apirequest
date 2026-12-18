// 仅针对显式指定的隔离本地测试后端；不连接默认预览实例，也不调用真实上游。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
const base = process.env.MCP_TEST_BACKEND
if (!/^http:\/\/(?:127\.0\.0\.1|localhost):317[12]$/.test(base ?? '')) throw new Error('Set MCP_TEST_BACKEND to the isolated loopback test backend on port 3171 or 3172')
const headers = { Origin: base.includes('localhost') ? 'http://localhost:3001' : 'http://127.0.0.1:3000', 'Content-Type': 'application/json', 'X-Workbench-Local': '1' }
let token = '',tokenId='', child, count = 0
const check = (value, message) => { assert.ok(value, message); count++ }
const http = async (path, body, extra = {}) => {
 const response = await fetch(`${base}/v1/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...headers, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
 return { response, data: await response.json().catch(() => ({})) }
}
try {
 check((await http('workbench-mcp/state')).response.ok, 'local workspace works without a session cookie')
 const permissions=['collection','request','environment','automation','load_test','websocket','documentation','mock'].map(resource=>({resource,access:'full'}))
 const enabled = await http('workbench-mcp/tokens',{name:"MCP isolated transport",permissions})
 check(enabled.response.ok && enabled.data.token, 'isolated MCP token created')
 tokenId=enabled.data.token.id
 token = enabled.data.mcpServers.apirequest.env.APIREQUEST_MCP_TOKEN
 check((await http('workbench-mcp/tool', { name: 'workbench_help' })).response.status === 401, 'local workspace cannot replace MCP token')
 check((await http('workbench-mcp/tokens', { name:'denied',permissions }, { Authorization: `Bearer ${token}` })).response.status === 401, 'MCP token cannot administer access')
 check((await http('workbench-mcp/tool', { name: 'workbench_help' }, { Origin: 'https://untrusted.example', Authorization: `Bearer ${token}` })).response.status === 403, 'wrong origin rejected')
 child = spawn(process.execPath, [fileURLToPath(new URL('./workbench-mcp.mjs', import.meta.url))], { env: { ...process.env, APIREQUEST_BACKEND: base, APIREQUEST_MCP_TOKEN: token, APIREQUEST_ORIGIN: headers.Origin }, stdio: ['pipe', 'pipe', 'pipe'] })
 let buffer = '', sequence = 0
 const pending = new Map()
 child.stdout.setEncoding('utf8')
 child.stdout.on('data', data => { buffer += data; let end; while ((end = buffer.indexOf('\n')) >= 0) { const message = JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);pending.get(message.id)?.(message);pending.delete(message.id) } })
 const rpc = (method, params = {}) => new Promise((resolve,reject) => { const id=++sequence; const timer=setTimeout(()=>reject(new Error(`MCP timeout: ${method}`)),15000);pending.set(id,msg=>{clearTimeout(timer);msg.error?reject(new Error(msg.error.message)):resolve(msg.result)});child.stdin.write(JSON.stringify({ jsonrpc:'2.0', id, method, params })+'\n') })
 const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name:'local-integration',version:'1' } })
 check(init.capabilities.tools && init.instructions.includes('cannot approve'), 'MCP initialization describes approval boundary')
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
 check((await rpc('tools/list')).tools.some(tool => tool.name === 'workbench_execute'), 'self-describing MCP tool discovery')
 const call = async (name, args={}, error=false) => { const value=await rpc('tools/call',{name,arguments:args}); if (!error && value.isError) throw Error(name+" "+value.content[0].text); if (!error) check(!value.isError, `tool succeeded: ${name}`);return error?value:JSON.parse(value.content[0].text) }
 check((await call('workbench_help')).entities.length === 8, 'all configuration domains documented')
 check((await http('workbench-mcp/state')).data.approvalRequired === true, 'approval defaults to required')
 const propose = (entity, operation, data, id, key=randomUUID()) => call('workbench_propose_change',{entity,operation,data,id,idempotencyKey:key,reason:'本地隔离验收'})
 const decide = async (p,approve=true) => http(`workbench-mcp/proposals/${p.id}/decision`, {approve})
 const apply = async p => { const result=await decide(p);check(result.response.ok && result.data.status==='applied',`approved ${p.change.entity} ${p.change.operation}`);return result.data.result?.id }
 const get = (entity,id) => call('workbench_get',{entity,id})
 const baseline=(await call('workbench_list',{entity:'collection'})).items.length
 const proposal=await propose('collection','create',{title:'MCP 隔离验收',type:'REST'},undefined,'test-'+randomUUID())
 check((await call('workbench_list',{entity:'collection'})).items.length===baseline,'proposal does not mutate before approval')
 const duplicate=await call('workbench_propose_change',proposal.change)
 check(duplicate.id===proposal.id,'transport retry is idempotent')
 check((await http(`workbench-mcp/proposals/${proposal.id}/decision`,{approve:true},{Authorization:`Bearer ${token}`})).response.status===401,'MCP token cannot approve')
 const collection=await apply(proposal)
 check((await decide(proposal)).response.status===409,'approval cannot replay')
 const request=await apply(await propose('request','create',{title:'本地 HTTP',collectionID:collection,type:'REST',request:{endpoint:'http://127.0.0.1:3188/api/echo',method:'POST',headers:[{key:'Authorization',value:'Bearer mcp-only-test-secret',active:true,description:''}],body:{contentType:'application/json',body:'{"check":true}'}}}))
 const retrieved=await get('request',request)
 check(retrieved.data.request.headers[0].value==='Bearer mcp-only-test-secret','request preserves saved authorization')
 const rejected=await propose('request','update',{title:'不应生效'},request)
 check((await decide(rejected,false)).data.status==='rejected','owner can reject')
 check((await get('request',request)).data.title==='本地 HTTP','rejection leaves data unchanged')
 const stale=await propose('request','update',{title:'旧提案'},request)
 await apply(await propose('request','update',{title:'新配置'},request))
 check((await decide(stale)).response.status===409,'stale preview cannot overwrite a newer configuration')
 const environment=await apply(await propose('environment','create',{name:'MCP 环境',variables:[{key:'baseUrl',currentValue:'http://127.0.0.1:3188',initialValue:'http://127.0.0.1:3188',secret:false},{key:'testSecret',currentValue:'mcp-env-secret-value',initialValue:'mcp-env-secret-value',secret:true}]}))
 check((await get('environment',environment)).data.variables[1].currentValue==='mcp-env-secret-value','environment preserves saved values')
 const automation=await apply(await propose('automation','create',{name:'MCP 自动化',collectionID:collection,environmentID:environment,config:{iterations:2,delay:50}}))
 const load=await apply(await propose('load_test','create',{name:'MCP 压测',requestID:request,config:{mode:'requests',concurrency:2,requests:20,durationSeconds:10,timeoutMs:1000}}))
 await apply(await propose('load_test','update',{config:{concurrency:3}},load))
 check((await get('load_test',load)).data.config.concurrency===3,'plan supports a nested partial update')
 const websocket=await apply(await propose('websocket','create',{name:'MCP WebSocket',url:'ws://127.0.0.1:3188',protocols:['echo']}))
 const mock=await apply(await propose('mock','create',{name:'MCP Test Mock',kind:'collection'}))
 await apply(await propose('mock','update',{isActive:false},mock))
 check((await get('mock',mock)).data.isActive===false,'inactive Mock creation uses actual server settings')
 const doc=await apply(await propose('documentation','create',{title:'MCP 文档',collectionID:collection,version:'CURRENT',autoSync:true,metadata:{}}))
 await apply(await propose('documentation','update',{title:'MCP 文档更新'},doc))
 check((await get('documentation',doc)).data.title==='MCP 文档更新','documentation update is persisted')
 // 覆盖关闭审批后的策略边界、已排队变更和幂等重试。
 const queued = await propose('request','update',{title:'等待手工审批'},request)
 const policyPath = 'workbench-mcp/approval-policy'
 check((await http(policyPath,{required:false},{Authorization:`Bearer ${token}`})).response.status===401,'MCP token cannot change the approval policy')
 check((await http(policyPath,{required:false})).data.approvalRequired===false,'owner can allow automatic changes')
 check((await call('workbench_change_status',{proposalID:queued.id})).status==='pending','existing proposals remain pending')
 const mockAction=async(action,data)=>{
   const result=await call("workbench_execute",{action,params:{id:mock,...(data ? {data} : {})}})
   check(result.status==="applied",action+" "+JSON.stringify(result.error))
   return result.result
 }
 await mockAction("mock.start")
 for (const version of ["first","updated"]) {
   const state=(await get("mock",mock)).data
   await mockAction("mock.configure",{revision:state.revision,rules:[{
     id:"rule-0001",name:"MCP local",enabled:true,method:"GET",path:"/check",conditions:[],exhausted:"repeat_last",
     steps:[{action:"http",statusCode:200,body:version,headers:{"Content-Type":"text/plain"},delayMs:null,times:1,intervalMs:0,disconnectAfter:false}]
   }]})
   const reply=await fetch(base+"/mock/"+encodeURIComponent(state.subdomain)+"/check")
   const text=await reply.text()
   check(reply.ok && text===version,"live mock serves "+version+" "+reply.status+" "+text.slice(0,160))
 }
 await mockAction("mock.stop")
 const execution=await call("workbench_execute",{action:"request.run",params:{draft:retrieved.data.request,envs:{global:[],selected:[]}}})
 check(execution.status==="applied" && execution.result.taskId,"request accepted")
 const waitForTask=async taskId=>{
   for(let n=0;n<85;n++){
     const result=await call("workbench_task",{taskId})
     const status=result.automation?.status ?? result.status
     if(!["pending","running","queued","preparing"].includes(status)) return result
     await new Promise(resolve=>setTimeout(resolve,200))
   }
   throw new Error("Background run timed out")
 }
 const response=await waitForTask(execution.result.taskId)
 check(response.result?.status===200 && JSON.parse(Buffer.from(response.result.body,"base64").toString()).method==="POST","echo response is available")
 const slow=await call("workbench_execute",{action:"request.run",params:{
   draft:{...retrieved.data.request,endpoint:"http://127.0.0.1:3188/slow?delay=9000"},envs:{global:[],selected:[]}
 }})
 const active=async()=> (await (await fetch("http://127.0.0.1:3188/metrics")).json()).active
 const until=async predicate=>{
   for(let i=0;i<120;i++){
     if(predicate(await active()))return true
     await new Promise(resolve=>setTimeout(resolve,40))
   }
   return false
 }
 check(await until(n=>n>0),"the slow upstream has received a request")
 const stopped=await http("workbench-mcp/proposals/"+slow.id+"/task",{stop:true})
 check(stopped.data.status==="cancelled","owner can stop the task from its receipt")
 check(await until(n=>n===0),"upstream connection actually ended")
 check((await waitForTask(slow.result.taskId)).status==="cancelled","MCP sees owner cancellation")
 const run=await call("workbench_execute",{action:"automation.run",params:{planId:automation,environmentId:environment}})
 const report=await waitForTask(run.result.taskId)
 check(report.steps?.length===2,"two complete automation steps "+JSON.stringify({status:report.automation?.status,count:report.steps?.length,error:report.runError}))
 const loadReceipt=await call("workbench_execute",{action:"load_test.start",params:{name:"local",request:{url:"http://127.0.0.1:3188/api/echo",method:"GET",headers:{}},config:{mode:"requests",concurrency:1,requests:2,durationSeconds:10,timeoutMs:2000}}})
 const metrics=await waitForTask(loadReceipt.result.taskId)
 check(metrics.summary.completed===2 && !metrics.summary.failed,"real load requests completed")
 const autoKey = randomUUID()
 const autoInput = {name:'MCP 自动生效',url:'ws://127.0.0.1:3188'}
 const auto = await propose('websocket','create',autoInput,undefined,autoKey)
 check(auto.status==='applied' && auto.automatic===true,'ordinary changes apply and are recorded')
 const retry = await propose('websocket','create',autoInput,undefined,autoKey)
 check(retry.id===auto.id && retry.result.id===auto.result.id,'automatic writes are idempotent')
 const directUpdate = await propose('request','update',{title:'直接修改'},request)
 check(directUpdate.status==='applied' && (await get('request',request)).data.title==='直接修改','ordinary updates apply immediately')
 const directDoc = await propose('documentation','update',{title:'直接修改的文档'},doc)
 check(directDoc.status==='applied' && directDoc.automatic===true && (await get('documentation',doc)).data.title==='直接修改的文档','documentation changes apply immediately when approval is off')
 const deleteKey = randomUUID()
 const directDelete = await propose('websocket','delete',undefined,auto.result.id,deleteKey)
 check(directDelete.status==='applied' && directDelete.automatic===true,'deletions apply immediately when approval is off')
 const deleteRetry = await propose('websocket','delete',undefined,auto.result.id,deleteKey)
 check(deleteRetry.id===directDelete.id && deleteRetry.status==='applied','automatic deletion retries are idempotent')
 await decide(queued,false)
 check((await http(policyPath,{required:true})).data.approvalRequired===true,'owner can restore approval')
 const gqlCollection=await apply(await propose('collection','create',{title:'MCP GraphQL',type:'GQL'}))
 const gql=await apply(await propose('request','create',{title:'GraphQL 查询',collectionID:gqlCollection,type:'GQL',request:{url:'http://127.0.0.1:3188/graphql',query:'{ hello }',variables:'{}'}}))
 check((await get('request',gql)).data.type==='GQL','GraphQL request is supported')
 const invalid=await call('workbench_propose_change',{entity:'load_test',operation:'update',id:load,data:{config:{concurrency:999}},reason:'非法并发',idempotencyKey:randomUUID()},true)
 check(invalid.isError,'invalid concurrency is rejected before approval')
 const forged=await call('workbench_propose_change',{entity:'request',operation:'update',id:request,data:{userUid:'other'},reason:'伪造所有权',idempotencyKey:randomUUID()},true)
 check(forged.isError,'ownership fields are not writable')
 for(const [entity,id] of [['documentation',doc],['mock',mock],['automation',automation],['load_test',load],['websocket',websocket],['environment',environment],['request',gql],['collection',gqlCollection],['request',request],['collection',collection]]) await apply(await propose(entity,'delete',undefined,id))
 check((await call('workbench_list',{entity:'collection'})).items.length===baseline,'CRUD cleanup preserves preexisting collections')
 const pendingProposal=await propose('environment','create',{name:'撤销后不应执行'})
 await http('workbench-mcp/tokens/'+tokenId+'/delete',{})
 check((await decide(pendingProposal)).response.status===409,'revoking access invalidates pending proposals')
 check((await call('workbench_help',{},true)).isError,'revoked token is rejected')
 console.log(JSON.stringify({status:'passed',assertions:count,transport:'MCP stdio 2025-11-25',domains:8,backend:base},null,2))
} finally {
 if (token) await http('workbench-mcp/approval-policy',{required:true}).catch(()=>{})
 if (token) await http('workbench-mcp/tokens/'+tokenId+'/delete',{}).catch(()=>{})
 if(child && child.exitCode===null) { child.kill('SIGTERM');await new Promise(resolve=>{child.once('exit',resolve);setTimeout(()=>{child.kill('SIGKILL');resolve()},1500).unref()}) }
}
