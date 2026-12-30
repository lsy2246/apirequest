use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, functions::FunctionFlags, params_from_iter, types::Value as SqlValue};
pub type Db = Arc<Mutex<Connection>>;
fn decimal_key(input: String) -> String {
    let (integer, fraction) = input
        .trim_start_matches('-')
        .split_once('.')
        .unwrap_or((input.trim_start_matches('-'), ""));
    let fraction = fraction.trim_end_matches('0');
    let digits = format!("{:010}{integer}.{fraction}", integer.len());
    if input.starts_with('-') && (integer != "0" || !fraction.is_empty()) {
        let reversed: String = digits
            .bytes()
            .map(|b| {
                if b.is_ascii_digit() {
                    (b'9' - (b - b'0')) as char
                } else {
                    b as char
                }
            })
            .collect();
        format!("0{reversed}:")
    } else {
        format!("1{digits}")
    }
}
pub fn open(ws: &Workspace) -> CommandResult<Db> {
    let db = ws.table_connection().map_err(message)?;
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC;
    db.create_scalar_function("apr_decimal_key", 1, flags, |c| {
        Ok(c.get::<Option<String>>(0)?.map(decimal_key))
    })
    .map_err(message)?;
    db.create_scalar_function("apr_decode", 1, flags, |c| {
        STANDARD
            .decode(c.get::<String>(0)?)
            .map_err(|e| rusqlite::Error::UserFunctionError(Box::new(e)))
    })
    .map_err(message)?;
    db.create_scalar_function("apr_uuid", 0, FunctionFlags::SQLITE_UTF8, |_| {
        Ok(Uuid::new_v4().to_string())
    })
    .map_err(message)?;
    db.create_scalar_function("apr_encode", 1, flags, |c| {
        Ok(STANDARD.encode(c.get::<Vec<u8>>(0)?))
    })
    .map_err(message)?;
    Ok(Arc::new(Mutex::new(db)))
}
pub fn exec(db: &Db, sql: &str) -> CommandResult<()> {
    db.lock()
        .map_err(message)?
        .execute_batch(sql)
        .map_err(message)
}
// 只有内置宿主代码有此绑定。每行返回一个 JSON 值，不对脚本开放 SQL。
fn database(db: &Db, sql: &str, args: &str) -> CommandResult<String> {
    let params = serde_json::from_str::<Vec<Value>>(args)
        .map_err(message)?
        .into_iter()
        .map(|v| match v {
            Value::String(s) => SqlValue::Text(s),
            Value::Null => SqlValue::Null,
            Value::Bool(b) => SqlValue::Integer(b as i64),
            Value::Number(n) => n
                .as_i64()
                .map(SqlValue::Integer)
                .unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap())),
            v => SqlValue::Text(v.to_string()),
        });
    let db = db.lock().map_err(message)?;
    let mut stmt = db.prepare_cached(sql).map_err(message)?;
    let mut rows = stmt.query(params_from_iter(params)).map_err(message)?;
    let mut out = String::from("[");
    while let Some(row) = rows.next().map_err(message)? {
        if out.len() > 1 {
            out.push(',')
        }
        match row.get_ref(0).map_err(message)? {
            rusqlite::types::ValueRef::Text(s) => {
                out.push_str(std::str::from_utf8(s).map_err(message)?)
            }
            rusqlite::types::ValueRef::Integer(n) => out.push_str(&n.to_string()),
            rusqlite::types::ValueRef::Null => out.push_str("null"),
            _ => return Err("无效的查询结果".into()),
        }
    }
    out.push(']');
    Ok(out)
}
pub fn run(
    db: Db,
    cmd: Option<&Value>,
    source: &str,
    limits: &Value,
    now: i64,
) -> CommandResult<Value> {
    let rt = Runtime::new().map_err(message)?;
    let ctx = Context::full(&rt).map_err(message)?;
    let code = concat!(
        include_str!("../../../../packages/apirequest-data/src/tables/engine.js"),
        "\n",
        include_str!("../../../../packages/apirequest-data/src/tables/retention.js")
    )
    .replace("export ", "");
    let portable = include_str!("../../../../packages/apirequest-data/src/tables/portable.js")
        .lines()
        .filter(|line| !line.starts_with("import "))
        .collect::<Vec<_>>()
        .join("\n")
        .replace("export ", "");
    let code = format!("{code}\n{portable}");
    ctx.with(|ctx| -> CommandResult<Value> {
        let byte_length =
            Function::new(ctx.clone(), |s: String| s.len() as i64).map_err(message)?;
        ctx.globals()
            .set("byteLength", byte_length)
            .map_err(message)?;
        let uuid = Function::new(ctx.clone(), || Uuid::new_v4().to_string()).map_err(message)?;
        let query = Function::new(
            ctx.clone(),
            move |ctx: rquickjs::Ctx<'_>, sql: String, args: String| {
                database(&db, &sql, &args).map_err(|e| rquickjs::Exception::throw_message(&ctx, &e))
            },
        )
        .map_err(message)?;
        ctx.globals().set("uuid", uuid).map_err(message)?;
        ctx.globals().set("database", query).map_err(message)?;
        let script = if cmd.is_none() {
            include_str!("migrate.js")
        } else {
            include_str!("../table-host.js")
        };
        ctx.eval::<(), _>(format!(
            "{}\n{}\n{}",
            code,
            include_str!("query.js"),
            script
        ))
        .catch(&ctx)
        .map_err(message)?;
        if let Some(c) = cmd {
            let command: Function = ctx.globals().get("command").map_err(message)?;
            let out: String = command
                .call((c.to_string(), source, limits.to_string(), now))
                .catch(&ctx)
                .map_err(message)?;
            serde_json::from_str(&out).map_err(message)
        } else {
            ctx.eval::<(), _>("migrate()")
                .catch(&ctx)
                .map_err(message)?;
            Ok(Value::Null)
        }
    })
}

pub fn file(session: &mut Session, db: &Db, c: &Value, limits: &Value) -> CommandResult<Value> {
    let db = db.lock().map_err(message)?;
    let code = c["table"].as_str().ok_or("缺少表代码")?;
    let t: String = db
        .query_row("SELECT id FROM data_tables WHERE code=?", [code], |r| {
            r.get(0)
        })
        .map_err(message)?;
    let owner = session.source == "owner";
    let limit = limits["fileMiB"].as_u64().unwrap() * MIB;
    if c["op"] == "download" {
        let id = c["id"].as_str().ok_or("缺少文件标识")?;
        let max = if owner {
            i64::MAX as u64
        } else {
            limit.min(
                (limits["scriptReadMiB"].as_u64().unwrap() * MIB).saturating_sub(session.received),
            )
        };
        let (name,mime,bytes):(String,String,Option<Vec<u8>>)=db.query_row("SELECT name,mime,CASE WHEN length(bytes)<=? THEN bytes END FROM data_files WHERE t=? AND id=?",rusqlite::params![max as i64,t,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(message)?;
        let bytes = bytes.ok_or("超出脚本文件读取上限")?;
        return Ok(
            json!({"name":name,"mime":mime,"size":bytes.len(),"base64":STANDARD.encode(bytes)}),
        );
    }
    let name = c["name"]
        .as_str()
        .filter(|v| !v.is_empty() && v.encode_utf16().count() <= 200)
        .ok_or("文件名无效")?;
    let mime = c["mime"]
        .as_str()
        .filter(|v| v.encode_utf16().count() <= 100)
        .ok_or("文件类型无效")?;
    let raw = c["base64"].as_str().ok_or("缺少文件")?;
    if raw.len() as u64 > limit.div_ceil(3) * 4 {
        return Err("文件过大".into());
    }
    let bytes = STANDARD.decode(raw).map_err(message)?;
    let size = bytes.len() as u64;
    session.uploaded += size;
    if size > limit
        || (!owner && session.uploaded > limits["scriptUploadMiB"].as_u64().unwrap() * MIB)
    {
        return Err("文件过大".into());
    }
    let id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO data_files(t,id,name,mime,created,bytes) VALUES(?,?,?,?,?,?)",
        rusqlite::params![t, id, name, mime, session.now, bytes],
    )
    .map_err(message)?;
    db.execute("UPDATE data_tables SET version=version+1 WHERE id=?", [t])
        .map_err(message)?;
    Ok(json!({"id":id,"name":name,"mime":mime,"size":size}))
}
