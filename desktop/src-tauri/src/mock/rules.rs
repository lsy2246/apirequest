use super::advanced;
use super::engine::*;
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use futures_util::{SinkExt, StreamExt};
use http_body_util::{StreamBody, combinators::UnsyncBoxBody};
use hyper::body::Frame;
use std::io;
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        Message,
        handshake::server::create_response,
        protocol::{CloseFrame, Role, frame::coding::CloseCode},
    },
};

pub type Body = UnsyncBoxBody<Bytes, io::Error>;
pub fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into())
        .map_err(|never| match never {})
        .boxed_unsync()
}
pub fn plain(status: StatusCode, message: &str) -> Response<Body> {
    let mut response = Response::new(full(Bytes::copy_from_slice(message.as_bytes())));
    *response.status_mut() = status;
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
    response
}
fn entry(namespace: &str, key: &str, value: Value) -> StoreEntry {
    StoreEntry {
        scope: "local".into(),
        namespace: namespace.into(),
        key: key.into(),
        value,
    }
}
pub(super) struct LiveRules {
    config: Value,
    plan: Vec<CompiledRule>,
    progress: std::sync::RwLock<Value>,
    locks: Mutex<std::collections::HashMap<String, std::sync::Weak<Mutex<()>>>>,
}

fn progress_namespace(id: &str) -> String {
    format!("mock-progress-{id}")
}
fn progress_entry(id: &str, kind: &str, key: &str, value: &Value) -> StoreEntry {
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(format!("{kind}:{key}").as_bytes()));
    entry(
        &progress_namespace(id),
        &digest,
        json!({"kind":kind,"key":key,"value":value}),
    )
}
fn progress_rows(service: &MockService, id: &str) -> CommandResult<Vec<Value>> {
    service
        .workspace
        .store_page_without("local", &progress_namespace(id), 0, i64::MAX as usize, &[])
        .map_err(|e| e.to_string())
}
// Management operations already hold changes.write(). Replace config and
// counters in one SQLite transaction, including both sides of a rule move.
fn batch(
    service: &MockService,
    mut entries: Vec<StoreEntry>,
    mut remove: Vec<(String, String, String)>,
) -> CommandResult<()> {
    let mut changed: Vec<_> = remove
        .iter()
        .filter(|(_, ns, _)| ns == "mock-rules")
        .map(|(_, _, key)| key.clone())
        .collect();
    let mut runtime = Vec::new();
    for item in entries
        .iter_mut()
        .filter(|item| item.namespace == "mock-rules")
    {
        changed.push(item.key.clone());
        for kind in ["hits", "states"] {
            if let Some(values) = item.value.as_object_mut().and_then(|o| o.remove(kind)) {
                for (key, value) in values.as_object().into_iter().flatten() {
                    runtime.push(progress_entry(&item.key, kind, key, value));
                }
            }
        }
    }
    if !changed.is_empty() {
        let keep: std::collections::HashSet<_> =
            runtime.iter().map(|r| (&r.namespace, &r.key)).collect();
        for id in changed {
            service.plans.lock().map_err(|e| e.to_string())?.remove(&id);
            for row in progress_rows(service, &id)? {
                let old = progress_entry(&id, text(&row, "kind"), text(&row, "key"), &row["value"]);
                if !keep.contains(&(&old.namespace, &old.key)) {
                    remove.push((old.scope, old.namespace, old.key));
                }
            }
        }
    }
    entries.extend(runtime);
    service
        .workspace
        .store_batch(&entries, &remove)
        .map_err(|e| e.to_string())
}

fn state(service: &MockService, id: &str) -> CommandResult<Value> {
    let mut state =
        read::<Value>(&service.workspace, "mock-rules", id)?.ok_or("Mock service not found")?;
    state["hits"] = json!({});
    state["states"] = json!({});
    for row in progress_rows(service, id)? {
        state[text(&row, "kind")][text(&row, "key")] = row["value"].clone();
    }
    Ok(state)
}

fn live_rules(service: &MockService, id: &str) -> CommandResult<Arc<LiveRules>> {
    if let Some(plan) = service
        .plans
        .lock()
        .map_err(|e| e.to_string())?
        .get(id)
        .cloned()
    {
        return Ok(plan);
    }
    let mut config = state(service, id)?;
    let plan = compile(&config);
    let progress = std::sync::RwLock::new(
        json!({"hits":config["hits"].take(),"states":config["states"].take()}),
    );
    let mut cache = service.plans.lock().map_err(|e| e.to_string())?;
    Ok(cache
        .entry(id.to_owned())
        .or_insert_with(|| {
            Arc::new(LiveRules {
                config,
                plan,
                progress,
                locks: Mutex::default(),
            })
        })
        .clone())
}

fn match_live(service: &MockService, id: &str, request: &Value) -> CommandResult<(Value, Value)> {
    let start = Instant::now();
    let guard = service.changes.read().map_err(|e| e.to_string())?;
    if !service
        .servers()?
        .iter()
        .any(|s| s.id == id && s.is_active && s.collection_id.is_empty())
    {
        return Err("Mock server stopped".into());
    }
    let live = live_rules(service, id)?;
    // Expensive conditions run concurrently. SQLite has a single writer.
    let config_ms = start.elapsed().as_secs_f64() * 1000.0;
    let rows = prepare(&live.config, &live.plan, request);
    let mut dependencies = std::collections::BTreeSet::new();
    let mut candidates = Vec::new();
    let mut keys = Vec::new();
    let mut guaranteed = false;
    for row in &rows {
        if !guaranteed && row.eligible(request["protocol"] == "websocket") {
            row.dependencies(&mut dependencies);
            candidates.push(row);
            keys.push(row);
            guaranteed = row.guaranteed();
        } else if row.needs_snapshot() {
            keys.push(row);
        }
    }
    let prepared = Instant::now();
    let waited;
    let (before, mut result) = {
        // BTreeSet enforces the same lock order for overlapping scenarios.
        // Never keep the registry or progress map locked across SQLite I/O.
        let locks: Vec<_> = {
            let mut registry = live.locks.lock().map_err(|e| e.to_string())?;
            registry.retain(|_, weak| weak.strong_count() > 0);
            dependencies
                .into_iter()
                .map(|key| {
                    let weak = registry.entry(key).or_default();
                    weak.upgrade().unwrap_or_else(|| {
                        let lock = Arc::new(Mutex::new(()));
                        *weak = Arc::downgrade(&lock);
                        lock
                    })
                })
                .collect()
        };
        let _held = locks
            .iter()
            .map(|lock| lock.lock().map_err(|e| e.to_string()))
            .collect::<CommandResult<Vec<_>>>()?;
        waited = prepared.elapsed().as_secs_f64() * 1000.0;
        let before = {
            let current = live.progress.read().map_err(|e| e.to_string())?;
            snapshot(&keys, &current)
        };
        let result = decide(candidates.iter().copied(), &before, request, false);
        let selection = &result["selection"];
        if !selection.is_null() {
            let mut writes = vec![progress_entry(
                id,
                "hits",
                text(selection, "hitKey"),
                &selection["hit"],
            )];
            let scenario = &selection["rule"]["scenario"];
            if !text(scenario, "nextState").is_empty() {
                writes.push(progress_entry(
                    id,
                    "states",
                    text(selection, "stateKey"),
                    &scenario["nextState"],
                ));
            }
            service
                .workspace
                .store_batch(&writes, &[])
                .map_err(|e| e.to_string())?;
            let mut current = live.progress.write().map_err(|e| e.to_string())?;
            advance(&mut current, selection);
        }
        (before, result)
    };
    drop(guard);
    let trace_start = Instant::now();
    result["trace"] = decide(rows.iter(), &before, request, true)["trace"].take();
    result["metrics"] = json!({
        "rules":rows.len(),"candidates":candidates.len(),"configMs":config_ms,
        "prepareMs":prepared.duration_since(start).as_secs_f64()*1000.0-config_ms,
        "lockWaitMs":waited,
        "allocateMs":trace_start.duration_since(prepared).as_secs_f64()*1000.0,
        "traceMs":trace_start.elapsed().as_secs_f64()*1000.0
    });
    Ok((json!({"options":live.config["options"]}), result))
}
fn server_view(service: &MockService, server: &Server, state: &Value) -> CommandResult<Value> {
    let mut view = summary(state);
    view["id"] = json!(server.id);
    view["name"] = json!(server.name);
    view["isActive"] = json!(server.is_active);
    view["url"] = json!(format!(
        "http://127.0.0.1:{}/mock/{}",
        service.port()?,
        server.id
    ));
    Ok(view)
}
fn namespace(id: &str) -> String {
    format!("mock-traffic-{id}")
}
fn record(service: &MockService, id: &str, mut log: Value) -> CommandResult<()> {
    let _guard = service.changes.read().map_err(|e| e.to_string())?;
    if !service.servers()?.iter().any(|server| server.id == id) {
        return Ok(());
    }

    let millis = OffsetDateTime::parse(text(&log, "executedAt"), &Rfc3339)
        .unwrap_or_else(|_| OffsetDateTime::now_utc())
        .unix_timestamp_nanos()
        / 1_000_000;
    let log_id = format!("{millis:016}-{}", Uuid::new_v4());
    log["id"] = json!(log_id);
    log["mockServerID"] = json!(id);
    write(&service.workspace, &namespace(id), &log_id, log)?;
    crate::realtime::notify("mock");
    Ok(())
}
fn records(service: &MockService, id: &str, skip: usize, take: usize) -> CommandResult<Vec<Value>> {
    service
        .workspace
        .store_page_without(
            "local",
            &namespace(id),
            skip,
            take,
            &[
                "$.responseBody",
                "$.requestBody",
                "$.requestHeaders",
                "$.requestQuery",
                "$.mockMatch.rawRequestBase64",
                "$.mockMatch.trace",
            ],
        )
        .map_err(|e| e.to_string())
}
fn log_removals(service: &MockService, id: &str) -> CommandResult<Vec<(String, String, String)>> {
    let mut skip = 0;
    let mut remove = Vec::new();
    loop {
        let page = records(service, id, skip, 1000)?;
        let len = page.len();
        remove.extend(
            page.iter()
                .map(|log| ("local".into(), namespace(id), text(log, "id").into())),
        );
        if len < 1000 {
            break;
        }
        skip += len;
    }
    Ok(remove)
}
fn log(service: &MockService, id: &str, log_id: &str) -> CommandResult<Value> {
    read::<Value>(&service.workspace, &namespace(id), log_id)?
        .ok_or("Mock request not found".into())
}
fn capture(log: &Value) -> CommandResult<Value> {
    use std::io::Read;
    if log["mockMatch"]["bodyTruncated"] == true || log["mockMatch"]["requestTruncated"] == true {
        return Err("Recording is incomplete".into());
    }
    if log["responseBody"].is_null() || number(log, "responseStatus", 0) < 200 {
        return Err("Recording has no reusable HTTP response".into());
    }
    let mut decoded = log.clone();
    let encoding = text(&log["responseHeaders"], "content-encoding");
    if !encoding.is_empty() && encoding != "identity" {
        let bytes = B64
            .decode(text(&log["responseBody"], "data"))
            .map_err(|_| bad("encoded recording"))?;
        let mut decoder: Box<dyn Read> = match encoding {
            "gzip" => Box::new(flate2::read::GzDecoder::new(bytes.as_slice())),
            "deflate" => Box::new(flate2::read::ZlibDecoder::new(bytes.as_slice())),
            "br" => Box::new(brotli::Decompressor::new(bytes.as_slice(), 4096)),
            _ => return Err(bad("unsupported content encoding")),
        };
        let mut bytes = Vec::new();
        decoder
            .read_to_end(&mut bytes)
            .map_err(|_| bad("encoded recording"))?;
        decoded["responseBody"] =
            record_body(&bytes, text(&log["responseHeaders"], "content-type"));
        decoded["responseHeaders"]
            .as_object_mut()
            .unwrap()
            .remove("content-encoding");
    }
    let log = &decoded;
    let binary = log["responseBody"]["encoding"] == "base64";
    let mut headers = json!({});
    for (k, v) in log["responseHeaders"].as_object().into_iter().flatten() {
        if !protected(k)
            && !matches!(
                k.as_str(),
                "set-cookie"
                    | "content-disposition"
                    | "content-security-policy"
                    | "x-frame-options"
                    | "x-content-type-options"
            )
        {
            headers[k] = v.clone()
        }
    }
    let content = text(&headers, "content-type");
    let action = if binary {
        "file"
    } else if content.contains("text/event-stream") {
        "sse"
    } else {
        "http"
    };
    let file = if binary {
        json!({"name":"response.bin","contentType":if content.is_empty(){"application/octet-stream"}else{content.split(';').next().unwrap()},"data":log["responseBody"]["data"],"disposition":"inline"})
    } else {
        Value::Null
    };
    let rows = parse_rules(
        &json!([{"id":Uuid::new_v4().to_string(),"name":format!("{} {}",text(log,"requestMethod"),text(log,"requestPath")),"enabled":true,"method":log["requestMethod"],"path":log["requestPath"],"conditions":[],"exhausted":"repeat_last","steps":[{"action":action,"statusCode":log["responseStatus"],"body":if binary{"".into()}else{display(&log["responseBody"])},"headers":headers,"cookies":if log["responseHeaders"]["set-cookie"].is_array(){log["responseHeaders"]["set-cookie"].clone()}else if let Some(v)=log["responseHeaders"]["set-cookie"].as_str(){json!([v])}else{json!([])},"delayMs":0,"times":1,"intervalMs":0,"file":file}]}]),
    )?;
    Ok(rows[0].clone())
}
impl MockService {
    fn rules_command(&self, path: &str, data: Value, write_request: bool) -> CommandResult<Value> {
        let url = url::Url::parse(&format!(
            "http://mock.local/{}",
            path.trim_start_matches('/')
        ))
        .map_err(|e| e.to_string())?;
        let parts: Vec<_> = url
            .path()
            .trim_matches('/')
            .split('/')
            .filter(|v| !v.is_empty())
            .collect();
        let _read = if write_request {
            None
        } else {
            Some(self.changes.read().map_err(|e| e.to_string())?)
        };
        let _lock = if write_request {
            Some(self.changes.write().map_err(|e| e.to_string())?)
        } else {
            None
        };
        let mut servers = self.servers()?;
        if parts.as_slice() == ["inspect"] && write_request {
            let current =
                json!({"revision":0,"rules":parse_rules(&data["rules"])?,"hits":{},"states":{}});
            let request = normalize(data.get("request").unwrap_or(&data))?;
            drop(_lock);
            let mut result = explain(&current, &request);
            if !result["selection"].is_null() {
                result["selection"]["step"] = advanced::preview_step(
                    &result["selection"]["step"],
                    &request,
                    &result["selection"]["params"],crate::tables::mock_memory(&self.workspace)?,
                )?;
            }
            return Ok(result);
        }
        if parts.is_empty() {
            if !write_request {
                return Ok(json!(
                    servers
                        .iter()
                        .filter(|server| server.collection_id.is_empty())
                        .filter_map(|server| state(self, &server.id)
                            .ok()
                            .and_then(|state| server_view(self, server, &state).ok()))
                        .collect::<Vec<_>>()
                ));
            }
            let name = text(&data, "name").trim();
            if name.is_empty() || name.chars().any(char::is_control) {
                return Err(bad("name"));
            }
            let kind = if data["kind"].is_null() {
                "collection"
            } else {
                text(&data, "kind")
            };
            if !matches!(kind, "single" | "collection") {
                return Err(bad("kind"));
            }
            let now = timestamp();
            let server = Server {
                id: Uuid::new_v4().simple().to_string(),
                name: name.into(),
                collection_id: String::new(),
                collection_name: name.into(),
                store_scope: "local".into(),
                delay_in_ms: 0,
                is_public: true,
                is_active: data["isActive"].as_bool().unwrap_or(true),
                access_key: Uuid::new_v4().simple().to_string(),
                created_on: now.clone(),
                updated_on: now,
            };
            let initial = if let Some(rules) = data.get("rules") {
                let rules = parse_rules(rules)?;
                if kind == "single" && rules.as_array().unwrap().len() != 1 {
                    return Err("A single Mock must contain exactly one rule".into());
                }
                rules
            } else if kind == "single" {
                parse_rules(
                    &json!([{"id":Uuid::new_v4().to_string(),"name":name,"enabled":true,"method":"GET","path":"/hello","conditions":[],"exhausted":"repeat_last","steps":[{"action":"http","intervalMs":0,"disconnectAfter":false,"times":1,"statusCode":200,"delayMs":null,"headers":{},"body":"{}"}]}]),
                )?
            } else {
                json!([])
            };
            let rules = json!({"kind":kind,"revision":0,"rules":initial,"hits":{},"states":{},"options":options(&data["options"])?});
            let result = server_view(self, &server, &rules)?;
            servers.push(server.clone());
            batch(
                self,
                vec![
                    entry("mock", "servers", json!(servers)),
                    entry("mock-rules", &server.id, rules),
                ],
                vec![],
            )?;
            crate::realtime::notify("mock");
            return Ok(result);
        }
        let id = parts[0];
        let index = servers
            .iter()
            .position(|s| s.id == id && s.collection_id.is_empty())
            .ok_or("Mock service not found")?;
        let mut current = state(self, id)?;
        let action = parts.get(1).copied().unwrap_or_default();
        if action.is_empty() {
            if !write_request {
                if url.query() == Some("full") {
                    let mut full = json!(servers[index]);
                    if let (Some(fields), Some(state)) = (full.as_object_mut(), current.as_object())
                    {
                        fields.extend(state.clone());
                    }
                    return Ok(full);
                }
                return Ok(current);
            }
            if data["revision"] != current["revision"] {
                return Err("Mock rules changed. Refresh before saving.".into());
            }
            let rules = parse_rules(&data["rules"])?;
            if current["kind"] == "single" && rules.as_array().unwrap().len() != 1 {
                return Err("A single Mock must contain exactly one rule".into());
            }
            current["rules"] = parse_rules(&current["rules"])?;
            let mut hits = json!({});
            for rule in rules.as_array().unwrap() {
                if let Some(old) = current["rules"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| r["id"] == rule["id"])
                {
                    let mut old = old.clone();
                    let mut new = rule.clone();
                    old["enabled"] = json!(true);
                    new["enabled"] = json!(true);
                    if old == new {
                        for (key, hit) in current["hits"].as_object().into_iter().flatten() {
                            if key.split('|').next() == rule["id"].as_str() {
                                hits[key] = hit.clone();
                            }
                        }
                    }
                }
            }
            current["rules"] = rules;
            current["hits"] = hits;
            current["revision"] = json!(number(&current, "revision", 0) + 1);
            if !data["options"].is_null() {
                current["options"] = options(&data["options"])?;
            }
        } else if action == "inspect" && write_request {
            if !data["rules"].is_null() {
                current["rules"] = parse_rules(&data["rules"])?
            }
            let request = normalize(data.get("request").unwrap_or(&data))?;
            drop(_lock);
            let mut result = explain(&current, &request);
            if !result["selection"].is_null() {
                result["selection"]["step"] = advanced::preview_step(
                    &result["selection"]["step"],
                    &request,
                    &result["selection"]["params"],crate::tables::mock_memory(&self.workspace)?,
                )?
            }
            return Ok(result);
        } else if action == "reset" && write_request {
            if !text(&data, "ruleID").is_empty() {
                current["hits"]
                    .as_object_mut()
                    .unwrap()
                    .retain(|key, _| key.split('|').next() != data["ruleID"].as_str());
            } else {
                current["hits"] = json!({});
                current["states"] = json!({})
            }
        } else if action == "settings" && write_request {
            if data["revision"] != current["revision"]
                || data["expectedName"].as_str() != Some(servers[index].name.as_str())
                || data["expectedActive"].as_bool() != Some(servers[index].is_active)
            {
                return Err("Mock settings changed. Refresh before saving.".into());
            }
            let name = text(&data, "name").trim();
            if name.is_empty() || name.chars().any(char::is_control) {
                return Err(bad("name"));
            }
            let active = data["isActive"].as_bool().ok_or_else(|| bad("status"))?;
            servers[index].name = name.into();
            servers[index].collection_name = name.into();
            servers[index].is_active = active;
            write(&self.workspace, "mock", "servers", json!(servers))?;
            crate::realtime::notify("mock");
            return Ok(json!({"id": id}));
        } else if action == "status" && write_request {
            let active = data["isActive"].as_bool().ok_or_else(|| bad("status"))?;
            servers[index].is_active = active;
            write(&self.workspace, "mock", "servers", json!(servers))?;
            crate::realtime::notify("mock");
            return Ok(json!({"isActive":active}));
        } else if action == "delete" && write_request {
            servers.remove(index);
            let mut remove = log_removals(self, id)?;
            remove.push(("local".into(), "mock-rules".into(), id.into()));
            batch(self, vec![entry("mock", "servers", json!(servers))], remove)?;
            crate::realtime::notify("mock");
            return Ok(json!({"deleted":true}));
        } else if action == "logs" {
            if parts.get(2) == Some(&"clear") && write_request {
                batch(self, vec![], log_removals(self, id)?)?;
                crate::realtime::notify("mock");
                return Ok(json!({"cleared":true}));
            }
            if let Some(log_id) = parts.get(2) {
                let log = log(self, id, log_id)?;
                if parts.get(3) == Some(&"capture") && write_request {
                    return capture(&log);
                }
                return Ok(log);
            }
            let skip = url
                .query_pairs()
                .find(|(k, _)| k == "skip")
                .and_then(|(_, v)| v.parse().ok())
                .unwrap_or(0);
            // MCP requests a full page and one lookahead row. The UI's log
            // list still uses its lightweight preview when take is absent.
            if let Some(take) = url.query_pairs().find(|(key, _)| key == "take") {
                let take = take.1.parse::<usize>().map_err(|_| bad("page size"))?;
                let rows = self
                    .workspace
                    .store_page_without("local", &namespace(id), skip, take.clamp(1, 101), &[])
                    .map_err(|err| err.to_string())?;
                return Ok(Value::Array(rows));
            }
            return Ok(json!(
                records(self, id, skip, 26)?
                    .iter()
                    .map(|log| json!({
                        "id": log["id"],
                        "requestMethod": log["requestMethod"],
                        "requestPath": log["requestPath"],
                        "responseStatus": log["responseStatus"],
                        "responseTime": log["responseTime"],
                        "executedAt": log["executedAt"],
                        "mockMatch": {
                            "name": log["mockMatch"]["name"],
                            "upstream": log["mockMatch"]["upstream"],
                            "recorded": log["mockMatch"]["recorded"],
                        },
                    }))
                    .collect::<Vec<_>>()
            ));
        } else if action == "move" && write_request {
            if current["revision"] != data["revision"] {
                return Err("Mock rules changed. Refresh before moving.".into());
            }
            let rule_id = text(&data, "ruleID");
            let rule_index = current["rules"]
                .as_array()
                .unwrap()
                .iter()
                .position(|r| r["id"] == rule_id)
                .ok_or("Mock rule not found")?;
            let mut rule = current["rules"][rule_index].clone();
            let hits: Vec<_> = current["hits"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(key, _)| key.split('|').next() == Some(rule_id))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            for step in rule["steps"].as_array_mut().unwrap() {
                if step["delayMs"].is_null() {
                    step["delayMs"] = json!(servers[index].delay_in_ms)
                }
            }
            let target_id = text(&data, "targetID");
            if target_id == id {
                return Err(bad("target ID"));
            }
            let mut target = if target_id.is_empty() {
                json!({"kind":"single","revision":0,"rules":[],"hits":{},"states":{},"options":{}})
            } else {
                state(self, target_id)?
            };
            if !target_id.is_empty()
                && (target["kind"] == "single" || target["revision"] != data["targetRevision"])
            {
                return Err("Mock destination changed. Refresh before moving.".into());
            }
            let target_rules = target["rules"].as_array_mut().unwrap();
            if target_rules.iter().any(|r| r["id"] == rule_id) {
                return Err("Duplicate rule in destination".into());
            }
            target_rules.push(rule.clone());
            target["rules"] = parse_rules(&target["rules"])?;
            for (key, value) in hits {
                target["hits"][&key] = value;
                current["hits"].as_object_mut().unwrap().remove(&key);
            }
            target["revision"] = json!(number(&target, "revision", 0) + 1);
            let destination = if target_id.is_empty() {
                let mut server = servers[index].clone();
                server.id = Uuid::new_v4().simple().to_string();
                server.name = if text(&rule, "name").is_empty() {
                    server.name
                } else {
                    text(&rule, "name").into()
                };
                let destination = server.id.clone();
                servers.push(server);
                destination
            } else {
                target_id.to_owned()
            };
            current["rules"].as_array_mut().unwrap().remove(rule_index);
            current["revision"] = json!(number(&current, "revision", 0) + 1);
            let mut remove = Vec::new();
            if current["kind"] == "single" {
                servers.remove(index);
                remove.push(("local".into(), "mock-rules".into(), id.into()))
            }
            let mut entries = vec![
                entry("mock", "servers", json!(servers)),
                entry("mock-rules", &destination, target),
            ];
            if current["kind"] != "single" {
                entries.push(entry("mock-rules", id, current))
            }
            batch(self, entries, remove)?;
            crate::realtime::notify("mock");
            return Ok(json!({"destinationID":destination}));
        } else {
            return Err("Unknown Mock operation".into());
        }
        batch(self, vec![entry("mock-rules", id, current.clone())], vec![])?;
        crate::realtime::notify("mock");
        Ok(current)
    }
}

#[tauri::command]
pub async fn workbench_mock_rules(
    service: State<'_, Arc<MockService>>,
    path: String,
    data: Value,
    write: bool,
) -> CommandResult<Value> {
    dispatch(service.inner().clone(), path, data, write).await
}
async fn dispatch(
    service: Arc<MockService>,
    path: String,
    data: Value,
    write: bool,
) -> CommandResult<Value> {
    let parts: Vec<_> = path.split('/').collect();
    if write && (parts.get(1) == Some(&"test") || parts.get(3) == Some(&"replay")) {
        let id = parts.first().ok_or("Mock service not found")?;
        state(&service, id)?;
        let request = if parts.get(1) == Some(&"test") {
            normalize(data.get("request").unwrap_or(&data))?
        } else {
            let log = log(&service, id, parts.get(2).ok_or("Mock request not found")?)?;
            if log["responseStatus"] == 101 || log["mockMatch"]["requestTruncated"] == true {
                return Err("This request cannot be replayed as HTTP".into());
            }
            json!({"method":log["requestMethod"],"path":log["requestPath"],"headers":log["requestHeaders"],"query":log["requestQuery"],"body":log["requestBody"],"rawBase64":log["mockMatch"]["rawRequestBase64"]})
        };
        let mut url = url::Url::parse(&format!(
            "http://127.0.0.1:{}/mock/{id}{}",
            service.port()?,
            text(&request, "path")
        ))
        .map_err(|e| e.to_string())?;
        append_query(&mut url, &request["query"]);
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| e.to_string())?;
        let method = reqwest::Method::from_bytes(text(&request, "method").as_bytes())
            .map_err(|e| e.to_string())?;
        let mut call = client.request(method.clone(), url);
        for (k, v) in request["headers"].as_object().into_iter().flatten() {
            if !protected(k) {
                call = call.header(k, display(v))
            }
        }
        if !matches!(method, reqwest::Method::GET | reqwest::Method::HEAD) {
            let body = if !text(&request, "rawBase64").is_empty() {
                B64.decode(text(&request, "rawBase64"))
                    .map_err(|e| e.to_string())?
            } else if request["rawBody"].is_string() {
                text(&request, "rawBody").as_bytes().to_vec()
            } else if request["body"].is_null() {
                Vec::new()
            } else {
                display(&request["body"]).into_bytes()
            };
            call = call.body(body)
        }
        let reply = call.send().await.map_err(|e| e.to_string())?;
        let status = reply.status().as_u16();
        let headers = header_values(reply.headers());
        let body = reply.bytes().await.map_err(|e| e.to_string())?;
        return Ok(
            json!({"status":status,"headers":headers,"body":record_body(&body,text(&headers,"content-type"))}),
        );
    }
    tauri::async_runtime::spawn_blocking(move || service.rules_command(&path, data, write))
        .await
        .map_err(|e| e.to_string())?
}

fn logged_message(direction: &str, value: &str) -> Value {
    let mut end = value.len().min(65536);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    json!({"direction":direction,"data":&value[..end],"truncated":end<value.len(),"time":timestamp()})
}
fn protected(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "host"
            | "connection"
            | "content-length"
            | "transfer-encoding"
            | "upgrade"
            | "keep-alive"
            | "trailer"
            | "proxy-connection"
            | "te"
            | "proxy-authorization"
            | "proxy-authenticate"
    )
}
fn header_values(headers: &HeaderMap) -> Value {
    let mut result = json!({});
    for (key, value) in headers {
        if let Ok(value) = value.to_str() {
            if key == header::SET_COOKIE {
                if result["set-cookie"].is_null() {
                    result["set-cookie"] = json!([]);
                }
                result["set-cookie"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!(value));
            } else {
                result[key.as_str()] = json!(value);
            }
        }
    }
    result
}
fn append_query(url: &mut url::Url, query: &Value) {
    for (k, v) in query.as_object().into_iter().flatten() {
        if let Some(a) = v.as_array() {
            for v in a {
                url.query_pairs_mut().append_pair(k, &display(v));
            }
        } else {
            url.query_pairs_mut().append_pair(k, &display(v));
        }
    }
}
fn apply_headers(response: &mut Response<Body>, headers: &Value) {
    let nominated = text(headers, "connection")
        .split(',')
        .map(|v| v.trim().to_ascii_lowercase())
        .collect::<Vec<_>>();
    for (k, v) in headers.as_object().into_iter().flatten() {
        if protected(k)
            || nominated.contains(&k.to_lowercase())
            || matches!(
                k.to_lowercase().as_str(),
                "set-cookie"
                    | "content-disposition"
                    | "content-security-policy"
                    | "x-frame-options"
                    | "x-content-type-options"
            )
        {
            continue;
        }
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(&display(v)),
        ) {
            response.headers_mut().append(name, value);
        }
    }
}
fn finish_headers(response: &mut Response<Body>) {
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    let content = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/plain")
        .split(';')
        .next()
        .unwrap_or_default()
        .to_lowercase();
    if matches!(
        content.as_str(),
        "text/html"
            | "text/xml"
            | "text/javascript"
            | "text/xsl"
            | "application/javascript"
            | "application/xhtml+xml"
            | "application/xml"
            | "image/svg+xml"
    ) || content.ends_with("+xml")
    {
        response
            .headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
    }
}
fn stream_body(receiver: tokio::sync::mpsc::Receiver<Result<Frame<Bytes>, io::Error>>) -> Body {
    StreamBody::new(futures_util::stream::unfold(
        receiver,
        |mut receiver| async move { receiver.recv().await.map(|item| (item, receiver)) },
    ))
    .boxed_unsync()
}
pub(super) async fn respond(
    service: &Arc<MockService>,
    server: Server,
    mut raw: Request<Incoming>,
    path: String,
    query: String,
) -> Response<Body> {
    let started = Instant::now();
    let executed = timestamp();
    let headers = header_values(raw.headers());
    let ws = raw
        .headers()
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    let upgrade = if ws {
        Some(hyper::upgrade::on(&mut raw))
    } else {
        None
    };
    let handshake = if ws {
        let mut handshake = hyper::http::Request::builder()
            .method(raw.method())
            .uri(raw.uri())
            .body(())
            .unwrap();
        *handshake.headers_mut() = raw.headers().clone();
        match create_response(&handshake) {
            Ok(mut response) => {
                if let Some(protocol) = raw
                    .headers()
                    .get("sec-websocket-protocol")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.split(',').next())
                {
                    if let Ok(value) = HeaderValue::from_str(protocol.trim()) {
                        response
                            .headers_mut()
                            .insert("sec-websocket-protocol", value);
                    }
                }
                Some(response)
            }
            Err(_) => return plain(StatusCode::BAD_REQUEST, "Invalid WebSocket handshake"),
        }
    } else {
        None
    };
    let method = raw.method().to_string();
    let body = match tokio::time::timeout(
        Duration::from_secs(15),
        Limited::new(raw.into_body(), 20 * 1024 * 1024).collect(),
    )
    .await
    {
        Ok(Ok(body)) => body.to_bytes(),
        _ => {
            return plain(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Mock request body is too large or timed out",
            );
        }
    };
    let request = match normalize(
        &json!({"method":method,"path":format!("{path}{}",if query.is_empty(){String::new()}else{format!("?{query}")}),"headers":headers,"body":serde_json::from_slice::<Value>(&body).unwrap_or_else(|_|json!(String::from_utf8_lossy(&body))),"protocol":if ws{"websocket"}else{"http"}}),
    ) {
        Ok(r) => r,
        Err(_) => return plain(StatusCode::BAD_REQUEST, "Invalid Mock request"),
    };
    let result = match_live(service, &server.id, &request);
    let (state, result) = match result {
        Ok(value) => value,
        Err(_) => {
            return plain(
                StatusCode::SERVICE_UNAVAILABLE,
                "Mock service is unavailable",
            );
        }
    };
    let selection = &result["selection"];
    let raw_step = render_step(&selection["step"], &request, &selection["params"]);
    let original_action = text(&raw_step, "action").to_owned();
    let answer = if original_action == "script" {
        let workspace=service.workspace.clone();
        let source=format!("mock:{}:{}",server.id,text(&selection["rule"],"id"));
        let scope=text(selection,"hitKey").split_once('|').map(|(_,scope)|scope.to_owned()).unwrap_or_default();
        let params=selection["params"].clone();
        let payload=request.clone();
        tokio::task::spawn_blocking(move || advanced::table_step(workspace,source,scope,raw_step,payload,params))
            .await.unwrap_or_else(|e|Err(e.to_string()))
    }else{
        advanced::resolve(raw_step,request.clone(),selection["params"].clone()).await
    };
    let step = match answer
    {
        Ok(step) => step,
        Err(error) => {
            let response = plain(StatusCode::BAD_GATEWAY, &error);
            let _ = record(
                service,
                &server.id,
                json!({"requestMethod":method,"requestPath":path,"requestHeaders":request["headers"],"requestQuery":request["query"],"responseStatus":502,"responseBody":error,"responseTime":started.elapsed().as_millis() as u64,"executedAt":executed,"mockMatch":{"action":original_action,"ruleID":selection["rule"]["id"],"trace":result["trace"]}}),
            );
            return response;
        }
    };
    let action = text(&step, "action");
    let mut meta = if selection.is_null() {
        json!({"unmatched":true})
    } else {
        json!({"ruleID":selection["rule"]["id"],"name":selection["rule"]["name"],"hit":selection["hit"],"taskId":selection["taskId"],"step":selection["stepNumber"],"action":original_action})
    };
    meta["trace"] = result["trace"].clone();
    meta["metrics"] = result["metrics"].clone();
    meta["rawRequestBase64"] = json!(B64.encode(&body));
    let mut log = json!({"requestMethod":method,"requestPath":path,"requestHeaders":headers,"requestBody":request["body"],"requestQuery":request["query"],"responseStatus":0,"responseHeaders":{},"responseBody":null,"responseTime":0,"executedAt":executed,"mockMatch":meta});
    let delay = step["delayMs"]
        .as_u64()
        .unwrap_or(server.delay_in_ms.into());
    if delay > 0 {
        tokio::time::sleep(Duration::from_millis(delay)).await;
    }
    if action == "websocket" {
        let Some(upgrade) = upgrade else {
            return plain(StatusCode::BAD_REQUEST, "WebSocket upgrade required");
        };
        let Some(handshake) = handshake else {
            return plain(StatusCode::BAD_REQUEST, "WebSocket handshake required");
        };
        let mut response = handshake.map(|_| full(Bytes::new()));
        for value in advanced::cookie_values(&step, &format!("/mock/{}", server.id)) {
            if let Ok(value) = HeaderValue::from_str(&value) {
                response.headers_mut().append(header::SET_COOKIE, value);
            }
        }

        let service = service.clone();
        let params = selection["params"].clone();
        tokio::spawn(async move {
            let Ok(socket) = upgrade.await else { return };
            let mut socket = WebSocketStream::from_raw_socket(
                TokioIo::new(socket),
                Role::Server,
                Some(
                    tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
                        .max_message_size(Some(1024 * 1024))
                        .max_frame_size(Some(1024 * 1024)),
                ),
            )
            .await;
            let config = &step["websocket"];
            let interval = number(&step, "intervalMs", 0);
            let template = step["template"] == true;
            let mut messages = Vec::new();
            async fn send(
                socket: &mut WebSocketStream<TokioIo<hyper::upgrade::Upgraded>>,
                values: &Value,
                interval: u64,
                template: bool,
                request: &Value,
                params: &Value,
                message: &str,
                messages: &mut Vec<Value>,
            ) -> Result<(), tokio_tungstenite::tungstenite::Error> {
                for (index, value) in values.as_array().into_iter().flatten().enumerate() {
                    if index > 0 && interval > 0 {
                        tokio::time::sleep(Duration::from_millis(interval)).await;
                    }
                    let binary = value["type"] == "binary";
                    let data = if binary {
                        text(value, "data").to_owned()
                    } else {
                        display(value)
                    };
                    let value = if template {
                        render(
                            &data,
                            request,
                            params,
                            &json!({"message":message,"messageBase64":message}),
                        )
                    } else {
                        data
                    };
                    if binary {
                        let bytes = B64.decode(&value).map_err(|_| {
                            tokio_tungstenite::tungstenite::Error::Io(io::Error::new(
                                io::ErrorKind::InvalidData,
                                "Invalid binary message Base64",
                            ))
                        })?;
                        socket.send(Message::Binary(bytes.clone().into())).await?;
                        if messages.len() < 200 {
                            messages.push(json!({"direction":"sent","binary":true,"encoding":"base64","data":B64.encode(&bytes[..bytes.len().min(65536)]),"truncated":bytes.len()>65536,"time":OffsetDateTime::now_utc().unix_timestamp_nanos()/1000000}));
                        }
                    } else {
                        socket.send(Message::Text(value.clone().into())).await?;
                        if messages.len() < 200 {
                            messages.push(logged_message("sent", &value));
                        }
                    }
                }
                Ok(())
            }
            let mut failed = send(
                &mut socket,
                &config["messages"],
                interval,
                template,
                &request,
                &params,
                "",
                &mut messages,
            )
            .await
            .is_err();
            let close = CloseFrame {
                code: CloseCode::from(number(config, "closeCode", 1000) as u16),
                reason: "".into(),
            };
            if step["disconnectAfter"] == true {
                let _ = socket.close(Some(close.clone())).await;
            } else {
                while !failed {
                    let Some(Ok(message)) = socket.next().await else {
                        break;
                    };
                    match message {
                        frame @ (Message::Text(_) | Message::Binary(_)) => {
                            let binary = matches!(frame, Message::Binary(_));
                            let bytes = match frame {
                                Message::Text(v) => v.as_bytes().to_vec(),
                                Message::Binary(v) => v.to_vec(),
                                _ => unreachable!(),
                            };
                            let value = if binary {
                                B64.encode(&bytes)
                            } else {
                                String::from_utf8_lossy(&bytes).into_owned()
                            };
                            if messages.len() < 200 {
                                if binary {
                                    messages.push(json!({"direction":"received","binary":true,"encoding":"base64","data":B64.encode(&bytes[..bytes.len().min(65536)]),"truncated":bytes.len()>65536,"time":OffsetDateTime::now_utc().unix_timestamp_nanos()/1000000}));
                                } else {
                                    messages.push(logged_message("received", &value));
                                }
                            }
                            let matcher =
                                config["matchers"]
                                    .as_array()
                                    .into_iter()
                                    .flatten()
                                    .find(|m| {
                                        let kind = m["type"].as_str().unwrap_or("text");
                                        (kind == "any"
                                            || kind == if binary { "binary" } else { "text" })
                                            && (m["operator"] == "any"
                                                || if binary && m["operator"] == "contains" {
                                                    B64.decode(text(m, "value")).is_ok_and(
                                                        |needle| {
                                                            needle.is_empty()
                                                                || bytes
                                                                    .windows(needle.len())
                                                                    .any(|v| v == needle)
                                                        },
                                                    )
                                                } else {
                                                    compare(
                                                        Some(&json!(value)),
                                                        text(m, "operator"),
                                                        text(m, "value"),
                                                    )
                                                })
                                    });
                            if let Some(matcher) = matcher {
                                failed = send(
                                    &mut socket,
                                    &matcher["replies"],
                                    interval,
                                    template,
                                    &request,
                                    &params,
                                    &value,
                                    &mut messages,
                                )
                                .await
                                .is_err();
                                if matcher["close"] == true {
                                    let _ = socket.close(Some(close.clone())).await;
                                    break;
                                }
                            }
                        }
                        Message::Close(_) => {
                            let _ = socket.close(None).await;
                            break;
                        }
                        Message::Ping(value) => {
                            let _ = socket.send(Message::Pong(value)).await;
                        }
                        _ => {}
                    }
                }
            }
            log["responseStatus"] = json!(101);
            log["responseBody"] = json!(messages);
            log["responseTime"] = json!(started.elapsed().as_millis() as u64);
            let _ = record(&service, &server.id, log);
        });
        return response;
    }
    let forward = if action == "forward" {
        step["forward"].clone()
    } else if selection.is_null() {
        state["options"]["fallback"].clone()
    } else {
        Value::Null
    };
    if !forward.is_null() {
        let depth = number(&headers, "x-apirequest-mock-hop", 0);
        let depth = text(&headers, "x-apirequest-mock-hop")
            .parse::<u64>()
            .unwrap_or(depth);
        if depth >= 3 {
            return plain(StatusCode::LOOP_DETECTED, "Mock forwarding loop detected");
        }
        let mut target = match url::Url::parse(text(&forward, "url")) {
            Ok(v) => v,
            Err(_) => return plain(StatusCode::BAD_GATEWAY, "Invalid upstream URL"),
        };
        let rewrite = if text(&forward, "path").is_empty() {
            path.clone()
        } else {
            render(
                text(&forward, "path"),
                &request,
                &selection["params"],
                &Value::Null,
            )
        };
        if !rewrite.starts_with('/')
            || rewrite.starts_with("//")
            || rewrite.contains(['\r', '\n', '#'])
        {
            return plain(StatusCode::BAD_GATEWAY, "Invalid upstream path");
        }
        let rewritten = url::Url::parse(&format!("http://mock.local{rewrite}")).unwrap();
        target.set_path(&format!(
            "{}{}",
            target.path().trim_end_matches('/'),
            rewritten.path()
        ));
        for (k, v) in rewritten.query_pairs() {
            target.query_pairs_mut().append_pair(&k, &v);
        }
        if forward["preserveQuery"] != false {
            append_query(&mut target, &request["query"])
        }
        let client = match reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_millis(number(&forward, "timeoutMs", 30000)))
            .build()
        {
            Ok(v) => v,
            Err(_) => return plain(StatusCode::BAD_GATEWAY, "Cannot initialize proxy"),
        };
        let upstream_method = if text(&forward, "method").is_empty() {
            method.as_str()
        } else {
            text(&forward, "method")
        };
        let upstream_method =
            reqwest::Method::from_bytes(upstream_method.as_bytes()).unwrap_or(reqwest::Method::GET);
        let mut call = client.request(upstream_method, target.clone());
        let removed = forward["removeHeaders"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let nominated = text(&headers, "connection")
            .split(',')
            .map(|v| v.trim().to_lowercase())
            .collect::<Vec<_>>();
        for (k, v) in headers.as_object().into_iter().flatten() {
            if !protected(k)
                && k != "x-api-key"
                && k != "x-apirequest-mock-hop"
                && !removed
                    .iter()
                    .any(|v| v.as_str().is_some_and(|v| v.eq_ignore_ascii_case(k)))
                && !nominated.contains(&k.to_lowercase())
            {
                call = call.header(k, display(v));
            }
        }
        for (k, v) in forward["headers"].as_object().into_iter().flatten() {
            if k.eq_ignore_ascii_case("x-apirequest-mock-hop") {
                continue;
            }
            call = call.header(
                k,
                render(
                    v.as_str().unwrap_or_default(),
                    &request,
                    &selection["params"],
                    &Value::Null,
                ),
            )
        }
        call = call
            .header("x-apirequest-mock-hop", (depth + 1).to_string())
            .body(body);
        let reply = match call.send().await {
            Ok(v) => v,
            Err(error) => {
                let status = if error.is_timeout() {
                    StatusCode::GATEWAY_TIMEOUT
                } else {
                    StatusCode::BAD_GATEWAY
                };
                log["responseStatus"] = json!(status.as_u16());
                let mut message = error.to_string();
                let mut cause = std::error::Error::source(&error);
                while let Some(error) = cause {
                    message.push_str(": ");
                    message.push_str(&error.to_string());
                    cause = error.source();
                }
                log["responseBody"] = json!(message);
                log["responseTime"] = json!(started.elapsed().as_millis() as u64);
                let _ = record(service, &server.id, log);
                return plain(status, "Mock upstream request failed");
            }
        };
        let status = reply.status();
        let response_headers = header_values(reply.headers());
        let (sender, receiver) = tokio::sync::mpsc::channel(4);
        let mut response = Response::new(stream_body(receiver));
        *response.status_mut() = status;
        apply_headers(&mut response, &response_headers);
        for value in advanced::cookie_values(
            &json!({"cookies":response_headers["set-cookie"]}),
            &format!("/mock/{}", server.id),
        )
        .into_iter()
        .chain(advanced::cookie_values(
            &step,
            &format!("/mock/{}", server.id),
        )) {
            if let Ok(value) = HeaderValue::from_str(&value) {
                response.headers_mut().append(header::SET_COOKIE, value);
            }
        }
        finish_headers(&mut response);
        log["responseStatus"] = json!(status.as_u16());
        log["responseHeaders"] = header_values(response.headers());
        log["mockMatch"]["upstream"] = json!(target.as_str());
        let recording = state["options"]["recording"] == true;
        log["mockMatch"]["recorded"] = json!(recording);
        let service = service.clone();
        tokio::spawn(async move {
            let mut stream = reply.bytes_stream();
            let mut captured = Vec::new();
            let mut truncated = false;
            while let Some(chunk) = stream.next().await {
                match chunk {
                    Ok(chunk) => {
                        if recording {
                            captured.extend_from_slice(&chunk);
                        }
                        if sender.send(Ok(Frame::data(chunk))).await.is_err() {
                            truncated = true;
                            break;
                        }
                    }
                    Err(error) => {
                        truncated = true;
                        let _ = sender.send(Err(io::Error::other(error.to_string()))).await;
                        break;
                    }
                }
            }
            if recording {
                log["responseBody"] = if !text(&response_headers, "content-encoding").is_empty() {
                    json!({"encoding":"base64","data":B64.encode(&captured)})
                } else {
                    record_body(&captured, text(&response_headers, "content-type"))
                };
            }
            log["mockMatch"]["bodyTruncated"] = json!(truncated);
            log["responseTime"] = json!(started.elapsed().as_millis() as u64);
            let _ = record(&service, &server.id, log);
        });
        return response;
    }
    if action == "disconnect" {
        log["responseTime"] = json!(started.elapsed().as_millis() as u64);
        let _ = record(service, &server.id, log);
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        let _ = sender.try_send(Err(io::Error::other("Mock disconnected")));
        return Response::new(stream_body(receiver));
    }
    if action == "sse" {
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        let mut response = Response::new(stream_body(receiver));
        *response.status_mut() = StatusCode::OK;
        apply_headers(&mut response, &step["headers"]);
        for value in advanced::cookie_values(&step, &format!("/mock/{}", server.id)) {
            if let Ok(value) = HeaderValue::from_str(&value) {
                response.headers_mut().append(header::SET_COOKIE, value);
            }
        }

        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/event-stream; charset=utf-8"),
        );
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        finish_headers(&mut response);
        log["responseStatus"] = json!(200);
        log["responseHeaders"] = header_values(response.headers());
        let service = service.clone();
        tokio::spawn(async move {
            let mut sent = Vec::new();
            let mut incomplete = false;
            let offset = step["disconnectAfterBytes"].as_u64();
            if method != "HEAD" {
                for (index, event) in events(text(&step, "body")).iter().enumerate() {
                    if offset == Some(sent.len() as u64) {
                        break;
                    }
                    let delay = step["eventDelaysMs"][index].as_u64().unwrap_or_else(|| {
                        if index == 0 {
                            0
                        } else {
                            number(&step, "intervalMs", 0)
                        }
                    });
                    if delay > 0 {
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                    }
                    let mut data = format!("{event}\n\n").into_bytes();
                    if let Some(n) = offset {
                        data.truncate(n as usize - sent.len());
                    }
                    if sender
                        .send(Ok(Frame::data(Bytes::copy_from_slice(&data))))
                        .await
                        .is_err()
                    {
                        incomplete = true;
                        break;
                    }
                    sent.extend_from_slice(&data);
                }
                if step["disconnectAfter"] == true || offset == Some(sent.len() as u64) {
                    incomplete = true;
                    let _ = sender
                        .send(Err(io::Error::other("Mock SSE disconnected")))
                        .await;
                }
            }
            log["responseBody"] = json!(String::from_utf8_lossy(&sent));
            log["mockMatch"]["bodyTruncated"] = json!(incomplete);
            log["responseTime"] = json!(started.elapsed().as_millis() as u64);
            let _ = record(&service, &server.id, log);
        });
        return response;
    }
    let status = if selection.is_null() {
        StatusCode::NOT_FOUND
    } else {
        StatusCode::from_u16(number(&step, "statusCode", 200) as u16).unwrap_or(StatusCode::OK)
    };
    let bytes = if selection.is_null() {
        b"No matching Mock rule".to_vec()
    } else if action == "file" {
        B64.decode(text(&step["file"], "data")).unwrap_or_default()
    } else {
        text(&step, "body").as_bytes().to_vec()
    };
    let no_body = method == "HEAD" || [204, 205, 304].contains(&status.as_u16());
    let mut response = Response::new(full(if no_body { Vec::new() } else { bytes.clone() }));
    *response.status_mut() = status;
    apply_headers(&mut response, &step["headers"]);
    for value in advanced::cookie_values(&step, &format!("/mock/{}", server.id)) {
        if let Ok(value) = HeaderValue::from_str(&value) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }

    if action == "file" {
        let file = &step["file"];
        if let Ok(value) = HeaderValue::from_str(text(file, "contentType")) {
            response.headers_mut().insert(header::CONTENT_TYPE, value);
        }
        let filename = text(file, "name")
            .chars()
            .map(|c| {
                if c.is_ascii_graphic() && c != '"' && c != '\\' {
                    c
                } else {
                    '_'
                }
            })
            .collect::<String>();
        let encoded = url::form_urlencoded::byte_serialize(text(file, "name").as_bytes())
            .collect::<String>()
            .replace('+', "%20");
        let content = text(file, "contentType");
        let disposition = if content == "text/html" || content.ends_with("xml") {
            "attachment"
        } else {
            text(file, "disposition")
        };
        if let Ok(value) = HeaderValue::from_str(&format!(
            "{disposition}; filename=\"{filename}\"; filename*=UTF-8''{encoded}"
        )) {
            response
                .headers_mut()
                .insert(header::CONTENT_DISPOSITION, value);
        }
    }
    if !response.headers().contains_key(header::CONTENT_TYPE) {
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static(if serde_json::from_slice::<Value>(&bytes).is_ok() {
                "application/json"
            } else {
                "text/plain"
            }),
        );
    }
    finish_headers(&mut response);
    log["responseStatus"] = json!(status.as_u16());
    log["responseHeaders"] = header_values(response.headers());
    log["responseBody"] = if no_body {
        json!("")
    } else {
        record_body(&bytes, text(&log["responseHeaders"], "content-type"))
    };
    log["responseTime"] = json!(started.elapsed().as_millis() as u64);
    let _ = record(service, &server.id, log);
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rule(id: &str, patch: Value) -> Value {
        let mut value = json!({"id":id,"name":id,"enabled":true,"method":"GET","path":"/users/:id","conditions":[],"exhausted":"repeat_last","steps":[{"action":"http","statusCode":200,"body":"{}","headers":{},"times":1,"delayMs":0,"intervalMs":0}]});
        for (k, v) in patch.as_object().into_iter().flatten() {
            value[k] = v.clone()
        }
        value
    }
    fn test_state(rules: Value) -> Value {
        json!({"kind":"collection","revision":0,"rules":parse_rules(&rules).unwrap(),"hits":{},"states":{},"options":{}})
    }
    #[test]
    fn concurrent_fallthrough_and_reset_keep_configuration_immutable() {
        let root = std::env::temp_dir().join(format!("apirequest-mock-runtime-{}", Uuid::new_v4()));
        let service = MockService::start_inner(Arc::new(Workspace::open(&root).unwrap()), None);
        let rules = json!([
            rule("rule-once", json!({"exhausted":"fallthrough"})),
            rule("rule-next", json!({}))
        ]);
        let server = service
            .rules_command("", json!({"name":"parallel","rules":rules}), true)
            .unwrap();
        let id = text(&server, "id");
        let raw = || {
            read::<Value>(&service.workspace, "mock-rules", id)
                .unwrap()
                .unwrap()
        };
        let config = raw();
        assert!(config.get("hits").is_none() && config.get("states").is_none());
        let request = normalize(&json!({"path":"/users/one"})).unwrap();
        std::thread::scope(|scope| {
            let mut threads = Vec::new();
            for _ in 0..20 {
                threads.push(scope.spawn(|| match_live(&service, id, &request).unwrap().1));
            }
            let results: Vec<_> = threads.into_iter().map(|h| h.join().unwrap()).collect();
            assert_eq!(
                results
                    .iter()
                    .filter(|r| r["selection"]["rule"]["id"] == "rule-once")
                    .count(),
                1
            );
            assert_eq!(
                results
                    .iter()
                    .filter(|r| r["trace"][0]["reasons"][0]["code"] == "exhausted")
                    .count(),
                19
            );
        });
        assert_eq!(raw(), config);
        assert_eq!(state(&service, id).unwrap()["hits"]["rule-next"], 19);
        service.plans.lock().unwrap().clear();
        assert_eq!(
            match_live(&service, id, &request).unwrap().1["selection"]["hit"],
            20
        );
        service
            .rules_command(&format!("{id}/reset"), json!({}), true)
            .unwrap();
        assert_eq!(
            match_live(&service, id, &request).unwrap().1["selection"]["rule"]["id"],
            "rule-once"
        );
        drop(service);
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    fn creates_configured_rules_atomically_and_previews_without_persisting() {
        let root = std::env::temp_dir().join(format!("apirequest-draft-tests-{}", Uuid::new_v4()));
        let service = MockService::start_inner(Arc::new(Workspace::open(&root).unwrap()), None);
        let rules = json!([rule("rule-0001", json!({"path":"/saved"}))]);
        let preview = service
            .rules_command(
                "inspect",
                json!({"rules":rules,"request":{"path":"/saved"}}),
                true,
            )
            .unwrap();
        assert_eq!(preview["selection"]["rule"]["id"], "rule-0001");
        assert_eq!(
            service.rules_command("", json!({}), false).unwrap(),
            json!([])
        );
        assert!(
            service
                .rules_command(
                    "",
                    json!({"name":"invalid","kind":"single","rules":[]}),
                    true
                )
                .is_err()
        );
        assert_eq!(
            service.rules_command("", json!({}), false).unwrap(),
            json!([])
        );
        let created = service
            .rules_command(
                "",
                json!({"name":"Saved","kind":"single","rules":rules}),
                true,
            )
            .unwrap();
        let saved = state(&service, text(&created, "id")).unwrap();
        assert_eq!(saved["rules"][0]["path"], "/saved");
        assert_eq!(saved["revision"], 0);
        assert_eq!(saved["hits"], json!({}));
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    fn advanced_structure_secure_and_script_workflows() {
        let schema = json!({"source":"body","operator":"json_schema","key":"$","value":json!({"type":"object","required":["items"],"properties":{"items":{"type":"array","minItems":1,"items":{"type":"integer","minimum":5}}}}).to_string()});
        assert!(advanced::matches_structure(&schema, &json!({"items":[10]})));
        assert!(!advanced::matches_structure(&schema, &json!({"items":[2]})));
        let query =
            json!({"operator":"jsonpath","key":"$..items[?(@.price > 10)].id","value":"premium"});
        assert!(advanced::matches_structure(
            &query,
            &json!({"order":{"items":[{"id":"premium","price":20}]}})
        ));
        let xml =
            json!("<o:orders xmlns:o=\"urn:orders\"><o:order id=\"7\">paid</o:order></o:orders>");
        assert!(advanced::matches_structure(
            &json!({"operator":"xpath","key":"/o:orders/o:order/@id","value":"7","namespaces":{"o":"urn:orders"}}),
            &xml
        ));
        assert!(!advanced::matches_structure(
            &json!({"operator":"xpath","key":"boolean(//missing)","value":""}),
            &xml
        ));
        let state = test_state(json!([rule("rule-0001", json!({"secure":true}))]));
        assert!(
            explain(
                &state,
                &normalize(&json!({"path":"/users/7","secure":false})).unwrap()
            )["selection"]
                .is_null()
        );
        assert!(
            !explain(
                &state,
                &normalize(&json!({"path":"/users/7","secure":true})).unwrap()
            )["selection"]
                .is_null()
        );
        let value=advanced::script("let total=0;for(const n of request.body.items)total+=n;function tax(n){return n>10?2:0;}return {body:{id:request.params.id,total:total+tax(total),host:typeof process}};",&json!({"body":{"items":[5,10]}}),&json!({"id":"7"}),1000).unwrap();
        assert_eq!(
            value,
            json!({"body":{"id":"7","total":17,"host":"undefined"}})
        );
        assert!(advanced::script("while(true){}", &json!({}), &json!({}), 20).is_err());
        assert_eq!(
            advanced::cookie_values(
                &json!({"cookies":["access_token=demo; Path=/; Domain=example.com; HttpOnly"]}),
                "/mock/server"
            ),
            vec!["access_token=demo; HttpOnly; Path=/mock/server"]
        );
    }
    #[tokio::test]
    async fn serves_script_callback_cookies_and_binary_websocket() {
        let root =
            std::env::temp_dir().join(format!("apirequest-advanced-tests-{}", Uuid::new_v4()));
        let service = MockService::start_inner(Arc::new(Workspace::open(&root).unwrap()), None);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let upstream = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let _=http1::Builder::new().serve_connection(TokioIo::new(socket),service_fn(|req:Request<Incoming>|async move{let bytes=req.into_body().collect().await.unwrap().to_bytes();let context:Value=serde_json::from_slice(&bytes).unwrap();Ok::<_,Infallible>(Response::new(Full::new(Bytes::from(json!({"statusCode":202,"body":{"callback":true,"id":context["params"]["id"]}}).to_string()))))})).await;
                });
            }
        });
        let script = json!({"action":"script","script":{"code":"return {statusCode:201,body:{id:request.params.id,total:request.body.items.reduce((a,b)=>a+b,0)},cookies:['session=new; HttpOnly','old=; Max-Age=0']};","timeoutMs":1000},"headers":{},"times":1,"delayMs":0});
        let callback = json!({"action":"callback","callback":{"url":format!("http://127.0.0.1:{port}"),"headers":{},"timeoutMs":1000},"headers":{},"times":1,"delayMs":0});
        let binary = json!({"action":"websocket","websocket":{"messages":[{"type":"binary","data":"AP8="}],"matchers":[{"type":"binary","operator":"equals","value":"AQI=","replies":[{"type":"binary","data":"AwQ="}],"close":true}],"closeCode":1000},"headers":{},"times":1,"delayMs":0});
        let created=service.rules_command("",json!({"name":"Advanced","kind":"collection","rules":[rule("rule-script",json!({"method":"POST","path":"/orders/:id","secure":false,"steps":[script]})),rule("rule-callback",json!({"path":"/callback/:id","steps":[callback]})),rule("rule-binary",json!({"path":"/binary","steps":[binary]}))]}),true).unwrap();
        let url = text(&created, "url");
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut servers = service.servers().unwrap();
        let mut legacy = servers[0].clone();
        legacy.id = "removed-example".into();
        legacy.collection_id = "old-collection".into();
        servers.push(legacy.clone());
        write(&service.workspace, "mock", "servers", json!(servers)).unwrap();
        write(
            &service.workspace,
            "mock-rules",
            &legacy.id,
            state(&service, text(&created, "id")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            service
                .rules_command("", json!({}), false)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(service.rules_command(&legacy.id, json!({}), false).is_err());
        assert_eq!(
            client
                .get(format!(
                    "http://127.0.0.1:{}/mock/{}/callback/9",
                    service.port().unwrap(),
                    legacy.id
                ))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert!(
            service
                .servers()
                .unwrap()
                .iter()
                .any(|server| server.id == legacy.id)
        );
        let response = client
            .post(format!("{url}/orders/7"))
            .json(&json!({"items":[5,10]}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(
            response
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .count(),
            2
        );
        assert!(
            response
                .headers()
                .get(header::SET_COOKIE)
                .unwrap()
                .to_str()
                .unwrap()
                .contains(&format!("Path=/mock/{}", text(&created, "id")))
        );
        assert_eq!(
            response.json::<Value>().await.unwrap(),
            json!({"id":"7","total":15})
        );
        let response = client
            .get(format!("{url}/callback/9"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        assert_eq!(
            response.json::<Value>().await.unwrap(),
            json!({"callback":true,"id":"9"})
        );
        let (mut socket, _) =
            tokio_tungstenite::connect_async(format!("{}/binary", url.replacen("http:", "ws:", 1)))
                .await
                .unwrap();
        let first = socket.next().await.unwrap().unwrap();
        assert!(first.is_binary());
        assert_eq!(first.into_data().as_ref(), &[0, 255]);
        socket
            .send(Message::Binary(vec![1, 2].into()))
            .await
            .unwrap();
        let reply = socket.next().await.unwrap().unwrap();
        assert!(reply.is_binary());
        assert_eq!(reply.into_data().as_ref(), &[3, 4]);
        let _ = socket.next().await;
        tokio::time::sleep(Duration::from_millis(20)).await;
        upstream.abort();
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    fn evaluates_only_complete_regex_inputs_within_the_byte_limit() {
        let state = test_state(json!([rule(
            "rule-0001",
            json!({"conditions":[{
                "source":"body", "key":"value", "operator":"regex", "value":"A$"
            }]})
        )]));
        let full = format!("{}A", "中".repeat(21_845));
        let oversized = format!("{full}B");
        let trace = |value| {
            let request = normalize(&json!({"path":"/users/5", "body":{"value":value}})).unwrap();
            explain(&state, &request)
        };
        assert_eq!(trace(full)["trace"][0]["matched"], true);
        let result = trace(oversized);
        assert_eq!(result["trace"][0]["matched"], false);
        assert_eq!(
            result["trace"][0]["reasons"][0]["code"],
            "regex_input_limit"
        );
        assert_eq!(result["trace"][0]["reasons"][0]["limitKiB"], 64);
    }

    #[test]
    fn matches_priority_expiry_and_typed_templates() {
        let state = test_state(json!([
            rule("rule-0001", json!({})),
            rule(
                "rule-0002",
                json!({"priority":10,"steps":[{"action":"http","statusCode":201,"body":"{\"id\":\"{{path.id}}\",\"name\":\"{{body.name}}\",\"active\":\"{{body.active}}\",\"a\":\"{{uuid}}\",\"b\":\"{{uuid}}\"}","template":true,"headers":{},"times":1,"delayMs":0}]})
            ),
            rule(
                "rule-0003",
                json!({"priority":20,"expiresAt":"2020-01-01T00:00:00Z"})
            )
        ]));
        let request =
            normalize(&json!({"path":"/users/10","body":{"name":"a\"\nb","active":false}}))
                .unwrap();
        let result = explain(&state, &request);
        assert_eq!(result["selection"]["rule"]["id"], "rule-0002");
        assert_eq!(result["trace"][0]["reasons"][0]["code"], "expired");
        let step = render_step(
            &result["selection"]["step"],
            &request,
            &result["selection"]["params"],
        );
        let value: Value = serde_json::from_str(text(&step, "body")).unwrap();
        assert_eq!(value["name"], "a\"\nb");
        assert_eq!(value["active"], false);
        assert_eq!(value["a"], value["b"]);
        assert_eq!(state["hits"], json!({}));
    }
    #[test]
    fn shares_scenario_state_and_matches_nested_conditions() {
        let mut state = test_state(json!([
            rule(
                "rule-0001",
                json!({"path":"/login","scenario":{"name":"session","requiredState":"STARTED","nextState":"ready"}})
            ),
            rule(
                "rule-0002",
                json!({"path":"/users/**","pathMode":"glob","scenario":{"name":"session","requiredState":"ready","nextState":""},"conditions":[{"source":"body","key":"$","operator":"json_contains","value":"{\"users\":[{\"role\":\"admin\"}]}"},{"source":"query","key":"tag","operator":"contains","value":"blue"}]})
            )
        ]));
        let request=normalize(&json!({"path":"/users/a/b?tag=red&tag=blue","body":{"users":[{"id":1,"role":"admin"}]}})).unwrap();
        assert!(explain(&state, &request)["selection"].is_null());
        let login = explain(&state, &normalize(&json!({"path":"/login"})).unwrap());
        advance(&mut state, &login["selection"]);
        assert_eq!(
            explain(&state, &request)["selection"]["rule"]["id"],
            "rule-0002"
        );
    }
    #[test]
    fn rejects_invalid_patterns_and_incomplete_capture() {
        assert!(safe_regex("/(a+)+$").is_err());
        assert!(forward(&json!({"url":"file:///etc/passwd"})).is_err());
        assert!(parse_rules(&json!([rule("rule-0001",json!({"steps":[{"action":"file","times":1,"statusCode":200,"headers":{},"delayMs":0,"file":{"name":"file.bin","contentType":"application/octet-stream","data":"!!!!","disposition":"inline"}}]}))])).is_err());
        assert!(capture(&json!({"responseStatus":200,"responseBody":"ok","mockMatch":{"bodyTruncated":true}})).is_err());
    }
    #[test]
    fn decodes_compressed_recordings() {
        use std::io::Write;
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(b"hello").unwrap();
        let bytes = encoder.finish().unwrap();
        let rule=capture(&json!({"requestMethod":"GET","requestPath":"/compressed","responseStatus":200,"responseHeaders":{"content-type":"text/plain","content-encoding":"gzip"},"responseBody":{"encoding":"base64","data":B64.encode(bytes)}})).unwrap();
        assert_eq!(rule["steps"][0]["body"], "hello");
        assert!(
            rule["steps"][0]["headers"]
                .get("content-encoding")
                .is_none()
        );
    }
    #[test]
    fn isolates_task_progress_and_batch_scenarios() {
        let mut state = test_state(json!([
            rule(
                "rule-poll",
                json!({"taskKey":"path.id","scenario":{"name":"login","requiredState":"","nextState":"ok"}})
            ),
            rule(
                "rule-view",
                json!({"path":"/view/:id","taskKey":"path.id","scenario":{"name":"login","requiredState":"ok","nextState":""}})
            )
        ]));
        let get = |state: &Value, path: &str, batch: &str| {
            explain(
                state,
                &normalize(&json!({"path":path,"headers":{"X-Batch-ID":batch}})).unwrap(),
            )["selection"]
                .clone()
        };
        let first = get(&state, "/users/1", "A");
        advance(&mut state, &first);
        assert_eq!(get(&state, "/users/1", "A")["hit"], 2);
        assert_eq!(get(&state, "/users/2", "A")["hit"], 1);
        assert_eq!(get(&state, "/users/1", "B")["hit"], 1);
        assert!(get(&state, "/view/1", "B").is_null());
        assert!(get(&state, "/view/2", "A").is_null());
        assert_eq!(get(&state, "/view/1", "A")["rule"]["id"], "rule-view");
    }

    #[test]
    fn accepts_long_mock_sequences_and_validates_repeat_counts() {
        let mut item = rule(
            "rule-long",
            json!({"scenario":{
                "name":"场景".repeat(150),"requiredState":"STARTED","nextState":"完成".repeat(150)
            }}),
        );
        let step = &mut item["steps"][0];
        step["action"] = json!("sse");
        step["times"] = json!(10001);
        step["body"] = json!("data: hello\n\n".repeat(51));
        let mut rules = json!([item]);
        assert!(parse_rules(&rules).is_ok());
        rules[0]["steps"][0]["times"] = json!(0);
        assert!(parse_rules(&rules).is_err());
    }

    #[tokio::test]
    async fn partial_event_disconnect_keeps_the_exact_byte_prefix() {
        let root = std::env::temp_dir().join(format!("apirequest-stream-{}", Uuid::new_v4()));
        let service = MockService::start_inner(Arc::new(Workspace::open(&root).unwrap()), None);
        let make = |delays: Value| {
            json!([rule(
                "rule-stop",
                json!({"path":"/events",
            "steps":[{"action":"sse","statusCode":200,"body":"data: a\n\ndata: 中","headers":{},"times":1,
                "delayMs":0,"intervalMs":5000,"eventDelaysMs":delays,"disconnectAfterBytes":16}]})
            )])
        };
        assert!(parse_rules(&make(json!([2]))).is_err());
        assert!(parse_rules(&make(json!([1, 60000]))).is_err());
        let server = service
            .rules_command(
                "",
                json!({"name":"partial","kind":"single","rules":make(json!([0,40]))}),
                true,
            )
            .unwrap();
        let start = Instant::now();
        let mut response = reqwest::get(format!("{}/events", text(&server, "url")))
            .await
            .unwrap();
        let mut bytes = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => bytes.extend_from_slice(&chunk),
                Ok(None) => panic!("expected transport error"),
                Err(_) => break,
            }
        }
        assert_eq!(bytes, "data: a\n\ndata: 中".as_bytes()[..16]);
        assert!(start.elapsed() >= Duration::from_millis(35));
        assert!(start.elapsed() < Duration::from_secs(4));
        drop(service);
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn serves_rules_streams_websocket_and_persists_progress() {
        let root = std::env::temp_dir().join(format!("apirequest-mock-tests-{}", Uuid::new_v4()));
        let workspace = Arc::new(Workspace::open(&root).unwrap());
        let service = MockService::start_inner(workspace.clone(), None);
        let server = service
            .rules_command(
                "",
                json!({"name":"Network workflow","kind":"collection"}),
                true,
            )
            .unwrap();
        let id = text(&server, "id");
        let base = text(&server, "url");
        let rules = json!([
            rule(
                "rule-http",
                json!({"path":"/users/:id","steps":[{"action":"http","template":true,"statusCode":201,"body":"{\"id\":\"{{path.id}}\"}","headers":{"content-type":"application/json"},"times":1,"delayMs":0}]})
            ),
            rule(
                "rule-stream",
                json!({"path":"/events","steps":[{"action":"sse","statusCode":200,"body":"data: one\n\ndata: two","headers":{},"times":1,"delayMs":0,"intervalMs":5}]})
            ),
            rule(
                "rule-socket",
                json!({"path":"/chat","steps":[{"action":"websocket","headers":{},"times":1,"delayMs":0,"intervalMs":0,"websocket":{"messages":["connected"],"matchers":[{"operator":"equals","value":"ping","replies":["pong"],"close":true}],"closeCode":1000}}]})
            )
        ]);
        service
            .rules_command(id, json!({"revision":0,"rules":rules}), true)
            .unwrap();
        let client = reqwest::Client::new();
        let response = client.get(format!("{base}/users/7")).send().await.unwrap();
        assert_eq!(response.status(), 201);
        assert_eq!(response.json::<Value>().await.unwrap(), json!({"id":"7"}));
        let response = client.get(format!("{base}/events")).send().await.unwrap();
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/event-stream; charset=utf-8"
        );
        assert_eq!(response.text().await.unwrap(), "data: one\n\ndata: two\n\n");
        let (mut socket, _) =
            tokio_tungstenite::connect_async(format!("{}/chat", base.replacen("http:", "ws:", 1)))
                .await
                .unwrap();
        assert_eq!(
            socket.next().await.unwrap().unwrap().into_text().unwrap(),
            "connected"
        );
        socket.send(Message::Text("ping".into())).await.unwrap();
        assert_eq!(
            socket.next().await.unwrap().unwrap().into_text().unwrap(),
            "pong"
        );
        let _ = socket.next().await;
        tokio::time::sleep(Duration::from_millis(20)).await;
        let saved = state(&service, id).unwrap();
        assert_eq!(saved["hits"]["rule-http"], 1);
        assert_eq!(saved["hits"]["rule-socket"], 1);
        let records = records(&service, id, 0, 100).unwrap();
        let http = records
            .iter()
            .find(|v| v["requestPath"] == "/users/7")
            .unwrap();
        assert_eq!(
            capture(&log(&service, id, text(http, "id")).unwrap()).unwrap()["steps"][0]["statusCode"],
            201
        );
        service
            .rules_command(&format!("{id}/reset"), json!({}), true)
            .unwrap();
        assert_eq!(state(&service, id).unwrap()["hits"], json!({}));
        let reopened = Workspace::open(&root).unwrap();
        assert_eq!(
            read::<Value>(&reopened, "mock-rules", id).unwrap().unwrap()["revision"],
            1
        );
        service
            .rules_command(&format!("{id}/delete"), json!({}), true)
            .unwrap();
        assert!(self::records(&service, id, 0, 100).unwrap().is_empty());
        record(
            &service,
            id,
            json!({"executedAt":timestamp(),"responseStatus":200}),
        )
        .unwrap();
        assert!(self::records(&service, id, 0, 100).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(root);
    }
    #[tokio::test]
    async fn forwards_records_replays_and_captures_binary_responses() {
        let root = std::env::temp_dir().join(format!("apirequest-proxy-tests-{}", Uuid::new_v4()));
        let workspace = Arc::new(Workspace::open(&root).unwrap());
        let service = MockService::start_inner(workspace, None);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let upstream = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let outcome=http1::Builder::new().serve_connection(TokioIo::new(socket),service_fn(|request:Request<Incoming>|async move{let path=request.uri().to_string();let custom=request.headers().get("x-custom").and_then(|v|v.to_str().ok()).unwrap_or_default().to_owned();let bytes=request.into_body().collect().await.unwrap().to_bytes();let binary=path.starts_with("/binary");let mut response=Response::new(Full::new(if binary{Bytes::from_static(&[0,255,128,1])}else{Bytes::from(json!({"path":path,"custom":custom,"body":String::from_utf8_lossy(&bytes)}).to_string())}));*response.status_mut()=StatusCode::CREATED;response.headers_mut().insert(header::CONTENT_TYPE,HeaderValue::from_static(if binary{"application/octet-stream"}else{"application/json"}));Ok::<_,Infallible>(response)})).await;
                    if let Err(error) = outcome {
                        eprintln!("Test upstream connection: {error:?}");
                    }
                });
            }
        });
        let server = service
            .rules_command("", json!({"name":"Proxy","kind":"collection"}), true)
            .unwrap();
        let id = text(&server, "id");
        let base = text(&server, "url");
        let rule = rule(
            "proxy-rule",
            json!({"method":"POST","path":"/proxy","steps":[{"action":"forward","headers":{},"times":1,"delayMs":0,"forward":{"url":format!("http://127.0.0.1:{port}"),"path":"/echo","headers":{"x-custom":"override"},"removeHeaders":[],"timeoutMs":30000,"preserveQuery":true}}]}),
        );
        service.rules_command(id,json!({"revision":0,"rules":[rule],"options":{"recording":true,"fallback":{"url":format!("http://127.0.0.1:{port}"),"headers":{},"removeHeaders":[],"timeoutMs":30000,"preserveQuery":true}}}),true).unwrap();
        let client = reqwest::Client::new();
        let response = client
            .post(format!("{base}/proxy?tag=a&tag=b"))
            .header("cookie", "session=abc")
            .header("X-Count", "11")
            .body("hello")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 201);
        let response = response.json::<Value>().await.unwrap();
        assert_eq!(
            response,
            json!({"path":"/echo?tag=a&tag=b","custom":"override","body":"hello"})
        );
        let binary = client
            .get(format!("{base}/binary"))
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        assert_eq!(binary.as_ref(), &[0, 255, 128, 1]);
        let large_body = "x".repeat(10 * 1024 * 1024) + "end";
        let large_response = dispatch(
            service.clone(),
            format!("{id}/test"),
            json!({"method":"POST","path":"/large","rawBody":large_body}),
            true,
        )
        .await
        .unwrap();
        assert_eq!(large_response["status"], 201);
        let large_response_body: Value =
            serde_json::from_str(text(&large_response, "body")).unwrap();
        assert!(text(&large_response_body, "body") == large_body);
        tokio::time::sleep(Duration::from_millis(10)).await;
        let records = records(&service, id, 0, 100).unwrap();
        let proxy_log = records
            .iter()
            .find(|v| v["requestPath"] == "/proxy")
            .unwrap();
        let binary_log = records
            .iter()
            .find(|v| v["requestPath"] == "/binary")
            .unwrap();
        let large_log_id = records
            .iter()
            .find(|v| v["requestPath"] == "/large")
            .map(|entry| text(entry, "id"))
            .unwrap();
        let large_log = log(&service, id, large_log_id).unwrap();
        assert_eq!(large_log["mockMatch"]["bodyTruncated"], false);
        assert!(text(&large_log, "requestBody") == large_body);
        assert!(text(&large_log, "responseBody") == text(&large_response, "body"));
        let replay = dispatch(
            service.clone(),
            format!("{id}/logs/{}/replay", text(proxy_log, "id")),
            json!({}),
            true,
        )
        .await
        .unwrap();
        assert_eq!(replay["status"], 201);
        assert_eq!(
            serde_json::from_str::<Value>(text(&replay, "body")).unwrap()["body"],
            "hello"
        );
        let captured = capture(&log(&service, id, text(binary_log, "id")).unwrap()).unwrap();
        assert_eq!(
            captured["steps"][0]["file"]["data"],
            B64.encode([0, 255, 128, 1])
        );
        let current = state(&service, id).unwrap();
        service
            .rules_command(
                id,
                json!({"revision":current["revision"],"rules":[captured],"options":{}}),
                true,
            )
            .unwrap();
        upstream.abort();
        assert_eq!(
            client
                .get(format!("{base}/binary"))
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap()
                .as_ref(),
            &[0, 255, 128, 1]
        );
        let _ = std::fs::remove_dir_all(root);
    }
}
