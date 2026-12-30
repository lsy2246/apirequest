use crate::CommandResult;
use apirequest_workbench::{StoreEntry, Workspace};
use rquickjs::{CatchResultExt, Context, Function, Runtime};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

const TABLES: &str = "data-tables";
const FILES: &str = "data-attachments";
static COMMIT: Mutex<()> = Mutex::new(());

fn read(workspace: &Workspace, namespace: &str, key: &str) -> CommandResult<Option<Value>> {
    workspace
        .store_get("local", namespace, key)
        .map_err(|e| e.to_string())
}

fn entry(namespace: &str, key: &str, value: Value) -> StoreEntry {
    StoreEntry {
        scope: "local".into(),
        namespace: namespace.into(),
        key: key.into(),
        value,
    }
}

// 可信引擎使用单独的 QuickJS 实例。只通过字符串传输命令和结果，不拼接用户脚本。
fn run(cmd: &Value, source: &str, state: &Value) -> CommandResult<Value> {
    let runtime = Runtime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(128 * 1024 * 1024);
    let deadline = Instant::now() + Duration::from_secs(4);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline)));
    let context = Context::full(&runtime).map_err(|e| e.to_string())?;
    let core = include_str!("../../../packages/apirequest-data/src/table-engine.js").replacen(
        "export function tableCommand",
        "function tableCommand",
        1,
    );
    let code = format!("{}\n{}", core, include_str!("table-host.js"));
    let output = context.with(|ctx| -> CommandResult<String> {
        let uuid =
            Function::new(ctx.clone(), || Uuid::new_v4().to_string()).map_err(|e| e.to_string())?;
        ctx.globals().set("uuid", uuid).map_err(|e| e.to_string())?;
        ctx.eval::<(), _>(code)
            .catch(&ctx)
            .map_err(|e| e.to_string())?;
        let command: Function = ctx.globals().get("command").map_err(|e| e.to_string())?;
        let saved = if state.is_null() {
            String::new()
        } else {
            state.to_string()
        };
        command
            .call((cmd.to_string(), source == "owner", source, saved))
            .catch(&ctx)
            .map_err(|e| e.to_string())
    })?;
    serde_json::from_str(&output).map_err(|e| e.to_string())
}

#[derive(Default)]
struct Snapshot {
    version: u64,
    data: Value,
    dirty: bool,
    deleted: bool,
}
pub struct Session {
    workspace: Arc<Workspace>,
    source: String,
    tables: BTreeMap<String, Snapshot>,
    files: Vec<StoreEntry>,
    removed: Vec<(String, String, String)>,
    calls: u64,
    uploaded: u64,
    received: u64,
    settings: Option<Value>,
    failed: bool,
}
const MIB: u64 = 1024 * 1024;
fn defaults() -> Value {
    serde_json::from_str(include_str!(
        "../../../packages/apirequest-data/src/data-limits.json"
    ))
    .expect("内置数据设置格式错误")
}
fn settings(workspace: &Workspace) -> CommandResult<Value> {
    Ok(read(workspace, "data-catalog", "limits")?
        .unwrap_or_else(|| json!({"revision":0,"values":defaults()})))
}
fn save_settings(workspace: &Workspace, c: &Value) -> CommandResult<Value> {
    let _guard = COMMIT.lock().map_err(|e| e.to_string())?;
    let previous = settings(workspace)?;
    if c["revision"] != previous["revision"] {
        return Err("数据设置已变更，请重新加载".into());
    }
    let values = c["values"].as_object().ok_or("无效的数据设置")?;
    let default = defaults();
    let keys = default.as_object().unwrap();
    if values.len() != keys.len()
        || keys.keys().any(|key| {
            let scale = match key.as_str() {
                "cleanupMinutes" => 60000,
                "unusedHours" => 3600000,
                "scriptCalls" => 1,
                _ => MIB,
            };
            let n = c["values"][key].as_u64().unwrap_or_default();
            n == 0 || n > 9007199254740991 / scale
        })
    {
        return Err("数据设置必须为有效范围内的正整数".into());
    }
    let value = json!({"revision":previous["revision"].as_u64().unwrap_or(0)+1,"values":values});
    workspace
        .store_batch(&[entry("data-catalog", "limits", value.clone())], &[])
        .map_err(|e| e.to_string())?;
    Ok(value)
}

// 后台只持有弱引用，工作区关闭后自动退出。逐表提交，遇到并发修改时保留原数据。
pub fn maintenance(workspace: &Arc<Workspace>) {
    let weak = Arc::downgrade(workspace);
    std::thread::spawn(move || {
        let mut previous = None;
        loop {
            std::thread::sleep(Duration::from_secs(60));
            let Some(ws) = weak.upgrade() else { break };
            let Ok(config) = settings(&ws) else { continue };
            let interval =
                Duration::from_secs(config["values"]["cleanupMinutes"].as_u64().unwrap_or(10) * 60);
            if previous.is_some_and(|at: Instant| at.elapsed() < interval) {
                continue;
            }
            previous = Some(Instant::now());
            if let Ok(Value::Array(tables)) = command(ws.clone(), json!({"op":"tables"})) {
                for table in tables {
                    if let Err(e) =
                        command(ws.clone(), json!({"op":"expire","table":table["code"]}))
                    {
                        eprintln!("数据清理延后: {e}");
                    }
                }
            }
        }
    });
}
impl Session {
    pub fn new(workspace: Arc<Workspace>, source: String) -> Self {
        Self {
            workspace,
            source,
            tables: BTreeMap::new(),
            files: vec![],
            removed: vec![],
            calls: 0,
            uploaded: 0,
            received: 0,
            settings: None,
            failed: false,
        }
    }
    pub fn bridge(&mut self, input: String) -> String {
        let mut download = false;
        let result = serde_json::from_str::<Value>(&input)
            .map_err(|e| e.to_string())
            .and_then(|c| {
                download = c["op"] == "download";
                self.handle(c)
            });
        match result {
            Ok(value) => {
                let bytes = value["size"]
                    .as_u64()
                    .filter(|_| download)
                    .unwrap_or_else(|| value.to_string().len() as u64);
                self.received += bytes;
                if self.received
                    > self.settings.as_ref().unwrap()["values"]["scriptReadMiB"]
                        .as_u64()
                        .unwrap_or(20)
                        * MIB
                {
                    self.failed = true;
                    return json!({"error":"超出脚本累计读取上限"}).to_string();
                }
                json!({"value":value}).to_string()
            }
            other => {
                self.failed = true;
                json!({"error":other.err().unwrap_or_else(||"数据结果过大".into())}).to_string()
            }
        }
    }
    fn handle(&mut self, mut c: Value) -> CommandResult<Value> {
        self.calls += 1;
        if self.settings.is_none() {
            self.settings = Some(settings(&self.workspace)?)
        }
        let config = self.settings.as_ref().unwrap().clone();
        let limits = &config["values"];
        if self.source != "owner" && self.calls > limits["scriptCalls"].as_u64().unwrap_or(1000) {
            return Err("超过调用限制".into());
        }
        let owner = self.source == "owner";
        let op = c["op"].as_str().ok_or("缺少操作")?.to_owned();
        if owner && op == "limits" {
            return Ok(config);
        }
        if owner && op == "saveLimits" {
            return save_settings(&self.workspace, &c);
        }
        c["recordMiB"] = limits["recordMiB"].clone();
        c["unusedHours"] = limits["unusedHours"].clone();
        if owner
            && op == "insertMany"
            && c["items"].to_string().len() as u64
                > limits["importMiB"].as_u64().unwrap_or(100) * MIB
        {
            return Err("导入文件超过上限".into());
        }
        if owner && op == "tables" {
            let items = self
                .workspace
                .store_page_without(
                    "local",
                    TABLES,
                    0,
                    10000,
                    &["$.rows", "$.keys", "$.files", "$.changes"],
                )
                .map_err(|e| e.to_string())?;
            return Ok(Value::Array(
                items
                    .into_iter()
                    .map(|mut item| {
                        let mut meta = item["meta"].take();
                        for f in meta["fields"].as_array_mut().into_iter().flatten() {
                            if f["type"] == "files" {
                                f["type"] = json!("file");
                            }
                        }
                        meta
                    })
                    .collect(),
            ));
        }
        if owner && (op == "catalog" || op == "folder") {
            let _guard = COMMIT.lock().map_err(|e| e.to_string())?;
            let tables = self.handle(json!({"op":"tables"}))?;
            let folders = read(&self.workspace, "data-catalog", "folders")?.unwrap_or(json!([]));
            let mut result = run(&c, "owner", &json!({"tables":tables,"folders":folders}))?;
            if op == "catalog" {
                result["limits"] = limits.clone();
                return Ok(result);
            }
            let mut updates = vec![entry("data-catalog", "folders", result["folders"].clone())];
            for item in result["moved"].as_array().into_iter().flatten() {
                let code = item["code"].as_str().ok_or("缺少表代码")?;
                let mut table = read(&self.workspace, TABLES, code)?.ok_or("表不存在")?;
                table["meta"]["folder"] = item["folder"].clone();
                table["meta"]["version"] =
                    json!(table["meta"]["version"].as_u64().unwrap_or(0) + 1);
                updates.push(entry(TABLES, code, table));
            }
            self.workspace
                .store_batch(&updates, &[])
                .map_err(|e| e.to_string())?;
            return Ok(result["folders"].clone());
        }
        let code = if owner && op == "create" {
            &c["meta"]["code"]
        } else {
            &c["table"]
        }
        .as_str()
        .ok_or("缺少表代码")?
        .to_owned();
        if !self.tables.contains_key(&code) {
            let data = read(&self.workspace, TABLES, &code)?.unwrap_or_default();
            let version = data["meta"]["version"].as_u64().unwrap_or(0);
            self.tables.insert(
                code.clone(),
                Snapshot {
                    version,
                    data,
                    ..Default::default()
                },
            );
        }
        let s = self.tables.get_mut(&code).ok_or("未找到表")?;
        if s.data.is_null() != (owner && op == "create") {
            return Err("表已存在或未找到".into());
        }
        // 新记录逐条存储，翻页只查询本表的独立历史空间。旧版内嵌记录在下次写入时转存。
        if owner
            && (op == "history" || op == "restore")
            && s.data["historyCount"].as_u64().unwrap_or(0) > 0
        {
            let ns = format!(
                "data-history-{}",
                s.data["meta"]["id"].as_str().ok_or("表标识无效")?
            );
            if op == "history" {
                let skip = c["offset"].as_u64().unwrap_or(0);
                let take = c["limit"].as_u64().unwrap_or(i64::MAX as u64);
                if skip > i64::MAX as u64 || take > i64::MAX as u64 {
                    return Err("历史分页无效".into());
                }
                let items = self
                    .workspace
                    .store_page_without("local", &ns, skip as usize, take as usize, &[])
                    .map_err(|e| e.to_string())?;
                return Ok(Value::Array(items));
            }
            let id = c["change"].as_str().ok_or("缺少历史编号")?;
            let mut offset = 0;
            let mut versions = BTreeMap::new();
            'pages: loop {
                let page = self
                    .workspace
                    .store_page_without("local", &ns, offset, 32, &[])
                    .map_err(|e| e.to_string())?;
                if page.is_empty() {
                    return Err("未找到历史记录".into());
                }
                offset += page.len();
                for change in page {
                    if let Some(row) = change["rowId"].as_str() {
                        let version = versions
                            .entry(row.to_owned())
                            .or_insert_with(|| change["version"].clone());
                        if change["id"] == id {
                            s.data["restoreVersion"] = version.clone();
                            s.data["restoreChange"] = change;
                            break 'pages;
                        }
                    }
                }
            }
        }
        if owner && op == "drop" {
            if c["ifVersion"] != s.version || c["id"] != s.data["meta"]["id"] {
                return Err("版本冲突，请刷新".into());
            }
            for file in s.data["files"].as_array().into_iter().flatten() {
                self.removed.push((
                    "local".into(),
                    FILES.into(),
                    file["id"].as_str().unwrap_or_default().into(),
                ))
            }
            s.deleted = true;
            return Ok(json!({"deleted":true}));
        }
        if owner && op == "usage" {
            let files = s.data["files"].as_array().ok_or("文件信息缺失")?;
            let rows = s.data["rows"].as_array().map_or(0, Vec::len);
            let bytes: u64 = files.iter().filter_map(|f| f["size"].as_u64()).sum();
            return Ok(json!({"files":files.len(),"rows":rows,"bytes":bytes}));
        }
        if op == "download" {
            let file = s.data["files"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|f| f["id"] == c["id"])
                .ok_or("文件不存在")?;
            if let Some(pending) = self.files.iter().find(|f| file["id"] == f.key) {
                return Ok(pending.value.clone());
            }
            return read(
                &self.workspace,
                FILES,
                file["id"].as_str().ok_or("文件无效")?,
            )?
            .ok_or("文件不存在".into());
        }
        let bytes = c["base64"].take();
        if let Some(raw) = bytes.as_str() {
            c["size"] = json!(raw.trim_end_matches('=').len() * 3 / 4);
        }
        let output = run(&c, &self.source, &s.data)?;
        if op == "upload" {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let raw = bytes.as_str().ok_or("缺少文件")?;
            let size = STANDARD.decode(raw).map_err(|e| e.to_string())?.len() as u64;
            self.uploaded += size;
            if (!owner && self.uploaded > limits["scriptUploadMiB"].as_u64().unwrap_or(20) * MIB)
                || size > limits["fileMiB"].as_u64().unwrap_or(100) * MIB
            {
                return Err("文件过大".into());
            }
            let mut file = output["result"].clone();
            file["base64"] = bytes;
            self.files.push(entry(
                FILES,
                output["result"]["id"].as_str().ok_or("文件无效")?,
                file,
            ))
        }
        for id in output["stale"].as_array().into_iter().flatten() {
            self.removed.push((
                "local".into(),
                FILES.into(),
                id.as_str().ok_or("文件无效")?.into(),
            ))
        }
        if output["changed"].as_bool() == Some(true) {
            s.data = output["data"].clone();
            s.dirty = true;
            let counts = json!({"rows":s.data["rows"].as_array().map(Vec::len),"files":s.data["files"].as_array().map(Vec::len)});
            s.data["meta"]["counts"] = counts;
        }
        Ok(output["result"].clone())
    }
    pub fn commit(mut self) -> CommandResult<()> {
        if self.failed {
            return Err("数据操作失败".into());
        }
        // 整批提交使用现有工作台 SQLite 事务，避免在脚本运行期间占用连接。
        let _guard = COMMIT.lock().map_err(|e| e.to_string())?;
        for (code, mut s) in self.tables {
            let live = read(&self.workspace, TABLES, &code)?.unwrap_or_default();
            if live["meta"]["version"].as_u64().unwrap_or(0) != s.version
                || (s.version > 0 && live["meta"]["id"] != s.data["meta"]["id"])
            {
                return Err("版本冲突".into());
            }
            let ns = format!(
                "data-history-{}",
                s.data["meta"]["id"].as_str().ok_or("表标识无效")?
            );
            let mut count = s.data["historyCount"].as_u64().unwrap_or(0);
            if s.deleted {
                for index in 1..=count {
                    self.removed
                        .push(("local".into(), ns.clone(), format!("{index:020}")));
                }
                self.removed.push(("local".into(), TABLES.into(), code))
            } else if s.dirty {
                // 与当前记录一起提交，冲突和回滚不会留下孤立变更。
                if let Some(changes) = s.data["changes"].as_array_mut() {
                    for change in changes.drain(..).rev() {
                        count += 1;
                        self.files.push(entry(&ns, &format!("{count:020}"), change));
                    }
                }
                s.data["historyCount"] = json!(count);
                self.files.push(entry(TABLES, &code, s.data))
            }
        }
        if self.files.is_empty() && self.removed.is_empty() {
            return Ok(());
        }
        self.workspace
            .store_batch(&self.files, &self.removed)
            .map_err(|e| e.to_string())
    }
}
pub fn command(workspace: Arc<Workspace>, action: Value) -> CommandResult<Value> {
    let mut s = Session::new(workspace, "owner".into());
    let result = s.handle(action)?;
    s.commit()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attachment_history_survives_pagination_and_restore() {
        let dir = std::env::temp_dir().join(format!("apr-table-{}", Uuid::new_v4()));
        {
            let ws = Arc::new(Workspace::open(&dir).unwrap());
            let call = |payload: Value| command(ws.clone(), payload).unwrap();
            call(
                json!({"op":"create","meta":{"name":"附件","code":"docs","history":false,"fields":[{"name":"asset","type":"file"}]}}),
            );
            let a = call(
                json!({"table":"docs","op":"upload","name":"a","mime":"text/plain","base64":"YQ=="}),
            );
            let b = call(
                json!({"table":"docs","op":"upload","name":"b","mime":"text/plain","base64":"Yg=="}),
            );
            let original = a["id"].clone();
            let row = call(json!({"table":"docs","op":"insert","data":{"asset":original}}));
            call(
                json!({"table":"docs","op":"update","id":row["id"],"data":{"asset":b["id"]},"ifVersion":1}),
            );
            let items = vec![json!({}); 110];
            call(json!({"table":"docs","op":"insertMany","items":items}));
            let page = call(json!({"table":"docs","op":"history","offset":110,"limit":25}));
            assert_eq!(page.as_array().unwrap().len(), 2);
            assert_eq!(page[0]["before"]["asset"], original);
            let restored =
                call(json!({"table":"docs","op":"restore","change":page[0]["id"],"ifVersion":2}));
            assert_eq!(restored["asset"], original);
            assert_eq!(restored["version"], 3);
            let state = read(&ws, TABLES, "docs").unwrap().unwrap();
            assert_eq!(state["historyCount"], 113);
            assert_eq!(state["changes"], json!([]));
            assert_eq!(state["files"][0]["retained"], true);
            let id = &state["meta"]["id"];
            call(json!({"op":"drop","table":"docs","id":id,"ifVersion":state["meta"]["version"]}));
            assert!(
                ws.store_page_without(
                    "local",
                    &format!("data-history-{}", id.as_str().unwrap()),
                    0,
                    1,
                    &[]
                )
                .unwrap()
                .is_empty()
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn trusted_table_commands_validate_permission_and_version() {
        let meta = json!({"name":"视频","code":"videos","fields":[{"name":"state","type":"text","default":"queued"}]});
        let created = run(&json!({"op":"create","meta":meta}), "owner", &Value::Null).unwrap();
        let action = json!({"op":"insert","data":{}});
        assert!(run(&action, "request:workspace", &created["data"]).is_ok());
        assert!(
            run(
                &json!({"op":"schema","meta":meta}),
                "mock:s:r",
                &created["data"]
            )
            .is_err()
        );
        let inserted = run(&action, "mock:s:r", &created["data"]).unwrap();
        assert_eq!(inserted["result"]["state"], "queued");
        let query = json!({"op":"get","id":inserted["result"]["id"]});
        let fetched = run(&query, "mock:s:r", &inserted["data"]).unwrap();
        assert_eq!(fetched["result"], inserted["result"]);
        let edit = json!({"op":"update","id":query["id"],"data":{"state":"done"},"ifVersion":0});
        assert!(run(&edit, "mock:s:r", &inserted["data"]).is_err());
    }
}
