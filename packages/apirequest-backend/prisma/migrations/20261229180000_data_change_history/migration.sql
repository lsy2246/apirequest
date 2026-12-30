-- 历史与记录同事务追加，旧版内嵌历史在表下次写入时合并，升级期间仍可读取。
CREATE TABLE "DataChange" (
  seq bigserial PRIMARY KEY,
  "tableId" text NOT NULL REFERENCES "DataTable"(id) ON DELETE CASCADE,
  "changeId" text NOT NULL,
  "rowId" text,
  value jsonb NOT NULL,
  UNIQUE("tableId","changeId")
);
CREATE INDEX "DataChange_tableId_seq_idx" ON "DataChange" ("tableId", seq);
CREATE INDEX "DataChange_tableId_rowId_seq_idx" ON "DataChange" ("tableId", "rowId", seq);
ALTER TABLE "DataFile" ADD COLUMN retained boolean NOT NULL DEFAULT false;
