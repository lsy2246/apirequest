# 用 MCP 操作 API Request

## 个人使用的限制

在「设置 → 限制与容量」中可以直接搜索全部选项。默认显示常用项和已修改的设置。带「不限」占位符的选项可以填正整数设限，清空或填 0 后保存即可取消。保存后对新请求生效。

个人读取、MCP 调用和 Web 转发默认不限频。公开 Mock 的请求频率单独设置。审批历史总量和资源翻页位置没有上限，单页大小只决定每次返回多少条。转发和脚本并发满时会排队，等待期间可取消。

Web 转发默认不额外设置超时，单次请求、脚本和 MCP 桥接仍使用各自的超时。JSON 请求大小默认 100 MiB，包含封装字段和编码后的内容。取消正文的单独上限后仍需满足传输大小。更新本机 stdio 脚本后请重启对应的 MCP 客户端。

## 全局提示词

在「AI 接入」的第二个标签页「提示词」中填写 Markdown，打开「启用」，点击「保存提示词」。同一工作台的所有令牌共用这份说明。Web 工作台与桌面工作台分别保存设置。

关闭后保存会保留原文，重新启用即可恢复。关闭或只填写空白时，客户端只收到内置说明。只有工作台用户能修改提示词，提示词不会改变令牌权限或审批策略。所有已授权的客户端都能读取启用的内容，请勿填写密钥。

保存后，调用 `workbench_help` 可读取最新的 `instructions`。重新连接 MCP 即可在初始化时收到新说明，无需更换令牌或重新复制配置。Web 桥接的 `apirequest://guide` 和 `manage-workbench` 也会读取最新说明。客户端自行决定如何采用这些说明。

## 接入

在「AI 接入」中新建连接令牌，选择需要的资源和权限，复制界面生成的 MCP 客户端配置。Web 使用本机 Node.js 24 运行 `scripts/workbench-mcp.mjs`，同目录要有 `workbench-tools.json`。检查配置中的脚本绝对路径、后端地址、前端 Origin 和令牌。桌面版使用应用提供的 Streamable HTTP 地址和认证头，运行期间需保持应用打开。

本机可使用回环地址。内网部署需在服务端显式启用 `APIREQUEST_ALLOW_LAN_ACCESS=true`。桥接的 `APIREQUEST_BACKEND` 与 `APIREQUEST_ORIGIN` 必须指向同一 HTTPS 源，使用私有 IPv4 地址且端口一致。桥接拒绝重定向，必须通过证书校验。

在不同机器上运行服务端和客户端时，可在服务端设置下列变量，指定「复制 JSON」生成的客户端配置。路径应在实际运行 MCP 客户端的机器上有效。

| 服务端变量 | 客户端用途 |
| --- | --- |
| `APIREQUEST_MCP_CLIENT_NODE` | Node.js 可执行文件路径 |
| `APIREQUEST_MCP_CLIENT_SCRIPT` | 客户端的 `workbench-mcp.mjs` 路径，同目录放置 `workbench-tools.json` |
| `APIREQUEST_MCP_CLIENT_CA` | 可选，已核实的公开 CA 或自签名证书 PEM 路径，通过 `NODE_EXTRA_CA_CERTS` 传给桥接进程 |

更换客户端机器或轮换自签名证书后，核对这些路径和证书，重新复制配置并重启客户端中的 MCP 连接。无需更改现有令牌的权限。

**读取权限允许获取资源的原始值**，包括认证头、密钥、脚本、请求正文、响应和保存的报告。连接配置本身也包含令牌。请只把配置交给受信任的客户端，避免提交到仓库。历史上未保存、已清理或已被替换的值无法恢复。

| 资源权限 | 可用操作 |
| --- | --- |
| 只读 | 查看原始记录 |
| 读写 | 读取和修改配置 |
| 读取与执行 | 读取和运行任务 |
| 读写与执行 | 读取、修改、执行该资源支持的操作 |

跨资源操作需要同时具备其依赖权限。例如在工作台发送请求需要工作台执行、请求执行和环境读取权限。在资源权限表中，勾选写入或执行会同时授予读取权限，取消读取会清除该行所有权限。短横线表示资源不支持这一操作。选择「全部读取与执行」会清除写入权限，对支持执行的资源授予读取和执行权限，其余资源只读。选择「全部读写与执行」并关闭审批即可直接执行已授权操作。审批开关影响该工作台的连接令牌，已排队的提案仍需处理。只有用户可以管理令牌、调整审批策略和作出审批决定。

## 如何调用

1. 用 `workbench_help` 获取资源字段、示例和审批策略。用 `workbench_actions` 查询当前令牌和平台支持的操作，可传 `{"prefix":"tab."}` 缩小范围。每项包含参数、依赖权限和执行位置。
2. 对已保存资源可直接使用 `workbench_list`、`workbench_get` 和 `workbench_propose_change`。列表按 `nextOffset` 翻页。更新对象按字段合并，数组整体替换。也可以通过 `workbench_execute` 统一调用。
3. 写入和执行时建议传入 `reason` 和唯一的 `idempotencyKey`。仅重试完全相同的操作时复用此键。用户可在 AI 接入页查看变更、执行记录和对应任务。
4. `pending` 表示等待审批。用 `workbench_change_status` 传入 `{"proposalID":"提案的 id"}` 查询。遇到冲突先重读数据，遇到 `applying` 先核实实际状态。不要重复提交尚未确认结果的操作。
5. `applied` 表示操作已提交执行或变更已生效。返回 `result.taskId` 时用 `workbench_task` 查询进度和最终结果，用 `workbench_cancel` 请求停止。会话任务同时传回 `sessionId`。检查终态、HTTP 状态码、脚本和断言结果。临时任务状态可能因过期或进程重启消失，持久化的报告可从相应报告资源读取。

### 操作当前界面或在后台执行

调用 `workbench_state` 查看已连接的界面。存在多个会话时，选择目标 `sessionId` 并在后续调用中指定。断开后需重新获取状态。调用时请移除旧的 `workspace` 参数。令牌中的工作台资源权限仍然有效。

- 在界面调试时，通过 `workbench_execute` 调用 `tab.open` 或 `tab.get` 获取标签页和版本。用 `tab.update` 编辑草稿，调用 `request.send` 发送请求。用户可在原标签页看到响应。通过 `environment.current` 读取当前变量。
- 需要保持界面不变时，调用 `request.run`，传入完整草稿和独立的 `envs`。例如用 `tab.get` 返回的 `request` 作为 `draft`，登录脚本用 `hopp.env.set('localLogin', hopp.response.body.asJSON().token)` 保存变量。通过 `workbench_task` 等待任务完成，将 `result.envs` 作为下次请求的 `envs`，认证头即可引用 `Bearer <<localLogin>>`。桌面端的响应位于 `result.response`，Web 的响应正文位于 `result.body`。

显式读取某环境的本机值用 `environment.values`，传入环境 ID 或 `Global`。`environment.set_values` 按原顺序提交全部已有变量。修改普通变量的共享初始值用 `environment.update`。

审批涉及的草稿会绑定会话、标签页和版本。用户编辑后需重新读取并提交。关闭有未保存修改的标签前，请保存或显式指定丢弃。二进制和表单文件使用 `{name,type,lastModified,base64}` 表示，按 Base64 解码可还原字节。

### 执行位置与任务

- Web 的 `request.run` 可在浏览器未连接时执行。传入完整的 REST 或 GraphQL 草稿 `draft` 和 `envs: {"global":[],"selected":[]}`，按需传入继承脚本和变量。响应正文为 Base64。编辑器、浏览器本地变量和实时连接依赖已连接会话。
- `automation.run` 接受 `planId` 和可选的 `environmentId`。按返回的任务 ID 查询报告。自动化测试是工作台业务功能，界面和 MCP 共用执行服务。
- Web 的 `load_test.start` 接受 `{"name":"local","request":{"url":"http://127.0.0.1:3188/api/echo","method":"GET","headers":{}},"config":{"mode":"requests","requests":2,"concurrency":1,"durationSeconds":10,"timeoutMs":2000}}`。桌面端使用完整 REST 请求草稿。可查询实时指标或停止任务。
- 用 `mock.configure` 提交最新版本号和完整规则，再实际请求 Mock 地址验证结果。抓包和回放依赖已配置的抓包引擎。Cookie 管理仅在桌面端提供。以当前令牌的操作列表为准。

### 后台自动化的流式用例

在已保存的 REST 请求下编辑用例，展开「后台执行协议」。也可以通过 `request_cases` 的 `cases` 或 `changes[].data` 设置 `stream`。省略 `stream` 时按普通 HTTP 请求执行。用例的 `timeoutMs` 覆盖脚本、握手、消息收发和关闭。

**SSE** 示例在收到第二个完整的 `token` 事件后立即断开连接。报告保留截至该事件的响应正文，用 SSE 路径 `[1].data` 可以检查第二个事件的数据。没有 `event` 字段时，事件名为 `message`。流提前结束或超时都会使该用例失败。

```json
{"stream":{"type":"sse","event":"token","occurrence":2}}
```

**WebSocket** 示例发送文本后等待一条消息，随后发起正常关闭。请求地址支持 `ws` 和 `wss`，HTTP 和 HTTPS 地址会分别转换为对应的 WebSocket 地址。连接沿用请求的查询参数和请求头。可按顺序添加多组发送、接收步骤。收到的文本按顺序组成 JSON 字符串数组，二进制消息以 Base64 表示。已有用例切换协议时，请检查原状态码断言。

```json
{
  "stream": {
    "type": "websocket",
    "protocols": [],
    "steps": [{"action":"send","text":"ping"},{"action":"receive"}]
  },
  "assertions": [
    {"id":"handshake","target":"status","path":"","operator":"eq","expected":"101"},
    {"id":"reply","target":"json","path":"[0]","operator":"eq","expected":"pong"}
  ]
}
```

**响应断言** 会统计顶层断言和命名测试。用 `hopp.response.body.bytes()` 读取原始字节，用 `hopp.response.text()` 校验正文。脚本的 JSON 读取方法将超出安全整数范围的整数字段返回为十进制字符串。用例的 JSON 字段断言保留数字和字符串的类型区别，校验数字 ID 时直接填写完整数字，校验字符串 ID 时加上 JSON 双引号。

### Mock 任务与批次

在规则编辑器中填写任务 ID 取值路径，或用 `mock.configure` 设置规则的 `taskKey`，例如 `path.id`、`query.job`、`body.order.id` 或 `headers.x-job-id`。请求头字段名用小写。显式指定字段时，请求必须提供非空字符串或数字。未配置时依次读取 `X-Task-ID` 和路径参数 `:taskId`。

每次测试给相关请求设置同一个 `X-Batch-ID`，下一轮换一个值。规则的响应序列按批次和任务分别计数。同一 Mock 内，同名场景只在相同批次和任务之间共享状态。两个标识都未传时使用服务内的公共进度。标识各限 256 字节。当服务的计数键或场景状态键达到 4096 个时，新增对应的隔离键会在匹配记录中显示 `scope_limit`。`mock.reset` 传 `ruleId` 会重置该规则的所有计数，省略时清空服务的全部计数和场景状态。日志单独保留。

在 Mock 日志页展开「校验请求」，或通过 `workbench_execute` 调用下列操作。需要 `mock` 和 `mock_log` 读取权限。

```json
{"action":"mock.assert","params":{"id":"mock-1","batchId":"run-42","taskId":"7","method":"POST","path":"/callback","headers":{"X-Mode":"json"},"query":{"v":"1"},"body":{"order":{"id":7}},"count":1,"waitMs":500}}
```

`count` 校验满足全部条件的日志数量，可为 0。对象正文和查询参数按提供的字段匹配，字符串正文按全文匹配。可用 `ruleId` 或带时区的 ISO 时间 `since` 缩小范围。默认观察 200 毫秒，`waitMs` 可设为 0 到 10000，异步回调应留足观察时间。返回 `passed`、`expected`、`actual` 和最多十条匹配日志 ID。要同时验证“只调用一次”和“内容正确”，先只按批次和接口校验总次数，再加正文条件校验匹配次数。

### SSE 响应和用例

Mock 的 `sse` 步骤将空行分隔的事件依次发送。`eventDelaysMs` 为每个事件发送前的等待时间，长度必须与事件数相同，首项叠加在步骤延迟之后。未设置时使用 `intervalMs`。`disconnectAfterBytes` 从响应正文开头按 UTF-8 字节计数，包含每个事件末尾的两个 LF。设为 0 时不发送正文，超过正文长度时不会触发该断点。`disconnectAfter` 控制完整发送后是否断开。

```json
{"action":"sse","statusCode":200,"headers":{},"times":1,"delayMs":0,"body":"event: token\ndata: {\"text\":\"你好\"}\n\ndata: [DONE]","eventDelaysMs":[20,400]}
```

在「请求用例」中选择「SSE 事件」，或在 `request_cases` 的 `assertions` 中使用下列字段。用例对收完的有限响应执行断言，忽略注释和未结束的事件。序号从 0 开始，`data` 为多行拼接后的原文，合法 JSON 同时提供 `json` 字段。

```json
[
  {"id":"count","target":"sse","path":"length","operator":"eq","expected":"2"},
  {"id":"kind","target":"sse","path":"[0].event","operator":"eq","expected":"token"},
  {"id":"text","target":"sse","path":"[0].json.text","operator":"eq","expected":"你好"},
  {"id":"done","target":"sse","path":"[1].data","operator":"eq","expected":"[DONE]"}
]
```

### 报告和已保存的压力测试计划

在自动化报告列表选择两份已结束的报告，或使用 `automation_report.compare`。`baseId` 是基准，变动值按目标减去基准计算。按请求、用例、迭代和重复出现的顺序配对。若任一份缺少步骤，仅比较汇总。`automation_report.export` 返回 `fileName`、`contentType` 和 `json` 字符串。导出排除恢复数据，隐藏环境变量值。请求和响应正文仍可能包含敏感信息。

在已保存的 HTTP 请求的压测页可保存新计划，再选择并启动。计划引用已保存的请求，记录保存时的环境 ID 和压测参数。`load_test.run` 需要压测和请求的执行权限、目录和环境的读取权限。用 `workbench_task` 和 `workbench_cancel` 查询和停止。

```json
{"action":"automation_report.compare","params":{"baseId":"run-1","id":"run-2"}}
```
```json
{"action":"automation_report.export","params":{"id":"run-2"}}
```
```json
{"action":"load_test.run","params":{"planId":"saved-plan-id"}}
```

### 大结果

支持分块的读取工具可在参数顶层加 `"chunk":{"offset":0,"limit":48000}`。后续保持查询条件不变，使用返回的 `nextOffset` 和第一块的 `revision`。按顺序拼接所有 `json` 字符串，直到 `nextOffset` 为 null 后再执行 JSON 解析。偏移以 UTF-16 代码单元计。结果发生变化时从头读取。分块只用于读取，避免重复执行变更。

## 开发与验收

操作定义在 `packages/apirequest-data/src/workbench-actions.ts`。新增操作时声明参数、资源、权限、平台和执行位置，复用相应业务服务，更新覆盖清单并补充实际结果断言。运行 `pnpm ci:prepare` 后可执行以下检查。

```sh
node scripts/workbench-coverage.mjs --details
NODE_PATH="$PWD/packages/apirequest-backend/dist" node --test scripts/workbench-mcp.test.mjs scripts/workbench-execution.test.mjs
```

覆盖检查比较编辑器命令、清单纳入的控制器路由和操作定义，区分已映射、部分支持、遗漏、仅用户管理、传输、视图和平台不可用。未分类或失效映射会导致 CI 失败。该统计无法自动识别所有 Vue 组件内部逻辑，也不能代替端到端验收。

集成脚本会创建测试令牌、切换审批策略并写入业务数据。仅对独立的临时实例串行运行。准备使用现有迁移初始化的测试后端（3171），将前端（3000）的 API 和 GraphQL 地址指向该后端，并使用 127.0.0.1 作为主机名。另开终端运行 `node scripts/workbench-preview.cjs` 提供 3188 回显服务。浏览器用例需要可加载的 Playwright 和本机 Chrome。

```sh
MCP_TEST_BACKEND=http://127.0.0.1:3171 node scripts/workbench-mcp.integration.mjs
MCP_TEST_BACKEND=http://127.0.0.1:3171 node scripts/workbench-browser.integration.cjs
```

桌面端在 `desktop/src-tauri` 下运行 `cargo test --locked`。构建带桌面前端的调试应用后，用 `python3 tests/smoke.py target/debug/apirequest-native` 验证原生窗口、审批、文档和重启。
