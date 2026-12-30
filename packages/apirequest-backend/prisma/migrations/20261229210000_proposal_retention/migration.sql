-- 分组键用于数据库聚合。预览所需的任务和筛选信息由应用分批补齐，仍加密保存。
ALTER TABLE "WorkbenchConfig"
  ADD COLUMN "proposalGroupId" TEXT,
  ADD COLUMN "proposalRetention" TEXT;

CREATE INDEX "WorkbenchConfig_proposal_group_idx"
  ON "WorkbenchConfig" ("ownerUid", "kind", "proposalGroupId");
