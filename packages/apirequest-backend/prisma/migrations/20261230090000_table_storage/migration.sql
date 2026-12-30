BEGIN;
-- 旧安装未建表时，离线工具先生成暂存结果。此处与规则切换一起提交。
DO $$
DECLARE job record; t jsonb;
BEGIN
 FOR job IN SELECT id,"ownerUid",value::jsonb AS plan FROM "WorkbenchConfig" WHERE kind='mock-table-upgrade' FOR UPDATE LOOP
   UPDATE "MockServer" SET "ruleSet"=job.plan->'config'
     WHERE id=job.plan->>'id' AND "workspaceID"=job."ownerUid" AND "deletedAt" IS NULL
       AND "configVersion"=(job.plan->>'version')::uuid;
   IF NOT FOUND THEN RAISE EXCEPTION 'Mock 配置已变更，请重新停写预检 %',job.id; END IF;
   FOR t IN SELECT * FROM jsonb_array_elements(job.plan->'tables') LOOP
     INSERT INTO "DataTable"(id,owner,code,meta) VALUES(t->>'id',job."ownerUid",t#>>'{meta,code}',t->'meta');
     INSERT INTO "DataRow"("tableId",id,value,expires)
     SELECT t->>'id',r->>'id',r,(r->>'expiresAt')::timestamptz FROM jsonb_array_elements(t->'rows') r;
   END LOOP;
   UPDATE "MockRuntime" SET state=NULL WHERE "mockServerID"=job.plan->>'id' AND kind='hit' AND state IS NOT NULL;
   DELETE FROM "WorkbenchConfig" WHERE id=job.id;
 END LOOP;
END $$;
-- 已登记过的迁移保持不变。只在升级事务中读取开发版 JSON 列。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "MockRuntime" h JOIN "MockServer" s ON s.id=h."mockServerID" WHERE h.kind='hit' AND h.state IS NOT NULL AND s."deletedAt" IS NULL)
    OR EXISTS (SELECT 1 FROM "MockServer" s,
      LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s."ruleSet"->'rules')='array' THEN s."ruleSet"->'rules' ELSE '[]'::jsonb END) r,
      LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r->'steps')='array' THEN r->'steps' ELSE '[]'::jsonb END) step
      WHERE s."deletedAt" IS NULL AND step->>'action'='script'
        AND step#>>'{script,code}' ~ '^\s*//[[:blank:]]*@mock-state\M') THEN
    RAISE EXCEPTION '请先用 scripts/migrate-mock-tables.mjs 核对并迁出开发版 Mock 状态';
  END IF;
END $$;

ALTER TABLE "DataFile" DROP COLUMN retained, DROP CONSTRAINT "DataFile_pkey", ADD PRIMARY KEY ("tableId",id);
ALTER TABLE "DataTable" ADD COLUMN "schemaVersion" integer NOT NULL DEFAULT 1;
CREATE INDEX "DataRow_tableId_expires_idx" ON "DataRow" ("tableId",expires);
CREATE TABLE "DataKey" (
  "tableId" text NOT NULL REFERENCES "DataTable"(id) ON DELETE CASCADE,
  source text NOT NULL, key text NOT NULL, "rowId" text NOT NULL, payload text NOT NULL,
  PRIMARY KEY("tableId",source,key)
);
CREATE INDEX "DataKey_tableId_rowId_idx" ON "DataKey" ("tableId","rowId");
INSERT INTO "DataKey"
SELECT t.id, k->>'source', k->>'key', k->>'id', k->>'payload'
FROM "DataTable" t CROSS JOIN LATERAL jsonb_array_elements(t.keys) WITH ORDINALITY AS s(k,n)
JOIN "DataRow" r ON r."tableId"=t.id AND r.id=k->>'id'
WHERE r.expires IS NULL OR r.expires > now() ORDER BY n DESC
ON CONFLICT DO NOTHING;
INSERT INTO "DataChange" ("tableId","changeId","rowId",value)
SELECT t.id, c->>'id', c->>'rowId', c
FROM "DataTable" t CROSS JOIN LATERAL jsonb_array_elements(t.changes) WITH ORDINALITY AS s(c,n)
ORDER BY n DESC ON CONFLICT DO NOTHING;
ALTER TABLE "DataTable" DROP COLUMN changes, DROP COLUMN keys;

-- 多个文件拆成相邻的单文件列，同步转换当前记录及历史快照。
CREATE FUNCTION pg_temp.split_files(obj jsonb, name text, cols text[]) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE result jsonb:=obj; i int;
BEGIN
  IF jsonb_typeof(obj->name) IS DISTINCT FROM 'array' THEN RETURN obj; END IF;
  result:=jsonb_set(result,ARRAY[name],coalesce(obj->name->0,'null'::jsonb));
  FOR i IN 2..jsonb_array_length(obj->name) LOOP
    result:=jsonb_set(result,ARRAY[cols[i]],obj->name->(i-1));
  END LOOP;
  RETURN result;
END $$;
DO $$
DECLARE t record; f jsonb; field text; cols text[]; extra jsonb; n int; suffix int; candidate text; taken text[];
BEGIN
 FOR t IN SELECT id,meta FROM "DataTable" LOOP
   extra:='[]'; SELECT array_agg(x->>'name') INTO taken FROM jsonb_array_elements(t.meta->'fields') x;
   FOR f IN SELECT * FROM jsonb_array_elements(t.meta->'fields') LOOP
     IF f->>'type' IN ('file','files') THEN
       field:=f->>'name'; cols:=ARRAY[field]; suffix:=1;
       SELECT max(CASE WHEN jsonb_typeof(v)='array' THEN jsonb_array_length(v) ELSE 1 END)
       INTO n FROM (
         SELECT value->field v FROM "DataRow" WHERE "tableId"=t.id UNION ALL
         SELECT value->'before'->field FROM "DataChange" WHERE "tableId"=t.id UNION ALL
         SELECT value->'after'->field FROM "DataChange" WHERE "tableId"=t.id UNION ALL
         SELECT f->'default'
       ) q;
       WHILE cardinality(cols)<n LOOP
         suffix:=suffix+1; candidate:=left(field,63-length(suffix::text)-1)||'_'||suffix;
         IF NOT candidate=ANY(taken) THEN
           cols:=array_append(cols,candidate); taken:=array_append(taken,candidate);
         END IF;
       END LOOP;
       UPDATE "DataRow" SET value=pg_temp.split_files(value,field,cols)
        WHERE "tableId"=t.id AND jsonb_typeof(value->field)='array';
       UPDATE "DataChange" SET value=value||jsonb_build_object(
        'before',pg_temp.split_files(value->'before',field,cols),'after',pg_temp.split_files(value->'after',field,cols))
        WHERE "tableId"=t.id AND (jsonb_typeof(value->'before'->field)='array' OR jsonb_typeof(value->'after'->field)='array');
       f:=f||'{"type":"file"}'::jsonb;
       IF jsonb_typeof(f->'default')='array' THEN
         FOR i IN 2..cardinality(cols) LOOP
           extra:=extra||jsonb_build_object('name',cols[i],'type','file','default',f->'default'->(i-1));
         END LOOP;
         f:=jsonb_set(f,'{default}',coalesce(f->'default'->0,'null'::jsonb));
       ELSE
         FOR i IN 2..cardinality(cols) LOOP
           extra:=extra||jsonb_build_object('name',cols[i],'type','file');
         END LOOP;
       END IF;
     END IF;
     extra:=extra||f;
   END LOOP;
   UPDATE "DataTable" SET meta=jsonb_set(meta-'history'-'grants'-'scriptFiles'-'task','{fields}',extra) WHERE id=t.id;
 END LOOP;
END $$;

-- 以整数位数和有效数字构造精确排序键，避免 numeric 长度上限以及双精度舍入。
CREATE FUNCTION apr_decimal_key(v text) RETURNS text LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE AS $$
  WITH parts AS (SELECT split_part(ltrim(v,'-'),'.',1) i,rtrim(split_part(v,'.',2),'0') f),
  digits AS (SELECT lpad(length(i)::text,10,'0')||i||'.'||f AS d, i='0' AND f='' AS zero FROM parts)
  SELECT CASE WHEN left(v,1)='-' AND NOT zero THEN '0'||translate(d,'0123456789','9876543210')||':' ELSE '1'||d END FROM digits
$$;
COMMIT;
