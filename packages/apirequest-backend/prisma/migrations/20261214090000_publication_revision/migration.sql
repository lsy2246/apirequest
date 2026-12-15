CREATE TABLE "PublicationRevision" (
    "publicationID" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdOn" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "trigger" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "deliveries" JSONB NOT NULL,
    "pending" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "PublicationRevision_pkey" PRIMARY KEY ("publicationID", "revision"),
    CONSTRAINT "PublicationRevision_publicationID_fkey" FOREIGN KEY ("publicationID")
      REFERENCES "PublishedDocs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "PublicationRevision_pending_createdOn_idx" ON "PublicationRevision"("pending", "createdOn");
