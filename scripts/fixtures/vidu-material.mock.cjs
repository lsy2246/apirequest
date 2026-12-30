const records=db.table("vidu_material"), scope=db.scope();
const row=await records.findOne({scope,kind:"current"});
const saved=row?.value??{};
const result=(()=>{
// 工作台 HTTP 脚本。跨请求资源由当前规则保存，代理只提供必要的合成字段。
const { method, path, name, voice, audioCase, hasFile } = request.body || {}
const state = saved
if (!state) throw new Error("Mock state unavailable")
const bases = state.bases ??= {}
const voices = state.voices ??= []
const reply = (statusCode, body, save = false, lost = false) => ({
  statusCode,
  headers: {
    "content-type": "application/json",
    ...(lost ? { "x-mock-drop-after-commit": "1" } : {}),
  },
  body,
  ...(save ? { state } : {}),
})
const bad = () => reply(400, { message: "unsupported operation" })
const reject = () => reply(400, { code: 400, message: "mock asset rejected" }, true)
const full = () => reply(409, { message: "mock asset capacity reached" })
const removed = () => reply(200, { success: true }, true)
const list = items => reply(200, { items, total: items.length })
const validVoice = v => typeof v === "string" && /^tsv_[a-zA-Z0-9_-]{12}$/.test(v)
if (typeof path !== "string" || !path.startsWith("/live/v1/")) return bad()
const [kind, ...tail] = path.slice(9).split("/")
const [key, sub, id] = tail

if (kind === "voices") {
  if (!tail.length && method === "GET")
    return reply(200, { voices: voices.map(voice => ({ voice })), total: voices.length })
  if (tail.length !== 1) return bad()
  if (method === "DELETE" && validVoice(key)) {
    state.voices = voices.filter(v => v !== key)
    return removed()
  }
  if (key !== "clone" || method !== "POST" || !validVoice(voice)) return bad()
  if (audioCase === "reject") return reject()
  if (!voices.includes(voice)) {
    if (voices.length >= 256) return full()
    voices.push(voice)
  }
  return reply(200, { voice }, true)
}

if (kind !== "knowledge-bases") return bad()
function item(type) {
  if (typeof name !== "string" || name.length >= 300) return null
  const match = /\[((?:kb|doc)_[A-Za-z0-9-]{12,48})\]$/.exec(name)
  if (!match || !match[1].startsWith(type + "_")) return null
  return { id: "mock-" + match[1], name, status: "active" }
}
if (!tail.length) {
  if (method === "GET") return list(Object.values(bases).map(b => b.item))
  const kb = item("kb")
  if (method !== "POST" || !kb || !name.startsWith("QA-")) return bad()
  // 重放创建保留原库及文档，不能用新名称覆盖首次创建的资源。
  if (bases[kb.id]) return reply(200, bases[kb.id].item)
  if (Object.keys(bases).length >= 100) return full()
  bases[kb.id] = { item: kb, docs: {}, rejected: {} }
  return reply(200, kb, true)
}
if (!/^mock-kb_[a-zA-Z0-9-]{12,48}$/.test(key)) return bad()
if (tail.length === 1 && method === "DELETE") {
  delete bases[key]
  return removed()
}
const base = bases[key]
if (!base) return reply(404, { message: "knowledge base not found" })
if (tail.length === 1 && method === "GET") return reply(200, base.item)
if (sub !== "documents") return bad()
if (tail.length === 3 && method === "DELETE" && /^mock-doc_[a-zA-Z0-9-]{12,48}$/.test(id)) {
  delete base.docs[id]
  return removed()
}
if (tail.length !== 2) return bad()
const docs = Object.values(base.docs)
if (method === "GET") return list(docs)
const doc = item("doc")
if (method !== "POST" || !doc || hasFile !== true) return bad()
if (base.docs[doc.id]) return reply(409, { code: 409, message: "document already exists" })
if (docs.length >= 100) return full()
if (base.item.name.startsWith("QA-reject-") && !base.rejected[doc.id]) {
  if (Object.keys(base.rejected).length >= 100) return full()
  base.rejected[doc.id] = true
  return reject()
}
// 状态提交后代理才执行断连，重试查询可定位原件，重复写入返回冲突。
base.docs[doc.id] = doc
return reply(200, doc, true, base.item.name.startsWith("QA-lost-"))

})();
if(result && Object.hasOwn(result,"state")){
 const value=result.state;
 if(row)await records.update(row.id,{value},{ifVersion:row.version});
 else await records.insert({scope,kind:"current",value});
 delete result.state;
}
return result;
