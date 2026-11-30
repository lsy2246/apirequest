CREATE TABLE "WorkbenchRequestCases" (
    "requestID" TEXT NOT NULL PRIMARY KEY REFERENCES "UserRequest"("id") ON DELETE CASCADE,
    "ownerUid" TEXT NOT NULL REFERENCES "User"("uid") ON DELETE CASCADE,
    "value" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedOn" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "WorkbenchRequestCases_ownerUid_idx"
    ON "WorkbenchRequestCases" ("ownerUid");
