-- 新修订写入发布时的 Markdown，旧版只从同一修订的公开投影生成。
ALTER TABLE "PublicationRevision" ADD COLUMN "markdownSnapshot" TEXT;
