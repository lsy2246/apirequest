ALTER TABLE "WorkbenchConfig"
    ADD COLUMN "proposalStatus" TEXT,
    ADD COLUMN "proposalEpoch" TEXT,
    ADD COLUMN "proposalExpiresAt" TIMESTAMPTZ(3),
    ADD COLUMN "proposalSummary" TEXT;

CREATE INDEX "WorkbenchConfig_proposal_pending_idx"
    ON "WorkbenchConfig"("ownerUid", "kind", "proposalStatus", "proposalEpoch", "proposalExpiresAt");

CREATE INDEX "WorkbenchConfig_proposal_order_idx"
    ON "WorkbenchConfig"("ownerUid", "kind", "createdOn", "id");
