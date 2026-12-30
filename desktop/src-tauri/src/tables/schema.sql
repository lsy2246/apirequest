CREATE TABLE IF NOT EXISTS data_tables(
 id TEXT PRIMARY KEY,code TEXT UNIQUE NOT NULL,meta TEXT NOT NULL CHECK(json_valid(meta)),
 version INTEGER NOT NULL DEFAULT 1, schema_version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS data_rows(
 t TEXT NOT NULL REFERENCES data_tables ON DELETE CASCADE,
 id TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
 created TEXT AS (value->>'createdAt') STORED, expires TEXT AS (value->>'expiresAt') STORED,
 PRIMARY KEY(t,id)
);
CREATE INDEX IF NOT EXISTS data_created ON data_rows(t,created,id);
CREATE INDEX IF NOT EXISTS data_expiring ON data_rows(t,expires) WHERE expires IS NOT NULL;
CREATE TABLE IF NOT EXISTS data_keys(
 t TEXT NOT NULL, source TEXT NOT NULL, key TEXT NOT NULL, row_id TEXT NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(t,source,key), FOREIGN KEY(t,row_id) REFERENCES data_rows(t,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS data_key_row ON data_keys(t,row_id);
CREATE TABLE IF NOT EXISTS data_changes(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,t TEXT NOT NULL REFERENCES data_tables ON DELETE CASCADE,
 value TEXT NOT NULL CHECK(json_valid(value)), id TEXT AS (value->>'id') STORED,
 row_id TEXT AS (value->>'rowId') STORED,UNIQUE(t,id)
);
CREATE INDEX IF NOT EXISTS data_history ON data_changes(t,seq);
CREATE INDEX IF NOT EXISTS data_row_history ON data_changes(t,row_id,seq);
CREATE TABLE IF NOT EXISTS data_files(
 t TEXT NOT NULL REFERENCES data_tables ON DELETE CASCADE, id TEXT NOT NULL,
 name TEXT NOT NULL, mime TEXT NOT NULL,created INTEGER NOT NULL, bytes BLOB NOT NULL,
 PRIMARY KEY(t,id)
);
CREATE TABLE IF NOT EXISTS data_folders(path TEXT PRIMARY KEY, position INTEGER NOT NULL);
