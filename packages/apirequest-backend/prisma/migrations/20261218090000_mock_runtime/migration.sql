BEGIN;
-- Configuration edits and live allocations must see a single generation.
ALTER TABLE "MockServer" ADD COLUMN "configVersion" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE TABLE "MockRuntime" (
  "mockServerID" TEXT NOT NULL REFERENCES "MockServer"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('hit','state')),
  "keyHash" TEXT NOT NULL,
  key TEXT NOT NULL,
  hits BIGINT NOT NULL DEFAULT 0,
  state TEXT,
  PRIMARY KEY ("mockServerID", kind, "keyHash")
);
CREATE TABLE "MockServerStats" (
  "mockServerID" TEXT PRIMARY KEY REFERENCES "MockServer"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "hitCount" BIGINT NOT NULL DEFAULT 0,
  "lastHitAt" TIMESTAMPTZ(3)
);
INSERT INTO "MockServerStats" SELECT id, "hitCount", "lastHitAt" FROM "MockServer";
-- Hash the index key only. Scenario names can exceed a btree index entry.
INSERT INTO "MockRuntime" ("mockServerID",kind,"keyHash",key,hits)
SELECT id,'hit',encode(sha256(convert_to(k,'UTF8')),'hex'),k,v::bigint
FROM "MockServer", LATERAL jsonb_each_text(NULLIF("ruleSet"->'hits','null'::jsonb)) h(k,v);
INSERT INTO "MockRuntime" ("mockServerID",kind,"keyHash",key,state)
SELECT id,'state',encode(sha256(convert_to(k,'UTF8')),'hex'),k,v
FROM "MockServer", LATERAL jsonb_each_text(NULLIF("ruleSet"->'states','null'::jsonb)) s(k,v);
UPDATE "MockServer" SET "ruleSet" = "ruleSet" - 'hits' - 'states'
WHERE jsonb_typeof("ruleSet") = 'object';
ALTER TABLE "MockServer" DROP COLUMN "hitCount", DROP COLUMN "lastHitAt";

CREATE FUNCTION mock_config_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."configVersion" := gen_random_uuid();
  RETURN NEW;
END;
$$;
CREATE TRIGGER mock_config_version BEFORE UPDATE ON "MockServer"
FOR EACH ROW EXECUTE FUNCTION mock_config_version();
COMMIT;
