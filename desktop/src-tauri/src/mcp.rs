use crate::CommandResult;
use apirequest_workbench::{StoreEntry, Workspace};
use base64::{Engine, engine::general_purpose::STANDARD};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey},
    rand::{SecureRandom, SystemRandom},
};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;
use uuid::Uuid;

const VERSION: &str = "2025-11-25";
#[derive(Clone, Copy)]
struct McpCapacity {
    input_bytes: usize,
    concurrency: usize,
    timeout: Duration,
}

#[tauri::command(rename_all = "camelCase")]
pub fn workbench_mcp_capacity(
    service: State<'_, Arc<McpService>>,
    input_mib: usize,
    concurrency: usize,
    timeout_ms: u64,
) -> CommandResult<()> {
    let input_bytes = input_mib.checked_mul(1024 * 1024).ok_or("Invalid MCP input size")?;
    if input_bytes == 0 || concurrency == 0 || timeout_ms == 0 {
        return Err("Invalid MCP capacity".into());
    }
    *service.capacity.lock().map_err(|_| "MCP capacity unavailable")? = McpCapacity {
        input_bytes,
        concurrency,
        timeout: Duration::from_millis(timeout_ms),
    };
    Ok(())
}
const ENTITIES: &[&str] = &[
    "collection",
    "request",
    "environment",
    "documentation",
    "automation",
    "load_test",
    "websocket",
    "mock",
    "mock_log",
    "capture_settings",
    "capture_rules",
    "capture_session",
    "capture_record",
    "request_cases",
    "automation_report",
    "load_report",
    "history",
    "history_settings",
    "workspace_settings",
    "notification_channel",
    "workspace", "script", "cookie", "data_sync", "preferences", "tables",
    "data_catalog",
];

const READ_ONLY: &[&str] = &["mock_log", "capture_record", "automation_report", "load_report", "data_catalog"];

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum PermissionAccess {
    Read,
    Write,
    Execute,
    Full,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Permission {
    resource: String,
    access: PermissionAccess,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TokenInput {
    name: String,
    permissions: Vec<Permission>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PermissionUpdate {
    id: String,
    permissions: Vec<Permission>,
}

fn valid_permissions(permissions: &[Permission]) -> bool {
    let mut resources = HashSet::new();
    !permissions.is_empty() && permissions.iter().all(|permission| {
        let resource = permission.resource.as_str();
        ENTITIES.contains(&resource)
            && resources.insert(resource)
            && (permission.access == PermissionAccess::Read || !READ_ONLY.contains(&resource))
    })
}

#[derive(Deserialize, Serialize)]
struct StoredToken {
    id: String,
    input: TokenInput,
    digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sealed_secret: Option<String>,
}

impl StoredToken {
    fn summary(&self) -> Value {
        json!({"id":self.id,"name":self.input.name,"permissions":self.input.permissions,
            "copyable":self.sealed_secret.is_some()})
    }
}

fn update_permissions(tokens: &mut [StoredToken], update: PermissionUpdate) -> CommandResult<Value> {
    if !valid_permissions(&update.permissions) {
        return Err("Invalid token permissions".into());
    }
    let token = tokens
        .iter_mut()
        .find(|entry| entry.id == update.id)
        .ok_or("Token not found")?;
    token.input.permissions = update.permissions;
    Ok(token.summary())
}

type Reply = Result<Value, String>;

pub struct McpService {
    app: AppHandle,
    database: Arc<Workspace>,
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
    token_writes: Mutex<()>,
    capacity: Mutex<McpCapacity>,
}

fn hash(token: &[u8]) -> String {
    format!("{:x}", Sha256::digest(token))
}

fn equal(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub(crate) fn token_key(app: &AppHandle, create: bool) -> CommandResult<LessSafeKey> {
    let directory = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    let path = directory.join("mcp-token.key");
    let key = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound && create => {
            fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
            let mut bytes = vec![0; AES_256_GCM.key_len()];
            SystemRandom::new().fill(&mut bytes).map_err(|_| "Token key unavailable")?;
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&path).map_err(|error| error.to_string())?;
            if let Err(error) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
                drop(file);
                let _ = fs::remove_file(&path);
                return Err(error.to_string());
            }
            bytes
        }
        Err(error) => return Err(error.to_string()),
    };
    UnboundKey::new(&AES_256_GCM, &key)
        .map(LessSafeKey::new)
        .map_err(|_| "Token key unavailable".into())
}

pub(crate) fn seal_secret(key: &LessSafeKey, id: &str, secret: &str) -> CommandResult<String> {
    let mut nonce = [0u8; NONCE_LEN];
    SystemRandom::new().fill(&mut nonce).map_err(|_| "Token encryption failed")?;
    let mut ciphertext = secret.as_bytes().to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce), Aad::from(id), &mut ciphertext,
    ).map_err(|_| "Token encryption failed")?;
    Ok(STANDARD.encode([nonce.as_slice(), &ciphertext].concat()))
}

pub(crate) fn open_secret(key: &LessSafeKey, id: &str, secret: &str) -> CommandResult<String> {
    let mut packet = STANDARD.decode(secret).map_err(|_| "Token decryption failed")?;
    if packet.len() <= NONCE_LEN {
        return Err("Token decryption failed".into());
    }
    let (nonce, ciphertext) = packet.split_at_mut(NONCE_LEN);
    let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| "Token decryption failed")?;
    let plaintext = key.open_in_place(nonce, Aad::from(id), ciphertext)
        .map_err(|_| "Token decryption failed")?;
    String::from_utf8(plaintext.to_vec()).map_err(|_| "Token decryption failed".into())
}

impl McpService {
    pub fn new(app: AppHandle, database: Arc<Workspace>) -> Arc<Self> {
        Arc::new(Self {
            app,
            database,
            pending: Mutex::new(HashMap::new()),
            token_writes: Mutex::new(()),
            capacity: Mutex::new(McpCapacity {
                input_bytes: 100 * 1024 * 1024,
                concurrency: 8,
                timeout: Duration::from_secs(20),
            }),
        })
    }

    fn tokens(&self) -> CommandResult<Vec<StoredToken>> {
        self.database
            .store_get("local", "mcp-access", "tokens")
            .map_err(|error| error.to_string())?
            .map(serde_json::from_value)
            .transpose()
            .map(|tokens| tokens.unwrap_or_default())
            .map_err(|error| error.to_string())
    }

    fn save_tokens(&self, tokens: &[StoredToken]) -> CommandResult<()> {
        self.database
            .store_put(&StoreEntry {
                scope: "local".into(),
                namespace: "mcp-access".into(),
                key: "tokens".into(),
                value: serde_json::to_value(tokens).map_err(|error| error.to_string())?,
            })
            .map_err(|error| error.to_string())
    }

    pub async fn respond(&self, request: Request<Incoming>) -> Response<Full<Bytes>> {
        // 回环监听仍需拒绝网页 Origin，防止浏览器借 DNS 重绑定访问本机。
        if request.headers().contains_key(header::ORIGIN) {
            return response(StatusCode::FORBIDDEN, None);
        }
        let Some(digest) = request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|value| value.as_bytes().strip_prefix(b"Bearer "))
            .map(hash)
        else {
            return response(StatusCode::UNAUTHORIZED, None);
        };
        let Ok(tokens) = self.tokens() else {
            return response(StatusCode::SERVICE_UNAVAILABLE, None);
        };
        let Some(token) = tokens.iter().find(|token| equal(token.digest.as_bytes(), digest.as_bytes())) else {
            return response(StatusCode::UNAUTHORIZED, None);
        };
        if request.method() != Method::POST {
            return response(StatusCode::METHOD_NOT_ALLOWED, None);
        }
        let version = request.headers().get("mcp-protocol-version");
        if version.is_some_and(|v| v.as_bytes() != VERSION.as_bytes()) {
            return response(StatusCode::BAD_REQUEST, None);
        }
        let Ok(capacity) = self.capacity.lock().map(|value| *value) else {
            return response(StatusCode::SERVICE_UNAVAILABLE, None);
        };
        let body = match tokio::time::timeout(
            capacity.timeout,
            Limited::new(request.into_body(), capacity.input_bytes).collect(),
        )
        .await
        {
            Ok(Ok(body)) => body.to_bytes(),
            Ok(Err(_)) => return response(StatusCode::PAYLOAD_TOO_LARGE, None),
            Err(_) => return response(StatusCode::REQUEST_TIMEOUT, None),
        };
        let Ok(message) = serde_json::from_slice::<Value>(&body) else {
            return rpc_error(Value::Null, -32700, "Invalid JSON");
        };
        let id = message["id"].clone();
        if message["jsonrpc"] != "2.0" || !message["method"].is_string() {
            return rpc_error(id, -32600, "Invalid request");
        }
        let method = message["method"].as_str().unwrap_or_default();
        if id.is_null() && method.starts_with("notifications/") {
            return response(StatusCode::ACCEPTED, None);
        }
        if !id.is_number() && !id.is_string() {
            return rpc_error(Value::Null, -32600, "Invalid request id");
        }
        let result = match method {
            "initialize" => {
                let guide = match self.call("workbench_help", json!({}), Some(&token.id)).await {
                    Ok(value) => value,
                    Err(error) => return rpc_error(id, -32000, &error),
                };
                let Some(instructions) = guide["instructions"].as_str() else {
                    return rpc_error(id, -32000, "Workbench instructions unavailable");
                };
                json!({"protocolVersion":VERSION,"capabilities":{"tools":{}},
                    "serverInfo":{"name":"apirequest","version":env!("CARGO_PKG_VERSION")},
                    "instructions":instructions})
            }
            "ping" => json!({}),
            "tools/list" => json!({"tools":tools(&token.input.permissions)}),
            "tools/call" => {
                let name = message["params"]["name"].as_str().unwrap_or_default();
                if !tools(&token.input.permissions).iter().any(|tool| tool["name"] == name) {
                    return rpc_error(id, -32602, "Unknown or unauthorized tool");
                }
                let args = match &message["params"]["arguments"] {
                    Value::Null => json!({}),
                    Value::Object(_) => message["params"]["arguments"].clone(),
                    _ => return rpc_error(id, -32602, "Tool arguments must be an object"),
                };
                match self.call(name, args.into(), Some(&token.id)).await {
                    Ok(result) => {
                        json!({"content":[{"type":"text","text":result.to_string()}],"isError":false})
                    }
                    Err(error) => json!({"content":[{"type":"text","text":error}],"isError":true}),
                }
            }
            _ => return rpc_error(id, -32601, "Unknown method"),
        };
        response(
            StatusCode::OK,
            Some(json!({"jsonrpc":"2.0","id":id,"result":result})),
        )
    }

    pub async fn documentation(&self, method: &Method, id: &str) -> Response<Full<Bytes>> {
        let (id, history) = id.split_once('/').unwrap_or((id, ""));
        if method != Method::GET || Uuid::parse_str(id).is_err() || history.len() > 64 {
            return response(StatusCode::NOT_FOUND, None);
        }
        let (text, content_type) = match self
            .call("read_local_document", json!({"id":id,"history":history}), None)
            .await
        {
            Ok(Value::String(text)) => (text, "text/plain; charset=utf-8"),
            Ok(Value::Object(data)) => {
                let Some(html) = data.get("html").and_then(Value::as_str) else {
                    return response(StatusCode::NOT_FOUND, None);
                };
                (html.to_owned(), "text/html; charset=utf-8")
            }
            _ => return response(StatusCode::NOT_FOUND, None),
        };
        Response::builder()
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CACHE_CONTROL, "no-store")
            .header("x-content-type-options", "nosniff")
            .header(
                "content-security-policy",
                "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
            )
            .body(Full::new(Bytes::from(text)))
            .unwrap_or_default()
    }

    async fn call(&self, name: &str, args: Value, token_id: Option<&str>) -> Reply {
        let id = Uuid::new_v4().to_string();
        let capacity = *self.capacity.lock().map_err(|_| "MCP capacity unavailable")?;
        let (send, receive) = oneshot::channel();
        {
            let mut pending = self.pending.lock().map_err(|e| e.to_string())?;
            if pending.len() >= capacity.concurrency {
                return Err("Too many simultaneous calls".into());
            }
            pending.insert(id.clone(), send);
        }
        let event = self.app.emit(
            "workbench-mcp-call",
            json!({"id":id,"name":name,"args":args,"tokenId":token_id}),
        );
        let result = if event.is_ok() {
            tokio::time::timeout(capacity.timeout, receive)
                .await
                .ok()
                .and_then(|result| result.ok())
                .unwrap_or_else(|| Err("Workbench did not answer".into()))
        } else {
            Err("Workbench is unavailable".into())
        };
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
        result
    }
}

fn response(status: StatusCode, body: Option<Value>) -> Response<Full<Bytes>> {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store");
    if body.is_some() {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
    }
    if status == StatusCode::METHOD_NOT_ALLOWED {
        builder = builder.header(header::ALLOW, "POST");
    }
    builder
        .body(Full::new(
            body.map(|v| Bytes::from(v.to_string())).unwrap_or_default(),
        ))
        .unwrap_or_default()
}

fn rpc_error(id: Value, code: i32, message: &str) -> Response<Full<Bytes>> {
    response(
        StatusCode::OK,
        Some(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})),
    )
}

fn tools(permissions: &[Permission]) -> Vec<Value> {
    let records = permissions.iter().filter(|p| !matches!(p.resource.as_str(), "workspace" | "script" | "cookie" | "data_sync" | "preferences" | "tables"));
    let readable: Vec<_> = records.clone().map(|p| &p.resource).collect();
    let writable: Vec<_> = records.filter(|p| matches!(p.access, PermissionAccess::Write | PermissionAccess::Full)).map(|p| &p.resource).collect();
    let catalog: Vec<Value> = serde_json::from_str(include_str!("../../../packages/apirequest-backend/src/workbench-mcp/workbench-tools.json"))
        .expect("invalid workbench tool catalog");
    catalog.into_iter().filter_map(|mut tool| {
        let name = tool["name"].as_str()?;
        match name {
            "workbench_state" if !permissions.iter().any(|p| p.resource == "workspace") => return None,
            "workbench_task" | "workbench_cancel" if !permissions.iter().any(|p| matches!(p.access, PermissionAccess::Execute | PermissionAccess::Full)) => return None,
            "workbench_change_status" if permissions.iter().all(|p| p.access == PermissionAccess::Read) => return None,
            "workbench_list" | "workbench_get" | "workbench_propose_change" => {
                let entities = if name == "workbench_propose_change" { &writable } else { &readable };
                if entities.is_empty() { return None; }
                tool["inputSchema"]["properties"]["items"]["items"]["properties"]["entity"]["enum"] = json!(entities);
            }
            _ => {}
        }
        Some(tool)
    }).collect()
}

fn mcp_servers(port: u16, secret: &str) -> Value {
    json!({"apirequest": {
        "url": format!("http://127.0.0.1:{port}/mcp"),
        "headers": {"Authorization": format!("Bearer {secret}")},
    }})
}

#[tauri::command]
pub fn workbench_mcp_access(
    service: State<'_, Arc<McpService>>,
    mock: State<'_, Arc<crate::mock::MockService>>,
    create: Option<TokenInput>,
    update: Option<PermissionUpdate>,
    copy: Option<String>,
    delete: Option<String>,
) -> CommandResult<Value> {
    let _guard = service.token_writes.lock().map_err(|_| "Token store unavailable")?;
    let mut tokens = service.tokens()?;
    if let Some(mut input) = create {
        input.name = input.name.trim().to_string();
        if input.name.is_empty() || input.name.chars().any(char::is_control)
            || !valid_permissions(&input.permissions)
        {
            return Err("Invalid token name or permissions".into());
        }
        let port = mock.port()?;
        let secret = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let id = Uuid::new_v4().to_string();
        let sealed_secret = seal_secret(&token_key(&service.app, true)?, &id, &secret)?;
        let token = StoredToken {
            id,
            input,
            digest: hash(secret.as_bytes()),
            sealed_secret: Some(sealed_secret),
        };
        let summary = token.summary();
        tokens.push(token);
        service.save_tokens(&tokens)?;
        crate::realtime::notify("ai");
        return Ok(json!({"token":summary,"mcpServers":mcp_servers(port, &secret)}));
    }
    if let Some(update) = update {
        let summary = update_permissions(&mut tokens, update)?;
        service.save_tokens(&tokens)?;
        crate::realtime::notify("ai");
        return Ok(json!({"token":summary}));
    }
    if let Some(id) = copy {
        let token = tokens.iter().find(|entry| entry.id == id).ok_or("Token not found")?;
        let sealed = token.sealed_secret.as_deref().ok_or("Create a new token to copy its connection configuration")?;
        let secret = open_secret(&token_key(&service.app, false)?, &id, sealed)?;
        return Ok(json!({"mcpServers":mcp_servers(mock.port()?, &secret)}));
    }
    if let Some(id) = delete {
        let previous_count = tokens.len();
        tokens.retain(|token| token.id != id);
        if tokens.len() != previous_count {
            service.save_tokens(&tokens)?;
            crate::realtime::notify("ai");
        }
        return Ok(json!({"deleted":true}));
    }
    Ok(json!({"enabled":!tokens.is_empty(),"tokens":tokens.iter().map(StoredToken::summary).collect::<Vec<_>>()}))
}

#[tauri::command]
pub fn workbench_mcp_reply(
    service: State<'_, Arc<McpService>>,
    id: String,
    value: Option<Value>,
    error: Option<String>,
) -> CommandResult<()> {
    if let Some(send) = service
        .pending
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&id)
    {
        let _ = send.send(error.map_or_else(|| Ok(value.unwrap_or(Value::Null)), Err));
    }
    Ok(())
}

#[tauri::command]
pub fn workbench_documentation_url(
    service: State<'_, Arc<crate::mock::MockService>>,
    id: String,
) -> CommandResult<String> {
    let id = Uuid::parse_str(&id).map_err(|error| error.to_string())?;
    Ok(format!("http://127.0.0.1:{}/docs/{id}", service.port()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_edits_preserve_the_secret_and_reject_invalid_grants() {
        let mut tokens: Vec<StoredToken> = serde_json::from_value(json!([{
            "id": "one", "digest": "hash", "sealed_secret": "sealed",
            "input": {"name": "Editor", "permissions": [{"resource": "mock", "access": "write"}]}
        }])).unwrap();
        let edit = |permissions: Value| serde_json::from_value::<PermissionUpdate>(
            json!({"id": "one", "permissions": permissions})
        ).unwrap();
        let read = json!({"resource": "mock", "access": "read"});
        for invalid in [
            json!([]), json!([read, read]),
            json!([{"resource": "mock_log", "access": "write"}]),
            json!([{"resource": "unknown", "access": "read"}]),
        ] {
            assert!(update_permissions(&mut tokens, edit(invalid)).is_err());
        }
        assert_eq!(tokens[0].summary()["permissions"][0]["access"], "write");
        let summary = update_permissions(&mut tokens, edit(json!([read]))).unwrap();
        assert_eq!(summary, json!({
            "id": "one", "name": "Editor", "permissions": [read], "copyable": true
        }));
        assert_eq!(tokens[0].digest, "hash");
        assert_eq!(tokens[0].sealed_secret.as_deref(), Some("sealed"));
    }
}
