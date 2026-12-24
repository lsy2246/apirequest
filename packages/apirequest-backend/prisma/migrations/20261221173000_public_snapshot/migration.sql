-- 旧修订只有展示字段，不从当前工作区反推早期可执行内容。
ALTER TABLE "PublicationRevision" ADD COLUMN "publicHash" TEXT, ADD COLUMN "publicSnapshot" JSONB;
CREATE INDEX "PublicationRevision_publicationID_publicHash_idx" ON "PublicationRevision"("publicationID", "publicHash");
