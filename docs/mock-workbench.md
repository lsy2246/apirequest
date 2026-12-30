# Mock 工作台

## 部署

Web 后端使用 Prisma 迁移安装表结构和配置版本触发器。核对 `DATABASE_URL` 后，在仓库根目录构建后端，并在服务停机期间执行迁移。

```sh
pnpm --filter apirequest-backend exec prisma generate
pnpm --filter apirequest-backend run build
pnpm --filter apirequest-backend exec prisma migrate deploy
```

桌面端从本地 SQLite 的独立进度记录读取命中次数和场景状态。

## 数据与跨请求资源

一级导航「数据」按文件夹组织表。进入表后可切换数据记录、字段设置、变更历史和表设置。每个文件字段保存一个附件，可拖入或替换，在保存记录时上传。表名可以改，脚本使用固定表代码。

可以新建空文件夹、管理子目录、移动表或复制表结构。新表从空字段开始。工作区内的接口、自动化和 Mock 脚本可以直接读写记录和附件，表结构和清空操作仍由管理页面负责。

在请求中点「引用数据」，或在地址、请求头、参数和正文中填写 `<<db.users.first.email>>`。支持 first、last、random 和 next，也可在选择器中按 ID 或条件取值。同次请求的相同选择器复用同一行。next 的位置保存在当前页面或运行进程，重载或创建新执行器后从头开始。未找到记录或字段时停止发送。

文档的「插入数据」读取当前字段说明、记录示例、字段值或媒体文件。插入后保存快照，公开阅读不会访问数据表。抓包和历史记录中有可用正文时，可以将正文保存到文本或 JSON 字段。

### 用脚本模拟视频任务

在数据页新建 videos 表，添加文本字段 model、state。在 Mock 中自行配置创建和查询路由。以下示例在查询时按创建时间推进状态，查看数据记录不会改变状态。

```js
const tasks = db.table("videos")
const row = await tasks.insert(
  { model: request.body?.model, state: "queued" },
  { idempotencyKey: request.headers["idempotency-key"] }
)
return { body: { task_id: row.id, state: row.state } }
```

```js
const tasks = db.table("videos")
const row = await tasks.get(request.params.id)
if (!row) return { statusCode: 404, body: { error: "not_found" } }
if (!["queued","running"].includes(row.state)) return {body:row}
const elapsed = Date.now() - Date.parse(row.createdAt)
const state = elapsed >= 15000 ? "succeeded" : elapsed >= 3000 ? "running" : row.state
return { body: state === row.state ? row : await tasks.update(row.id,{state},{ifVersion:row.version}) }
```

- 公开规则应使用脚本中指定的表名，并明确选择允许返回的字段。MCP 还需要令牌的 `tables` 权限，`tables.query` 供查询，`tables.mutate` 沿用审批策略。浏览器管理接口使用同源登录态及 `POST /v1/workbench-mcp/tables`。
- `db.table(code)` 支持 get、find、findOne、count、insert、insertMany、update、upsert、delete 和 increment。更新和删除需要 `{ ifVersion: row.version }`。查询支持等值、gt、gte、lt、lte 和 in。分页返回 items 和 total。精确小数使用字符串。
- 脚本内的操作共用一个事务。`db.transaction(fn)` 复用这个边界。Mock 在响应校验通过后提交，包括设计好的 429、503。预览无真实表访问权限。接口或自动化前置、后置脚本分别提交，已发出的网络请求不能回滚。表版本冲突会拒绝提交，不自动重放脚本。重置命中次数、清空日志、修改规则均不会删除表记录。
- `db.scope()` 返回 Mock 批次和任务构成的隔离键。需要按批次隔离时应显式存储这个字段，并在查询时使用相同条件。相同幂等键和相同数据可以复用记录。
- 「设置 → 限制与容量 → 数据表」统一配置工作区资源。默认单条记录按 UTF-8 JSON（含系统字段）计 10 MiB，单个附件和导入文件各 100 MiB。工作台按大小和条数自动分批导入，前面已经成功的批次不会因后续失败撤销。查询每页最多 500 条。表字段数、文件夹数、记录数、文件数、总容量和变更历史不设业务配额。实际容量受存储空间、请求、内存和执行时间影响。
- 脚本在首次访问时读取当前配置，默认每次执行最多 1,000 次操作，读取结果与上传各累计 20 MiB，不单独限制访问的表数或上传个数。使用 `db.file("assets").upload({name,mime,base64})` 上传，将返回的 id 写入文件字段。使用 `db.file("assets").get(id)` 获取文件。Base64 编解码需要额外内存，大附件优先在网页中分块上传、流式下载。脚本失败会撤销暂存写入。
- 记录过期时间按创建时的表设置计算，修改保留时间不影响已有记录。历史自动保存字段快照，清空或过期后仍可查，删除整表时一起移除。历史中缺失的旧字段内容无法补回。默认每 10 分钟检查一次，上传满 24 小时且无当前记录或历史引用的附件才可回收。CSV 和 JSON 导出业务字段，文件字段只含引用。
- 压测可选择 JSON 字段替换请求正文。确认前冻结快照，顺序、随机无放回或按分片循环，最多 500 条、1 MiB。网址和认证信息继续采用原请求，压测不逐条回写。
- [渠道波动](../scripts/fixtures/channel-phases.mock.cjs)、[缓存生命周期](../scripts/fixtures/cache-lifecycle.mock.cjs)和 [Vidu 素材](../scripts/fixtures/vidu-material.mock.cjs) 示例分别使用 `channel_phases`、`cache_lifecycle`、`vidu_material`。表需要文本字段 scope、kind 和 JSON 字段 value。渠道波动可设置任务键 `body.messages.0.content`，依次模拟 fast、slow、busy、recover、normal。缓存示例消息格式为 `TS_LAB:批次前缀:后缀:偏移秒数`。

### 旧规则迁移

执行器不再读写 `request.state`。升级前停止写入，备份工作台，使用部署环境的数据库连接和工作台用户 ID。先只读预检，安装 Prisma 迁移后、启动新版前执行转换。

```sh
node scripts/migrate-mock-tables.mjs
pnpm --filter apirequest-backend exec prisma migrate deploy
node scripts/migrate-mock-tables.mjs --apply "$PRIVATE_BACKUP_FILE"
```

脚本读取 `DATABASE_URL` 和 `WORKSPACE_UID`。备份文件必须是受保护目录中未使用的新路径。正式转换在同一个事务内替换脚本和迁入记录，保留场景和命中次数。资源按 ID 拆行，原有批次和任务隔离键保持不变。飞书收件箱仅能保存新请求正文，旧计数无法还原历史正文。未识别的状态、缺少资源时间或容量超限时应先核对原始对象。

切换后按服务抽查创建、查询、失败、恢复、删除、权限、到期和文件访问。回滚时先停写，保全切换后的新数据，恢复配套整库备份和旧版程序。仅回退程序无法恢复已转换的规则。脚本备份仅含旧配置和状态，不能代替整库备份。备份不要加入 Git。

构建后端后用 `NODE_PATH=packages/apirequest-backend/dist node --test scripts/mock-script-state.test.mjs` 检查沙盒、迁移、故障恢复、缓存和压测采样。

## 并发与计数

- 同一服务的请求共享已编译的规则。修改配置、移动规则或导入后，后续请求会使用新版本。访问权限和服务开关仍逐次校验。
- 固定响应按规则和任务合并分配命中序号。后端等待计数成功才返回序号。日志与服务访问统计在响应结束后异步写入，进程异常退出可能丢失尚未完成的写入。
- 多步骤、次数耗尽后穿透及场景流转按依赖的命中键和场景键同步。任务可由规则的 `taskKey`、`x-task-id` 或路径中的 `:taskId` 指定。`x-batch-id` 用于隔离不同批次。
- 仅修改规则显示名称或暂停规则时保留进度与脚本状态。修改响应会清除该规则的命中次数。单条重置清除该规则所有任务的计数，整个服务重置还会清除场景状态。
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
