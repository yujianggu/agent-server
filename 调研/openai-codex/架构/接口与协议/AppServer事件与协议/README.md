# App Server 事件与协议

**主题 ID** `codex.cli.architecture.app-server-protocol` · **类型** 协议参考

**概述**　App Server 为富客户端提供双向 JSON-RPC 通道，客户端可以启动线程和回合、持续接收事件，并回应由服务端发起的审批请求。

**适用范围与核验状态**　2026-11-27 核对官方 App Server 在线协议文档中的 v2 消息、传输和审批。同日用 macOS 桌面应用附带的 `codex-cli 0.171.0-alpha.13.2` 生成并解析了 JSON Schema。下方的握手消息通过 schema 校验，线程与回合启动、回合终态及命令审批的方法名也已核对。模型请求和协议集成测试尚未实跑。App Server 命令属于实验性入口，消息结构以目标二进制生成的 schema 为准。 [协议](https://learn.chatgpt.com/docs/app-server#protocol) · [CLI 命令成熟度](https://learn.chatgpt.com/docs/developer-commands?surface=cli#command-overview)

## 启动与调试命令

| 用途 | 命令 |
| --- | --- |
| 由客户端启动子进程，通过标准输入输出交换 JSONL | `codex app-server` 或 `codex app-server --stdio` |
| 通过本机 Unix socket 连接 | `codex app-server --listen unix://` |
| 通过本机 WebSocket 调试 | `codex app-server --listen ws://127.0.0.1:4500` |
| 生成 TypeScript 协议类型 | `codex app-server generate-ts --out ./bindings` |
| 生成 JSON Schema | `codex app-server generate-json-schema --out ./schemas` |
| 查看当前版本支持的参数和子命令 | `codex app-server --help` |

WebSocket 传输属于实验性功能。表中的参数已用本机 `0.171.0-alpha.13.2` 帮助核对，监听示例未实际启动。 [App Server 传输和类型生成](https://learn.chatgpt.com/docs/app-server#protocol)

## 传输、消息与初始化

- 默认 `stdio` 通过标准输入输出读写 JSONL，每行一条消息。文档也列出 Unix socket 和实验性的 TCP WebSocket。后者在 WebSocket 文本帧中发送单条消息。 [协议与传输](https://learn.chatgpt.com/docs/app-server#protocol)
- 双向请求用 `id` 关联响应。响应携带相同的 `id` 和 `result` 或 `error`。通知没有 `id`，携带 `method`，并按消息定义提供 `params`。App Server 传输的消息省略 `jsonrpc` 字段。 [协议与消息示例](https://learn.chatgpt.com/docs/app-server#protocol)
- 每条连接先发 `initialize`，等待成功后再发 `initialized` 通知。下面两行是在同一连接上分两步发送的客户端消息。 [初始化](https://learn.chatgpt.com/docs/app-server#initialization)

```jsonl
{"id":1,"method":"initialize","params":{"clientInfo":{"name":"kb_demo","title":"KB Demo","version":"0.1.0"}}}
{"method":"initialized"}
```

## 一个回合的消息顺序

| 阶段 | 客户端处理 |
| --- | --- |
| 取得线程 | 调用 `thread/start` 或 `thread/resume`，从响应取得线程 ID。 |
| 开始任务 | 调用 `turn/start`，传入 `threadId` 和输入，从响应记录回合 ID。 |
| 持续渲染 | 用 `item/started`、`item/completed` 跟踪条目，用 `item/agentMessage/delta` 追加文本。 |
| 等待用户决策 | 收到 `item/commandExecution/requestApproval` 或适用的文件修改审批请求时，显示请求与作用范围，以该请求 ID 返回决定。 |
| 处理终态 | 检查 `turn/completed` 里的状态。状态可为 `completed`、`interrupted` 或 `failed`。在终态前连接关闭时，将本地运行标为未知或未完成，并按当前版本支持的历史查询核对。 |

接口和状态来自官方文档。终态前断线的处理属于客户端实现建议。 [生命周期](https://learn.chatgpt.com/docs/app-server#lifecycle-overview) · [事件](https://learn.chatgpt.com/docs/app-server#events) · [审批](https://learn.chatgpt.com/docs/app-server#approvals)

## 三种接口的使用边界

| 接口 | 面向对象 | 常见用途 |
| --- | --- | --- |
| `codex exec --json` | 脚本或作业 | 读取进程输出的事件，例如 `turn.completed`。 |
| `codex app-server` | 与 Codex 运行时双向通信的客户端 | 发送请求、渲染事件、处理服务端审批，例如读取 `turn/completed`。 |
| `codex mcp` / MCP | Codex 与外部工具服务之间的连接 | 让 Codex 调用其他系统的工具，或取用资源。 |

App Server 有独立于 MCP 的协议。官方已移除旧版的 `codex mcp-server` 入口，曾依赖该入口的客户端需要按 App Server 协议迁移。 [非交互 JSONL](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable) · [MCP 配置](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [旧 MCP Server 迁移说明](https://learn.chatgpt.com/docs/mcp-server)

## 集成时锁定协议版本

用将要部署的二进制生成客户端契约，并把版本和 schema 一起记录。升级时至少测握手、三种回合终态和审批往返。使用实验性字段前核对目标版本以及所需的 `experimentalApi` 能力声明。 [生成 schema](https://learn.chatgpt.com/docs/app-server#protocol) · [实验性 API](https://learn.chatgpt.com/docs/app-server#experimental-api-opt-in)

```bash
codex --version
codex app-server generate-json-schema --out ./schemas
```

[返回接口与协议](../README.md) · [线程、回合与工具执行](../../运行机制/线程回合与工具执行/README.md)
