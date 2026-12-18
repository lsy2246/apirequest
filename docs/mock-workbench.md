# Mock 工作台

## 部署

Web 后端使用 Prisma 迁移安装表结构和配置版本触发器。核对 `DATABASE_URL` 后，在仓库根目录构建后端，并在服务停机期间执行迁移。

```sh
pnpm --filter apirequest-backend exec prisma generate
pnpm --filter apirequest-backend run build
pnpm --filter apirequest-backend exec prisma migrate deploy
```

桌面端从本地 SQLite 的独立进度记录读取命中次数和场景状态。

## 并发与计数

- 同一服务的请求共享已编译的规则。修改配置、移动规则或导入后，后续请求会使用新版本。访问权限和服务开关仍逐次校验。
- 固定响应按规则和任务合并分配命中序号。后端等待计数成功才返回序号。日志与服务访问统计在响应结束后异步写入，进程异常退出可能丢失尚未完成的写入。
- 多步骤、次数耗尽后穿透及场景流转按依赖的命中键和场景键同步。任务可由规则的 `taskKey`、`x-task-id` 或路径中的 `:taskId` 指定。`x-batch-id` 用于隔离不同批次。
- 暂停规则保留进度。修改响应会清除该规则的命中次数。单条重置清除该规则所有任务的计数，整个服务重置还会清除场景状态。
- 每次匹配都保留完整诊断。Web 端统一使用 gzip 无损压缩诊断记录，日志详情和 MCP 读取时自动还原。完整诊断需要检查所有规则，耗时会随规则数量及条件复杂度增长。

## 排查慢请求

在 Mock 请求日志中打开详情，展开「耗时」。时间字段以毫秒为单位。Web 和桌面端显示的字段随执行路径变化。

| 字段 | 含义 |
| --- | --- |
| `rules`、`candidates` | 配置规则总数和参与最终选择的候选数 |
| `cached`、`stateful` | Web 端是否复用配置、是否需要同步推进状态 |
| `configMs`、`prepareMs` | 获取配置、准备匹配条件的耗时 |
| `allocateMs` | 分配命中序号及推进状态的总耗时，包含以下等待或事务时间 |
| `acquireMs`、`transactionMs` | Web 端取得事务和事务执行耗时 |
| `lockQueryMs` | Web 端加锁查询的往返耗时，包含数据库等待、SQL 执行和通信时间 |
| `lockWaitMs` | 桌面端等待相关运行状态锁的耗时 |
| `traceMs` | 生成完整诊断的耗时 |

## 运行数据库并发回归测试

将 `MOCK_TEST_DATABASE_URL` 指向完成迁移的独立 PostgreSQL 测试库。测试会创建临时服务并删除本次生成的测试数据。未设置该变量时，Jest 跳过这组测试。

```sh
pnpm --filter apirequest-backend exec jest --runInBand --coverage=false mock-runtime.postgres.spec.ts
```

测试覆盖 529 条规则、1 到 100 并发、HTTP 日志回读、场景共享、任务隔离、锁等待、配置变更、权限收紧、移动与重置。
