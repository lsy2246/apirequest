use crate::CommandResult;
use apirequest_workbench::{StoreEntry, Workspace};
use rquickjs::{CatchResultExt, Context, Function, Runtime};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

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

mod storage;
use storage::{Db, exec, open, run};
fn message(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub fn initialize(ws: &Workspace) -> CommandResult<()> {
    let db = open(ws)?;
    exec(&db, "BEGIN IMMEDIATE")?;
    exec(&db, include_str!("tables/schema.sql"))?;
    let migrated:bool=db.lock().map_err(message)?.query_row("SELECT EXISTS(SELECT 1 FROM store_values WHERE scope='local' AND (namespace='data-tables' OR (namespace='data-catalog' AND key='folders')))",[],|r|r.get(0)).map_err(message)?;
    if migrated {
        run(db.clone(), None, "owner", &Value::Null, 0)?;
    }
    exec(&db, "COMMIT")
}
pub fn mock_memory(ws: &Workspace) -> CommandResult<usize> {
    Ok((settings(ws)?["values"]["mockMemoryMiB"]
        .as_u64()
        .unwrap_or(32)
        * MIB) as usize)
}
struct ScriptRead {
    command: Value,
    result: Value,
    schema: (String, i64),
}

fn schema_identity(db: &Db, command: &Value) -> CommandResult<(String, i64)> {
    let code = command["table"].as_str().ok_or("缺少表代码")?;
    db.lock()
        .map_err(message)?
        .query_row(
            "SELECT id, schema_version FROM data_tables WHERE code=?",
            [code],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(message)
}

pub struct Session {
    workspace: Arc<Workspace>,
    source: String,
    db: Option<Db>,
    now: i64,
    calls: u64,
    uploaded: u64,
    received: u64,
    settings: Option<Value>,
    failed: bool,
    read_set: Vec<ScriptRead>,
    writing: bool,
}
const MIB: u64 = 1024 * 1024;
fn defaults() -> Value {
    serde_json::from_str(include_str!(
        "../../../packages/apirequest-data/src/tables/limits.json"
    ))
    .expect("内置数据设置格式错误")
}
fn settings(workspace: &Workspace) -> CommandResult<Value> {
    let mut saved = read(workspace, "data-catalog", "limits")?
        .unwrap_or_else(|| json!({"revision":0,"values":{}}));
    let mut values = defaults();
    values
        .as_object_mut()
        .unwrap()
        .extend(saved["values"].as_object().ok_or("无效的数据设置")?.clone());
    saved["values"] = values;
    Ok(saved)
}
fn save_settings(workspace: &Workspace, c: &Value) -> CommandResult<Value> {
    let _guard = COMMIT.lock().map_err(|e| e.to_string())?;
    let previous = settings(workspace)?;
    if c["revision"] != previous["revision"] {
        return Err("数据设置已变更，请重新加载".into());
    }
    validate_settings(c)?;
    let values = &c["values"];
    let value = json!({"revision":previous["revision"].as_u64().unwrap_or(0)+1,"values":values});
    workspace
        .store_batch(&[entry("data-catalog", "limits", value.clone())], &[])
        .map_err(|e| e.to_string())?;
    Ok(value)
}
fn validate_settings(c: &Value) -> CommandResult<()> {
    let values = c["values"].as_object().ok_or("无效的数据设置")?;
    let default = defaults();
    let keys = default.as_object().unwrap();
    if values.len() != keys.len()
        || keys.keys().any(|key| {
            let scale = match key.as_str() {
                "cleanupMinutes" => 60000,
                "unusedHours" => 3600000,
                "scriptCalls" | "queryRows" => 1,
                _ => MIB,
            };
            let n = c["values"][key].as_u64().unwrap_or_default();
            n == 0
                || n > 9007199254740991 / scale
                || (key == "mockMemoryMiB" && !(8..=256).contains(&n))
        })
    {
        return Err("数据设置必须为有效范围内的正整数".into());
    }
    Ok(())
}
// 定时器只枚举有待处理内容的表，不受目录展示的分页影响。
fn due_tables(ws: &Workspace, config: &Value) -> CommandResult<Vec<String>> {
    let db = ws.table_connection().map_err(message)?;
    let cutoff = config["values"]["unusedHours"].as_u64().unwrap_or(24) * 3600000;
    let mut stmt=db.prepare(r#"SELECT code FROM data_tables t WHERE
 EXISTS(SELECT 1 FROM data_rows r WHERE r.t=t.id AND r.expires IS NOT NULL AND r.expires<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 OR EXISTS(SELECT 1 FROM data_files f WHERE f.t=t.id AND f.created<unixepoch()*1000-?)
 OR (EXISTS(SELECT 1 FROM data_changes h WHERE h.t=t.id) AND EXISTS(
 SELECT 1 FROM store_values s WHERE scope='local' AND namespace='data-catalog' AND key='retention'
 AND coalesce(s.value->'values'->'overrides'->t.id->>'enabled',s.value->'values'->>'enabled')=1))"#).map_err(message)?;
    stmt.query_map([cutoff as i64], |r| r.get(0))
        .map_err(message)?
        .collect::<rusqlite::Result<_>>()
        .map_err(message)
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
            if let Ok(tables) = due_tables(&ws, &config) {
                for table in tables {
                    if let Err(e) = command(ws.clone(), json!({"op":"expire","table":table})) {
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
            db: None,
            now: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64,
            calls: 0,
            uploaded: 0,
            received: 0,
            settings: None,
            failed: false,
            read_set: vec![],
            writing: false,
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
    fn handle(&mut self, c: Value) -> CommandResult<Value> {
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
        if owner
            && (op == "insertMany" || op == "batch")
            && c["items"].to_string().len() as u64 > limits["importMiB"].as_u64().unwrap() * MIB
        {
            return Err("导入文件超过上限".into());
        }
        if owner && op == "importTables" {
            if c["entries"].to_string().len() as u64 > limits["importMiB"].as_u64().unwrap() * MIB {
                return Err("数据表导入超过上限".into());
            }
            for entry in c["entries"].as_array().ok_or("无效的数据表配置")? {
                if let Some(settings) = entry["data"].get("settings") {
                    validate_settings(&json!({"values":settings}))?
                }
            }
        }
        // 首次访问取得事务快照。WAL 拒绝在过期的读快照上写入，脚本不会被重放。
        if self.db.is_none() {
            let db = open(&self.workspace)?;
            let read_only = matches!(
                op.as_str(),
                "tables"
                    | "catalog"
                    | "exportTables"
                    | "find"
                    | "findOne"
                    | "get"
                    | "count"
                    | "download"
                    | "files"
                    | "history"
                    | "usage"
                    | "cleanupPreview"
                    | "retention"
            );
            exec(
                &db,
                if read_only {
                    "BEGIN"
                } else {
                    "BEGIN IMMEDIATE"
                },
            )?;
            self.writing = !read_only;
            self.db = Some(db)
        }
        let db = self.db.as_ref().unwrap().clone();
        let read = matches!(
            op.as_str(),
            "find" | "findOne" | "count" | "get" | "download"
        );
        if !self.writing && !read && !owner {
            // 获取写锁前释放旧快照。在新事务中核实脚本已消费的数据，其他行变化不妨碍提交。
            exec(&db, "ROLLBACK; BEGIN IMMEDIATE")?;
            self.writing = true;
            for read in std::mem::take(&mut self.read_set) {
                let prior = read.command;
                if schema_identity(&db, &prior)? != read.schema {
                    return Err("数据表结构已变更，请重新执行".into());
                }
                let current = if prior["op"] == "download" {
                    let received = self.received;
                    self.received = 0;
                    let result = storage::file(self, &db, &prior, limits);
                    self.received = received;
                    result?
                } else {
                    run(db.clone(), Some(&prior), &self.source, limits, self.now)?
                };
                if current != read.result {
                    return Err("读取的记录已变更，请重新执行".into());
                }
            }
        }
        let result = if op == "download" || op == "upload" {
            storage::file(self, &db, &c, limits)?
        } else {
            run(db.clone(), Some(&c), &self.source, limits, self.now)?
        };
        if read && !self.writing && !owner {
            self.read_set.push(ScriptRead {
                schema: schema_identity(&db, &c)?,
                command: c,
                result: result.clone(),
            })
        }
        Ok(result)
    }
    pub fn commit(self) -> CommandResult<()> {
        if self.failed {
            return Err("数据操作失败".into());
        }
        if let Some(db) = self.db {
            exec(&db, "COMMIT")?
        }
        Ok(())
    }
}
pub fn mcp_command(workspace: Arc<Workspace>, action: Value) -> CommandResult<Value> {
    let mut s = Session::new(workspace, "mcp".into());
    let response: Value = serde_json::from_str(&s.bridge(action.to_string())).map_err(message)?;
    if let Some(error) = response["error"].as_str() {
        return Err(error.into());
    }
    s.commit()?;
    Ok(response["value"].clone())
}
pub fn command(workspace: Arc<Workspace>, action: Value) -> CommandResult<Value> {
    let mut s = Session::new(workspace, "owner".into());
    let preview = action["op"] == "importTables" && action["dryRun"] == true;
    let result = s.handle(action)?;
    if preview {
        return Ok(result);
    }
    s.commit()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn script_detects_schema_change_even_if_count_is_unchanged() {
        let dir = std::env::temp_dir().join(format!("apr-schema-{}", Uuid::new_v4()));
        {
            let ws = Arc::new(Workspace::open(&dir).unwrap());
            initialize(&ws).unwrap();
            let call = |c| command(ws.clone(), c).unwrap();
            for code in ["items", "other"] {
                call(json!({"op":"create","meta":{"code":code,"name":code,"fields":[]}}));
            }
            let mut s = Session::new(ws.clone(), "mock:s:r".into());
            assert_eq!(s.handle(json!({"op":"count","table":"items"})).unwrap(), 0);
            call(
                json!({"op":"schema","table":"items","meta":{"code":"items","name":"items","fields":[{"name":"value","type":"text"}]},"ifVersion":1}),
            );
            let result = s.bridge(json!({"op":"insert","table":"other","data":{}}).to_string());
            assert!(result.contains("结构已变更"), "{result}");
            assert!(s.commit().is_err());
            assert_eq!(call(json!({"op":"count","table":"other"})), 0);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn large_catalog_and_database_pages() {
        let dir = std::env::temp_dir().join(format!("apr-large-{}", Uuid::new_v4()));
        {
            let ws = Arc::new(Workspace::open(&dir).unwrap());
            initialize(&ws).unwrap();
            let db = ws.table_connection().unwrap();
            db.execute_batch(r#"BEGIN;
       WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10001)
       INSERT INTO data_tables(id,code,meta) SELECT i,'t'||i,json_object('id',cast(i as text),'code','t'||i,'fields',json('[{"name":"d","type":"decimal","unique":true},{"name":"flag","type":"boolean"}]')) FROM n;
       WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100000)
       INSERT INTO data_rows(t,id,value) SELECT '10001',i,json_object('id',cast(i as text),'version',1,'createdAt','2026-01-01T00:00:00.000Z','d','-'||i||'.012300','flag',json('true')) FROM n;
       COMMIT;"#).unwrap();
            let call = |c| command(ws.clone(), c).unwrap();
            assert_eq!(
                call(json!({"op":"tables"})).as_array().unwrap().len(),
                10001
            );
            let page = call(
                json!({"op":"find","table":"t10001","offset":99999,"limit":1,"select":["flag"]}),
            );
            assert_eq!(page, json!({"total":100000,"items":[{"flag":true}]}));
            let result = call(
                json!({"op":"find","table":"t10001","where":{"d":{"in":["-1.0123","-100000.01230"]}},"sort":"d","desc":false,"select":["id"]}),
            );
            assert_eq!(
                result,
                json!({"total":2,"items":[{"id":"100000"},{"id":"1"}]})
            );
            assert!(
                command(
                    ws.clone(),
                    json!({"op":"insert","table":"t10001","data":{"d":"-1.01230"}})
                )
                .is_err()
            );
            assert_eq!(
                call(
                    json!({"op":"upsert","table":"t10001","key":"d","ifVersion":1,"data":{"d":"-1.0123"}})
                )["version"],
                2
            );
            assert_eq!(
                call(json!({"op":"clear","table":"t10001","id":"10001","ifVersion":2})),
                100000
            );
            assert_eq!(call(json!({"op":"count","table":"t10001"})), 0);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn migrate_and_transfer() {
        let dir = std::env::temp_dir().join(format!("apr-migrate-{}", Uuid::new_v4()));
        {
            let ws = Arc::new(Workspace::open(&dir).unwrap());
            let table = json!({"meta":{"id":"legacy","code":"legacy","name":"旧表","fields":[{"name":"x","type":"files"},{"name":"x_2","type":"text"}],"version":2,"task":{}},
        "rows":[{"id":"row","x":["a","b"],"x_2":"text","createdAt":"2026-05-01T00:00:00.000Z","updatedAt":"2026-05-01T00:00:00.000Z","version":1}],
        "files":[{"id":"a","name":"a","created":0,"mime":""},{"id":"b","name":"b","created":0,"mime":""}]});
            ws.store_batch(
                &[
                    entry("data-tables", "legacy", table),
                    entry("data-attachments", "a", json!({"base64":"YQ=="})),
                ],
                &[],
            )
            .unwrap();
            assert!(initialize(&ws).is_err());
            assert!(read(&ws, "data-tables", "legacy").unwrap().is_some());
            ws.store_batch(
                &[entry("data-attachments", "b", json!({"base64":"Yg=="}))],
                &[],
            )
            .unwrap();
            initialize(&ws).unwrap();
            initialize(&ws).unwrap();
            let call = |c| command(ws.clone(), c).unwrap();
            assert_eq!(
                call(json!({"op":"get","table":"legacy","id":"row"}))["x_3"],
                "b"
            );
            assert!(read(&ws, "data-tables", "legacy").unwrap().is_none());
            assert!(call(json!({"op":"exportTables"}))[1]["data"]["rows"].is_null());
            let pack = call(
                json!({"op":"exportTables","options":{"rows":true,"files":true,"settings":true,"history":true}}),
            );
            call(json!({"op":"drop","table":"legacy","id":"legacy","ifVersion":2}));
            call(json!({"op":"importTables","entries":pack,"dryRun":true}));
            assert_eq!(call(json!({"op":"tables"})), json!([]));
            call(json!({"op":"importTables","entries":pack}));
            assert_eq!(
                call(json!({"op":"download","table":"legacy","id":"b"}))["base64"],
                "Yg=="
            );
            assert_eq!(call(json!({"op":"usage","table":"legacy"}))["unused"], 0);
            // 新导入的附件也享有未引用保留期。模拟保留期已过。
            ws.table_connection()
                .unwrap()
                .execute("UPDATE data_files SET created=0", [])
                .unwrap();
            assert_eq!(
                due_tables(&ws, &settings(&ws).unwrap()).unwrap(),
                vec!["legacy"]
            );
            call(json!({"op":"delete","table":"legacy","id":"row","ifVersion":1}));
            call(json!({"op":"expire","table":"legacy"}));
            assert_eq!(call(json!({"op":"usage","table":"legacy"}))["files"], 2);
            call(json!({"op":"insert","table":"legacy","data":{}}));
            call(
                json!({"op":"saveRetention","revision":0,"values":{"days":0,"miB":0,"count":1,"enabled":true,"overrides":{}}}),
            );
            let preview = call(json!({"op":"cleanupPreview","table":"legacy"}));
            let root = dir.join("restore");
            let backup = ws.backup_to(&dir).unwrap();
            apirequest_workbench::restore_backup(&root, &backup).unwrap();
            let restored = Arc::new(
                Workspace::open(&apirequest_workbench::active_workspace(&root).unwrap()).unwrap(),
            );
            initialize(&restored).unwrap();
            let info = command(restored.clone(), json!({"op":"usage","table":"legacy"})).unwrap();
            assert_eq!(info["history"], 2);
            assert_eq!(info["files"], 2);
            assert_eq!(
                command(restored, json!({"op":"retention"})).unwrap()["values"]["enabled"],
                false
            );
            assert_eq!(preview["count"], 1);
            call(json!({"op":"cleanup","table":"legacy","preview":preview}));
            call(json!({"op":"expire","table":"legacy"}));
            assert_eq!(call(json!({"op":"usage","table":"legacy"}))["files"], 0);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn large_records_and_concurrent_updates() {
        let dir = std::env::temp_dir().join(format!("apr-row-{}", Uuid::new_v4()));
        {
            let ws = Arc::new(Workspace::open(&dir).unwrap());
            initialize(&ws).unwrap();
            let call = |c| command(ws.clone(), c).unwrap();
            call(
                json!({"op":"create","meta":{"code":"big","name":"big","fields":[{"name":"body","type":"text"},{"name":"i","type":"integer"}]}}),
            );
            let text = "a".repeat(4 * 1024 * 1024);
            for _ in 0..9 {
                call(json!({"op":"insert","table":"big","data":{"body":text}}));
            }
            assert_eq!(
                call(json!({"op":"find","table":"big","select":["id"]}))["total"],
                9
            );
            let items = call(json!({"op":"insertMany","table":"big","items":[{"i":0},{"i":0}]}));
            let edit = |i: usize, v: i64| {
                let ws = ws.clone();
                let id = items[i]["id"].clone();
                std::thread::spawn(move || {
                    mcp_command(
                        ws,
                        json!({"op":"update","table":"big","id":id,"ifVersion":v,"data":{"i":v}}),
                    )
                })
            };
            let (a, b) = (edit(0, 1), edit(1, 1));
            assert!(a.join().unwrap().is_ok() && b.join().unwrap().is_ok());
            let (a, b) = (edit(0, 2), edit(0, 2));
            assert_ne!(a.join().unwrap().is_ok(), b.join().unwrap().is_ok());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn attachment_history_survives_pagination_and_restore() {
        let dir = std::env::temp_dir().join(format!("apr-table-{}", Uuid::new_v4()));
        {
            let ws = Arc::new(Workspace::open(&dir).unwrap());
            initialize(&ws).unwrap();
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
            let state = call(json!({"op":"tables"}));
            let meta = &state[0];
            assert_eq!(
                call(json!({"op":"history","table":"docs","limit":200}))
                    .as_array()
                    .unwrap()
                    .len(),
                113
            );
            assert_eq!(
                call(json!({"op":"download","table":"docs","id":original}))["base64"],
                "YQ=="
            );
            call(json!({"op":"drop","table":"docs","id":meta["id"],"ifVersion":meta["version"]}));
            let db = ws.table_connection().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM data_changes", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn trusted_table_commands_validate_permission_and_version() {
        let meta = json!({"name":"视频","code":"videos","fields":[{"name":"state","type":"text","default":"queued"}]});
        let dir = std::env::temp_dir().join(format!("apr-table-{}", Uuid::new_v4()));
        {
            let ws = Arc::new(Workspace::open(&dir).unwrap());
            initialize(&ws).unwrap();
            command(ws.clone(), json!({"op":"create","meta":meta})).unwrap();
            let mut session = Session::new(ws.clone(), "mock:s:r".into());
            assert!(
                session
                    .handle(json!({"op":"schema","meta":meta,"table":"videos"}))
                    .is_err()
            );
            let inserted = session
                .handle(json!({"op":"insert","data":{},"table":"videos"}))
                .unwrap();
            assert_eq!(inserted["state"], "queued");
            assert_eq!(
                session
                    .handle(json!({"op":"get","table":"videos","id":inserted["id"]}))
                    .unwrap(),
                inserted
            );
            let edit = json!({"op":"update","table":"videos","id":inserted["id"],"ifVersion":0,"data":{"state":"done"}});
            assert!(session.bridge(edit.to_string()).contains("冲突"));
            assert!(session.commit().is_err());
            assert_eq!(
                command(ws, json!({"table":"videos","op":"count"})).unwrap(),
                0
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
