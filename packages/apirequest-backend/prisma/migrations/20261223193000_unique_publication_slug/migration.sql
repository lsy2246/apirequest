-- 不合并同名文档。创建唯一索引失败时保留原结构。
BEGIN;
CREATE UNIQUE INDEX "PublishedDocs_slug_key" ON "PublishedDocs"("slug");
DROP INDEX "PublishedDocs_slug_version_key";
ALTER TABLE "PublishedDocs" DROP COLUMN "version", DROP COLUMN "autoSync";
COMMIT;
