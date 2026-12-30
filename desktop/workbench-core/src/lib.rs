mod backup;
mod history;
mod store;

pub use backup::{active_workspace, restore_backup};
pub use history::{
    ArchivedFile, CleanupCriteria, CleanupPreview, HistoryEntry, HistoryPolicy, HistoryPolicyPatch,
    HistoryQuery, HistoryResult, ResultInput,
};
pub use store::StoreEntry;

use rusqlite::{Connection, TransactionBehavior};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Duration,
};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("workspace database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("workspace I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid workspace data: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Invalid(&'static str),
    #[error("workspace entry was not found")]
    Missing,
    #[error("workspace data has changed; review it again")]
    Conflict,
    #[error("workspace is busy")]
    Busy,
}

pub type Result<T> = std::result::Result<T, Error>;

pub struct Workspace {
    connection: Mutex<Connection>,
    files: PathBuf,
}

impl Workspace {
    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root)?;
        let files = root.join("responses");
        fs::create_dir_all(&files)?;
        let mut connection = Connection::open(root.join("workspace.sqlite3"))?;
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.pragma_update(None, "foreign_keys", true)?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute_batch(include_str!("schema.sql"))?;
        transaction.execute(
            "CREATE INDEX IF NOT EXISTS history_by_time ON history(executed_at DESC, id DESC)",
            [],
        )?;
        transaction.execute_batch(
            "CREATE TEMP TABLE history_writes(id TEXT PRIMARY KEY, history_id TEXT NOT NULL);
             CREATE INDEX history_writes_by_entry ON history_writes(history_id);",
        )?;
        transaction.commit()?;
        Ok(Self {
            connection: Mutex::new(connection),
            files,
        })
    }

    /// 独立连接让数据操作拥有自己的事务，工作台的普通读取仍可以走 WAL。
    pub fn table_connection(&self) -> Result<Connection> {
        let db = Connection::open(self.files.parent().ok_or(Error::Missing)?.join("workspace.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "foreign_keys", true)?;
        Ok(db)
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        self.connection.lock().map_err(|_| Error::Busy)
    }
}

fn check_key(key: &str) -> Result<()> {
    if key.is_empty() || key.len() > 256 || key.chars().any(char::is_control) {
        return Err(Error::Invalid("invalid workspace key"));
    }
    Ok(())
}
