# 发布 Markdown

以本地 a8994ee 为基线。公开阅读地址保持 /view/{slug}。下载最新正文用 /view/{slug}.md，历史地址用 /view/{slug}.md/{hash}。旧 .json 下载已移除。只有开放历史且哈希唯一匹配可读修订才返回对应版本，其他情况沿用最新发布的回退规则。用户端复制链接和下载按钮均使用新格式。

## 发布约定

发布时从原有公开投影生成 Markdown，按目录组织请求地址、参数、请求头、正文、字段说明、请求及响应示例和说明。表格处理换行与竖线，代码围栏长于示例中的反引号。输出使用 text/markdown。标题可读，成对的 folder 和 document 注释保留树结构和百分号编码的稳定 ID，正文内同形边界转义。正文可包含 JSON 格式的请求响应示例。发布端不依赖任何下游应用的数据库或模型配置。

保留网页所需 publicSnapshot，迁移 20261224124000_markdown_snapshot 增加可空列 markdownSnapshot。历史快照从本修订的公开内容生成。最新正文按 slug 缓存，重新发布、改地址和撤销会更新或清理相应缓存。回退旧应用前先协调使用新下载地址的调用方，新增列可保留。外部代理应与应用同步更新 .md 转发规则。

## 测试服务器

版本 apr-markdown-9FmfhLG4 已构建及部署。Prisma 仅执行上述一项迁移。24 条可用快照在事务内写入并回读核对，另一个早期修订缺少公开快照，保持空值。在线阅读、最新第 25 版和第 23 版哈希链接均已核对，旧 .json 返回 404。记录见该版本目录的 migration.log、saved.log、revisions.manifest、verification.ok、activated.ok。未启动临时服务，未运行完整自动化测试，未发布生产或推送代码。

## 文件清单

| 变更 | 文件 | 行为 |
|---|---|---|
| 修改 | [aio-multiport-setup.Caddyfile](../aio-multiport-setup.Caddyfile) | 多端口代理转发 Markdown |
| 修改 | [aio-subpath-access.Caddyfile](../aio-subpath-access.Caddyfile) | 子路径代理转发 Markdown |
| 新增 | [docs/markdown-publication.md](markdown-publication.md) | 发布地址、数据库迁移与部署记录 |
| 新增 | [packages/apirequest-backend/prisma/migrations/20261224124000_markdown_snapshot/migration.sql](../packages/apirequest-backend/prisma/migrations/20261224124000_markdown_snapshot/migration.sql) | 增加可空历史 Markdown 列 |
| 修改 | [packages/apirequest-backend/prisma/schema.prisma](../packages/apirequest-backend/prisma/schema.prisma) | 声明独立的 Markdown 快照 |
| 修改 | [packages/apirequest-backend/src/main.ts](../packages/apirequest-backend/src/main.ts) | 在网页回退前转发 .md 并停用 .json |
| 删除 | packages/apirequest-backend/src/published-docs/latest-json-cache.spec.ts | 删除旧缓存测试，迁至 Markdown 缓存测试 |
| 删除 | packages/apirequest-backend/src/published-docs/latest-json-cache.ts | 删除旧导出缓存，迁至 Markdown 缓存 |
| 新增 | [packages/apirequest-backend/src/published-docs/latest-markdown-cache.spec.ts](../packages/apirequest-backend/src/published-docs/latest-markdown-cache.spec.ts) | Markdown 缓存失效及并发夹具 |
| 新增 | [packages/apirequest-backend/src/published-docs/latest-markdown-cache.ts](../packages/apirequest-backend/src/published-docs/latest-markdown-cache.ts) | 按地址缓存最新 Markdown |
| 新增 | [packages/apirequest-backend/src/published-docs/markdown-export.ts](../packages/apirequest-backend/src/published-docs/markdown-export.ts) | 生成树、参数、示例、响应和说明 |
| 修改 | [packages/apirequest-backend/src/published-docs/publication-history.spec.ts](../packages/apirequest-backend/src/published-docs/publication-history.spec.ts) | 历史开关、哈希命中和回退断言 |
| 修改 | [packages/apirequest-backend/src/published-docs/publication-history.ts](../packages/apirequest-backend/src/published-docs/publication-history.ts) | 发布时生成并保存 Markdown 快照 |
| 修改 | [packages/apirequest-backend/src/published-docs/published-docs.controller.ts](../packages/apirequest-backend/src/published-docs/published-docs.controller.ts) | 提供 Markdown 下载及响应头 |
| 修改 | [packages/apirequest-backend/src/published-docs/published-docs.service.spec.ts](../packages/apirequest-backend/src/published-docs/published-docs.service.spec.ts) | 发布、撤销及下载断言 |
| 修改 | [packages/apirequest-backend/src/published-docs/published-docs.service.ts](../packages/apirequest-backend/src/published-docs/published-docs.service.ts) | 读取历史快照并维护最新正文缓存 |
| 修改 | [packages/apirequest-common/src/components/documentation/PublicationHistoryDialog.vue](../packages/apirequest-common/src/components/documentation/PublicationHistoryDialog.vue) | 历史版本下载地址 |
| 修改 | [packages/apirequest-common/src/components/workbench/DocumentationPublications.vue](../packages/apirequest-common/src/components/workbench/DocumentationPublications.vue) | 发布列表复制下载地址 |
| 修改 | [packages/apirequest-common/src/components/workbench/PublicationEditor.vue](../packages/apirequest-common/src/components/workbench/PublicationEditor.vue) | 编辑页展示新地址 |
| 修改 | [packages/apirequest-common/src/components/workbench/__tests__/collection-documentation.spec.ts](../packages/apirequest-common/src/components/workbench/__tests__/collection-documentation.spec.ts) | 发布管理交互断言 |
| 修改 | [packages/apirequest-common/src/pages/view/_id/_version.vue](../packages/apirequest-common/src/pages/view/_id/_version.vue) | 公开阅读页下载 Markdown |
