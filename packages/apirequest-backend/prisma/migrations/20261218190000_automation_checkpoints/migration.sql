CREATE TABLE "WorkbenchAutomationCheckpoint" (
    "reportId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "value" TEXT NOT NULL,
    CONSTRAINT "WorkbenchAutomationCheckpoint_pkey" PRIMARY KEY ("reportId", "position"),
    CONSTRAINT "WorkbenchAutomationCheckpoint_reportId_fkey" FOREIGN KEY ("reportId")
        REFERENCES "WorkbenchConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
