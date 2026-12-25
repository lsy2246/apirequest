# 用 JSON 发布目录树和 Markdown 正文

接续[整篇 Markdown 导出](markdown-publication.md)，本次替换其下载方式。保留 /view/{slug} 在线阅读，最新同步地址为 /view/{slug}.json，历史同步地址为 /view/{slug}.json/{hash}。移除独立 .md 及对应历史下载，工作台、公开页面与历史对话框统一使用 JSON。代理示例显式拒绝旧扩展名，防止网页回退。

## 输出契约

```json
{
  "id": "collection",
  "name": "示例",
  "folders": [],
  "documents": [
    {
      "id": "messages",
      "name": "发送消息",
      "content": "## 请求地址\n\nPOST https://example.org/messages"
    }
  ]
}
```

根和子目录具有相同结构，空数组也要保留。目录顺序、文档顺序、稳定 ID 及名称来自所选版本公开投影。正文包含接口说明、示例及继承的请求头。正文不注入目录边界。不会向下游暴露工作区环境对象、脚本、私有配置或任何下游系统的模型权限规则。

## 响应示例折叠（本地待发布）

文档沿用 id、name、content。每个响应示例都在 Markdown 正文中使用原生 `<details>` 与纯文本 `<summary>`，按发布顺序输出，第一项带 open。相同状态码和名称保留各自的内容。响应描述、响应头表格和响应体围栏放在折叠区域内，手写说明在其后原样保留。没有示例时省略这一节。读取方需让代码块保留在折叠区域中。

见 [导出实现](../packages/apirequest-backend/src/published-docs/markdown-export.ts) 和 [导出回归](../packages/apirequest-backend/src/published-docs/markdown-export.spec.ts)。本地发布相关 4 组 Jest 测试 58 项通过。只读获取测试服务器公开的方舟视频生成接口，在本地核对 200 默认展开、400 默认折叠，手写说明和两列字段表均保留。未发布该版本。

## 历史与运行

最新和历史版本均从本次选中的 publicSnapshot 生成。历史共享关闭、哈希缺失或无法唯一匹配时沿用已有回退策略。内容由当前导出逻辑生成，后续排版变化可能影响历史导出文本。旧 markdownSnapshot 列及记录保留，新发布停止填充，无新增迁移。最新 JSON 字符串保留有界缓存，发布成功后替换，改名时转移，撤销时失效。历史读取重新校验共享状态。

本地基线 a8994ee，测试服务器版本 apr-json-YEdayMEU。24 个已有公开快照均成功生成 JSON。缺少快照的早期记录未补造。网页、脚本资源、最新第 25 版、历史第 23 版及禁用的 Markdown 地址已核对，记录见版本目录 revisions.manifest、verification.ok、activated.ok。未运行完整测试或登录态浏览器验收。回退须同步调整调用方地址和基线格式。未推送或发布生产。

## 文件清单

| 变更 | 文件 | 行为 |
|---|---|---|
| 修改 | [aio-multiport-setup.Caddyfile](../aio-multiport-setup.Caddyfile) | 多端口导出转发及旧地址处理 |
| 修改 | [aio-subpath-access.Caddyfile](../aio-subpath-access.Caddyfile) | 单域代理导出转发及旧地址处理 |
| 修改 | [packages/apirequest-backend/src/main.ts](../packages/apirequest-backend/src/main.ts) | 在网页回退之前处理新旧地址 |
| 删除 | packages/apirequest-backend/src/published-docs/latest-markdown-cache.spec.ts | 旧缓存测试移至 latest-json-cache.spec.ts |
| 删除 | packages/apirequest-backend/src/published-docs/latest-markdown-cache.ts | 旧缓存移至 latest-json-cache.ts |
| 新增 | [packages/apirequest-backend/src/published-docs/latest-json-cache.ts](../packages/apirequest-backend/src/published-docs/latest-json-cache.ts) | 恢复最新 JSON 内容缓存 |
| 新增 | [packages/apirequest-backend/src/published-docs/latest-json-cache.spec.ts](../packages/apirequest-backend/src/published-docs/latest-json-cache.spec.ts) | 恢复 JSON 缓存并发、撤销和容量断言 |
| 修改 | [packages/apirequest-backend/src/published-docs/publication-history.spec.ts](../packages/apirequest-backend/src/published-docs/publication-history.spec.ts) | 历史选择及缓存读取断言 |
| 修改 | [packages/apirequest-backend/src/published-docs/publication-history.ts](../packages/apirequest-backend/src/published-docs/publication-history.ts) | 写入网页快照，停止生成旧 Markdown 快照 |
| 修改 | [packages/apirequest-backend/src/published-docs/published-docs.controller.ts](../packages/apirequest-backend/src/published-docs/published-docs.controller.ts) | 返回 application/json |
| 修改 | [packages/apirequest-backend/src/published-docs/published-docs.service.ts](../packages/apirequest-backend/src/published-docs/published-docs.service.ts) | 发布缓存和历史投影 |
| 修改 | [packages/apirequest-backend/src/published-docs/published-docs.service.spec.ts](../packages/apirequest-backend/src/published-docs/published-docs.service.spec.ts) | 发布、刷新与树形导出断言 |
| 修改 | [packages/apirequest-backend/src/published-docs/markdown-export.ts](../packages/apirequest-backend/src/published-docs/markdown-export.ts) | 按每篇文档生成 Markdown，递归输出 JSON |
| 修改 | [packages/apirequest-common/src/components/documentation/PublicationHistoryDialog.vue](../packages/apirequest-common/src/components/documentation/PublicationHistoryDialog.vue) | 复制带哈希的 JSON 地址 |
| 修改 | [packages/apirequest-common/src/components/workbench/DocumentationPublications.vue](../packages/apirequest-common/src/components/workbench/DocumentationPublications.vue) | 列表复制 JSON 地址 |
| 修改 | [packages/apirequest-common/src/components/workbench/PublicationEditor.vue](../packages/apirequest-common/src/components/workbench/PublicationEditor.vue) | 展示 HTML 和 JSON 地址 |
| 修改 | [packages/apirequest-common/src/components/workbench/__tests__/collection-documentation.spec.ts](../packages/apirequest-common/src/components/workbench/__tests__/collection-documentation.spec.ts) | 发布页链接和复制动作断言 |
| 修改 | [packages/apirequest-common/src/pages/view/_id/_version.vue](../packages/apirequest-common/src/pages/view/_id/_version.vue) | 公开页下载 JSON |
| 新增 | [docs/json-markdown-tree.md](json-markdown-tree.md) | 发布、验收与回退说明 |
