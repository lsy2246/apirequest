const records=db.table("channel_phases"), scope=db.scope();
const row=await records.findOne({scope,kind:"current"});
const saved=row?.value??{};
const result=(()=>{
// 同一条输入在每个渠道独立推进。失败仅一次，后续请求进入恢复阶段。
const s = saved,
  channel = request.headers["x-mock-channel-id"],
  n = (s[channel] || 0) + 1
s[channel] = n
const i = Math.min(n - 1, 4),
  phase = ["fast", "slow", "busy", "recover", "normal"][i]
const headers = { "content-type": "application/json", "x-mock-phase": phase }
if (i === 2)
  return {
    state: s,
    headers,
    statusCode: 503,
    body: {
      error: {
        type: "server_error",
        code: "upstream_error",
        message: "TS_MON_ERROR_busy",
      },
    },
  }
return {
  state: s,
  headers,
  delayMs: [100, 2500, 0, 800, 350][i],
  body: {
    id: "chatcmpl-lab-" + n,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: request.body.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "TS_MON_OK_" + phase },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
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
