const records=db.table("cache_lifecycle"), scope=db.scope();
const row=await records.findOne({scope,kind:"current"});
const saved=row?.value??{};
const result=(()=>{
// 只记录测试前缀和写入时间。最后一段模拟经过秒数，无须让自动化等待半小时。
const b = request.body,
  [, prefix, suffix, offset] = b.messages[0].content.split(":")
const now = Date.now() + Number(offset) * 1000,
  s = saved
const k = JSON.stringify([request.headers["x-mock-channel-id"], b.model, prefix]),
  last = s[k]
const hit = last && now >= last.at && now - last.at < 1800000
const r = hit ? (last.suffix === suffix ? 1024 : 768) : 0,
  w = 1024 - r
if (!hit || w) s[k] = { at: now, suffix }
if (Object.keys(s).length > 256) delete s[Object.keys(s)[0]]
const t = 1056,
  c = 16
return {
  state: s,
  headers: { "content-type": "application/json" },
  body: {
    id: "chatcmpl-lab-cache",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: b.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "cache-" + r + "-" + w },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: t,
      completion_tokens: c,
      total_tokens: t + c,
      prompt_tokens_details: {
        cached_tokens: r,
        text_tokens: t,
        cache_write_tokens: w,
        cache_write_tokens_details: { ttl_30m_tokens: w, ttl_12h_tokens: 0 },
        cached_tokens_details: { text_tokens: r },
      },
    },
  },
}

})();
if(result && Object.hasOwn(result,"state")){
 const value=result.state;
 if(row)await records.update(row.id,{value},{ifVersion:row.version});
 else await records.insert({scope,kind:"current",value});
 delete result.state;
}
return result;
