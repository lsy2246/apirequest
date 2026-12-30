-- 工作台只创建逻辑表。表名、字段、脚本输入均不作为 SQL 标识符。
CREATE TABLE "DataTable" (
  id text PRIMARY KEY, owner text NOT NULL REFERENCES "User"(uid) ON DELETE CASCADE,
  code text NOT NULL, version integer NOT NULL DEFAULT 1,
  meta jsonb NOT NULL, changes jsonb NOT NULL DEFAULT '[]', keys jsonb NOT NULL DEFAULT '[]',
  UNIQUE(owner,code)
);
CREATE TABLE "DataRow" (
  "tableId" text NOT NULL REFERENCES "DataTable"(id) ON DELETE CASCADE,
  id text NOT NULL, value jsonb NOT NULL, expires timestamptz(3),
  PRIMARY KEY ("tableId",id)
);
CREATE INDEX "DataRow_expires_idx" ON "DataRow"(expires);
CREATE TABLE "DataFile" (
  id text PRIMARY KEY, "tableId" text NOT NULL REFERENCES "DataTable"(id) ON DELETE CASCADE,
  name text NOT NULL, mime text NOT NULL, bytes bytea NOT NULL, created timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "DataFile_tableId_idx" ON "DataFile"("tableId");
