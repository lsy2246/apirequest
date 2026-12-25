# 响应头说明与发布字段

接续 [JSON 目录与 Markdown 正文](json-markdown-tree.md)。响应示例的整体描述与每一行响应头的说明分别保存。设计页可以在响应头名称、值旁边填写说明，清空后移除该行的可选字段。REST 与 GraphQL 均保留说明，复制示例继续使用现有深拷贝逻辑。

新快照只投影原字段中存在的值与说明。单个示例中任一行包含说明字段，HTML 阅读页和 Markdown 表格就会展示说明列，其他行对应位置留空。上游明确写入的空字符串仍作为原有字段保留。发布端只传递已允许的设计字段，未增加设置项、数据库字段或迁移。

构建时先更新共享数据包，再更新前后端。已有历史不会重新生成，需刷新发布才能得到新的 Markdown。回退到旧版编辑器后，旧校验器会忽略新增的响应头说明，应避免用旧版重新保存含说明的示例。

## 本地验证

共享数据包 Vite 和声明构建、后端生产配置类型检查、涉及 Vue 和用例文件的 ESLint 均通过。Vitest 的 RequestDesign.spec.ts 共 17 项通过，Jest 的 published-docs 共 4 组 59 项通过。以上本地检查未连接数据库。

## 测试服务器更新

2026-12-24 08:23:18 UTC 将测试服务器从 `apr-details-2923425f6f` 切换至 `apr-headers-49cc84719b`。沿用测试端原有访问地址。构建时对比 647 个源映射模块，差异仅在编辑器、响应头表格和共享数据包。后端变更为发布快照模块及数据包的两种模块产物。未执行数据库迁移。切换前后公开页面可访问，入口、设计、预览脚本与构建一致。646 篇文档的 JSON 摘要未变化，原空列仍需刷新发布和下游同步。未执行登录态浏览器验收，未提交、推送或部署生产。

版本目录的 `backend.sha`、`web.sha`、`activated.ok`、`verification.ok` 及构建目录的 `before.info`、`final-check.ok` 保存核对记录。准备和切换进程均已退出，服务自动重启计数为零。

全量类型检查仍有已存在的错误。后端含测试文件时 111 项，内存中对照修改前诊断一致。仓库默认 vue-tsc 1.8.8 与安装的 TypeScript 5.9.3 无法配合启动。用已安装的 vue-tsc 2.1.6 比对，修改前后各 298 项，位置和错误编号一致，三个改动的前端文件没有诊断。未修改依赖。

## 文件清单

| 文件 | 修改内容 |
| --- | --- |
| [REST](../packages/apirequest-data/src/rest-request-response/index.ts) 和 [GraphQL](../packages/apirequest-data/src/gql-request-response/index.ts) | 保留每行可选说明 |
| [设计编辑器](../packages/apirequest-common/src/components/workbench/ExpectedResponses.vue) | 输入及清空说明 |
| [阅读页](../packages/apirequest-common/src/components/collections/documentation/sections/Response.vue) | 按当前示例的字段显示表头和单元格 |
| [发布快照](../packages/apirequest-backend/src/published-docs/public-snapshot.ts) | 区分缺失和显式空值 |
| [设计用例](../packages/apirequest-common/src/components/workbench/__tests__/RequestDesign.spec.ts) | 验证编辑、校验和显示 |
| [导出用例](../packages/apirequest-backend/src/published-docs/markdown-export.spec.ts) | 从设计快照到 Markdown 检查列结构 |
| [本说明](response-header-description.md) | 新增变更和验证记录 |
