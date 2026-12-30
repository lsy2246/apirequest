// 各端以同一份默认值启动。后台设置只替换数值，读取旧记录时不改写已保存的请求与脚本。
export const capacityDefaults = {
  rateWindowSeconds: 10,
  workspaceReads: 0,
  batchReads: 0,
  externalMcp: 0,
  publicMock: 100,
  relayRequests: 0,
  relayConcurrency: 32,
  relayTimeoutSeconds: 0,
  relayBodyMiB: 0,
  scriptedResponseMiB: 100,
  executionTimeoutMs: 120000,
  responsePreviewKiB: 256,
  collectionImportMiB: 50,
  configImportMiB: 90,
  detailBatchSize: 200,
  eventConnections: 16,
  folderPageSize: 200,
  configPageSize: 100,
  workspaceImportTimeoutSeconds: 30,
  syncFileMiB: 90,
  syncTimeoutSeconds: 45,
  mockBodyMiB: 20,
  mockRegexInputKiB: 64,
  mockRulesMiB: 1,
  mockFilesMiB: 20,
  automationMaxIterations: 0,
  automationMaxDelaySeconds: 60,
  loadMaxConcurrency: 32,
  loadMaxRequests: 0,
  loadSampleRows: 500,
  loadSampleMiB: 1,
  tableCallTimeoutMs: 5000,
  loadMaxDurationSeconds: 0,
  loadMaxTimeoutMs: 120000,
  loadMaxAttempts: 0,
  jsonBodyMaxMiB: 100,
  graphqlComplexity: 50,
  proposalPageSize: 20,
  proposalTtlMinutes: 15,
  taskResultMinutes: 60,
  mcpBridgeConcurrency: 8,
  mcpBridgeTimeoutMs: 20000,
  caseDefaultTimeoutMs: 10000,
  caseFileMiB: 10,
  executionScriptChars: 262144,
  mockSseDurationMs: 60000,
  mockStepDelayMs: 60000,
  mockUpstreamTimeoutMs: 120000,
  mockDefaultUpstreamMs: 30000,
  mockScriptChars: 65536,
  mockScriptTimeoutMs: 5000,
  mockDefaultScriptMs: 1000,
  mockScriptConcurrency: 4,
  mockScriptQueue: 64,
  socketMessageKiB: 1024,
  socketBufferKiB: 2048,
  mockSocketMessageKiB: 1024,
  mockSocketPending: 100,
  mockSocketLogCount: 200,
  mockSocketLogKiB: 64,
  mockSocketMessages: 50,
  mockSocketReplyKiB: 64,
  historyPageSize: 30,
  historyRetentionDays: 36500,
  historyMetadataKiB: 1024,
  historyDownloadMs: 600000,
  loadReportPageSize: 100,
  snapshotTextChars: 65536,
  syncPreviewCount: 4,
  syncPreviewMinutes: 5,
  webhookTimeoutMs: 10000,
  webhookAttempts: 3,
  webhookFailures: 100,
  webhookDetails: 20,
  feishuFailures: 10,
  feishuDetails: 3,
} as const

export type CapacityKey = keyof typeof capacityDefaults
export type WorkbenchCapacity = Record<CapacityKey, number>
let limits: WorkbenchCapacity = { ...capacityDefaults }

export function setWorkbenchCapacity(values: Partial<WorkbenchCapacity>) {
  limits = { ...capacityDefaults, ...values }
}

export function workbenchLimit(key: CapacityKey) {
  return capacityValue(key, limits[key])
}

// 运行次数与时长只用于大小比较。0 表示不额外限制，不能将它传给分页、定时器或缓冲区。
const optionalCounts = new Set<CapacityKey>([
  "loadMaxRequests",
  "loadMaxDurationSeconds",
  "automationMaxIterations",
])

export function capacityValue(key: CapacityKey, value: number) {
  return value === 0 && optionalCounts.has(key) ? Infinity : value
}

export function allowsZeroCapacity(key: CapacityKey) {
  return capacityDefaults[key] === 0 || key === "publicMock"
}
