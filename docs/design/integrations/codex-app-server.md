# Codex App Server 接入设计

浏览器向 Agent Server 提交业务请求，并通过 SSE 接收进度。Agent Server 保存业务会话、消息、权限和事件。Codex App Server 保存 Codex 线程记录、调用大模型并返回回合结果。本文说明两者之间的协议和适配器职责。部署拓扑、项目工作目录和故障接管见[多人项目执行方案](多人项目执行架构.md)，浏览器接口见[首页前后端设计](../web/首页前后端设计.md)。

## 当前实现与集群目标

| 内容 | 当前实现 | 集群目标 |
| --- | --- | --- |
| 模型调用 | managed 模式默认真实执行。托管容器使用模型网关。本机托管登录在启用回环 HTTP、使用 PGlite 且未信任代理头时，使用本机 CLI 登录供各启用的平台用户执行各自的会话。 | 所有有执行权限的用户共用团队的模型服务账号。每个进入执行的新 AI 回合都调用真实模型，生产配置禁止模拟执行和失败后返回模拟回复。 |
| 进程与连接 | 托管容器模式每次执行启动独立的 Docker 容器，经 stdio 连接其中的 Codex App Server。本机执行复用本机子进程。 | 多个 Agent Server 共享业务记录。任务执行器按会话绑定的 Codex 实例选择连接。同机可用 stdio，跨机使用经过认证的内网 WSS。 |
| 线程归属 | 保存业务会话 ID、Codex 线程 ID 及回合之间的对应关系。 | 新增 Codex 实例标识，与线程 ID 一起唯一定位线程。实例接管时，接管方须先取得原 Codex 状态目录（`CODEX_HOME`）的独占写权限。 |
| 文件与工具 | 每个回合使用服务端确定的用户和项目工作目录。多人容器将该目录只读挂载到 `/workspace`，会话状态独立保存。适配器关闭 shell、原生插件及 MCP 工具。 | 项目工作目录按用户和项目准备。工具根据已授权的回合进入对应项目容器，或由 Agent Server 调用外部连接器。 |
| 工具与审批请求 | 本机 Codex 仅为当前回合处理获授权的 `read_project_skill` 只读请求。未支持的工具与审批请求仍拒绝。 | 增加允许的工具及审批处理。记录原连接、请求 ID、业务会话、回合和有效期，复核授权后答复。 |

每条新连接先发送 `initialize`，成功后发送 `initialized`。当前 `connection.ts` 管理子进程、编解码、请求超时和事件分流，`adapter.ts` 实现 `TurnProvider` 接口。跨机时，Codex 主机管理进程生命周期，Agent Server 管理客户端连接。本文依据本机 Codex CLI `0.172.0` 生成的 JSON Schema。升级时需重新核对协议，并运行连接、续聊、取消和审批用例。 [连接实现](../../../apps/agent-server/src/adapters/providers/codex/connection.ts) · [适配器实现](../../../apps/agent-server/src/adapters/providers/codex/adapter.ts) · [官方初始化说明](https://learn.chatgpt.com/docs/app-server#initialization)

## 会话、线程与回合

| 场景 | 调用与记录 |
| --- | --- |
| 首条消息 | Agent Server 先保存业务会话、用户消息、回合和待执行任务。集群方案先为会话分配 Codex 实例。任务执行器调用 `thread/start`，收到 `thread.id` 并保存映射后才调用 `turn/start`。需要续聊时使用持久化线程。 |
| 续聊 | 先用 `thread/read` 核对线程原有工作目录，已加载的线程可开始新回合。重建连接后先调用 `thread/resume`。使用项目容器时，恢复后的新回合仍须按当前授权指定执行环境。 |
| 关联结果 | `turn/start` 返回 Codex 回合 ID。Agent Server 用业务回合 ID 保存对应关系，按连接、`threadId`、`turnId` 和 `itemId` 关联事件。当前适配器在派发前为线程建立事件队列，响应到达后再处理此前收到的事件。 |
| 查看历史 | 浏览器读取 Agent Server 保存的会话与事件。任务执行器需要核实执行结果时，通过 `thread/read` 或固定版本支持的回合查询接口读取 Codex 记录。 |

当前线程表的 `runtime_scope_id` 在本部署固定为 `platform`。双集群需要分别记录“此线程由哪个 Codex 实例管理”和“本回合使用哪个项目工作目录”。两者都由 Agent Server 解析。浏览器使用业务会话、回合、审批和文件 ID。 [数据模型与归属](../data/数据模型与归属.md)

### 回合输入

Agent Server 校验项目所有权、专家版本和文件读取权限，将消息和获准的文件摘录转换为 `turn/start.input`。专家及其绑定技能的指引以本轮文本输入传入。个人或项目单独安装的技能走[项目目录与原生发现流程](../../ontology/conversation-execution/README.md#聊天中的技能使用)，不会把这些技能的正文拼入用户消息。模型选择通过 `model/list` 校验，并可按回合设置。

本机 Codex 在派发前通过 `skills/list` 核对项目技能。显式点名 `$name` 且匹配已核验技能时，适配器为 `turn/start.input` 追加原生 `skill` 项，名称和路径取自服务端。普通自然语言消息保留原文。只读工具仅供模型按需读取本轮项目技能，不能执行脚本。新线程通过 `thread/start` 的 `dynamicTools` 注册该工具。既有线程使用 `thread/resume` 时无法补注册。未注册的旧线程只保证显式点名输入。容器和模拟执行尚未接入这条本机加载路径。[安装与加载边界](../web/用户技能同步与聊天项目安装方案.md)

当前适配器将业务回合 ID 填入 `clientUserMessageId`，用于断线后关联同一次执行。用户重试会产生新的业务回合 ID。业务请求是否重复提交，由 Agent Server 的请求记录与数据库约束判断。 [任务执行代码](../../../apps/agent-server/src/modules/turns/application/runner.ts)

## 事件、停止与恢复

| Codex App Server 通知 | Agent Server 的处理 |
| --- | --- |
| `item/agentMessage/delta`、`item/completed` | 已接入助手文本。按条目合并增量并发布 `message.delta`。最终文本需要修正时，替换业务消息并发布 `message.updated`。 |
| `turn/completed` | 已接入回合结束处理。将 `completed`、`interrupted`、`failed` 分别记为完成、停止和失败，提交最终消息和 `turn.finished` 事件。 |
| `turn/started` | 协议提供开始通知。当前任务执行器在派发时记录执行状态。后续使用该通知时，须与已有开始事件去重。 |
| `turn/diff/updated`、文件变更条目 | 规划用于显示差异和生成文件结果，结果可访问时发布 `result.available`。下载时检查用户和项目权限，撤销修改时还须校验文件版本及写权限。 |
| `thread/tokenUsage/updated` | 规划用于保存回合用量及线程累计快照。重复通知按最新快照处理，用户和项目用量分别归集。 |

- **用户停止。** 按对应线程与回合调用 `turn/interrupt`，用最终状态核对结果。取消早于 Codex 回合 ID 返回时，保留取消意图。集群方案允许任一 Agent Server 接收取消请求，由管理该连接的任务执行器转发。 [官方停止回合说明](https://learn.chatgpt.com/docs/app-server#interrupt-a-turn)
- **浏览器断连。** Agent Server 继续跟踪任务。浏览器重连时再次校验权限，按已收到的事件序号补发。
- **Codex 连接断连。** 当前适配器在本地重建连接后查询近期回合。集群方案需回到原 Codex 实例或已接管其状态目录的实例，必要时分页核对、继续跟踪活跃回合。已经发出的任务如无法判定结果，记录“结果未知”，防止重复执行外部操作。
- **工具与审批。** 计划将 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval` 映射成业务审批。用户的决定绑定到原回合、动作和有效期，通过原连接及原 RPC 请求 ID 回复。超时或连接失效后结束该次审批，`serverRequest/resolved` 可用于核对。 [官方审批流程](https://learn.chatgpt.com/docs/app-server#file-change-approvals)
- **用量与余额。** 回合实际消耗和模型服务账号的账户额度分开记录，均标明来源。账户级信息按业务权限展示。 [官方账户额度说明](https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt)

## 接入验收

| 用例 | 验收结果 |
| --- | --- |
| 多人实际调用模型 | 两名用户分别提交新回合，每个成功回合都能核对到模型网关的推理调用记录。模型通道不可用时返回执行失败。 |
| 首次执行、续聊及实例重启 | 能从业务会话查到对应 Codex 线程和回合，实例接管后定位到原线程记录。 |
| 事件交错、通知早于调用响应、最终文本修正 | 浏览器只收到对应会话的事件，业务消息与最终文本一致。 |
| 排队取消、执行中停止、断线与完成同时发生 | 取消意图可恢复，同一业务回合只记录一次最终状态。 |
| 工具、审批与文件 | 对允许、拒绝、过期、重复决定及连接中断分别验证。结果只对获准的用户可见，外部动作不重复。 |
| 用量 | 多次收到同一累计通知时，回合和线程用量均不会重复累计。 |

上述验收包括尚待接入的协议能力。双集群、项目容器及原生远程执行的部署验收见[多人项目执行方案](多人项目执行架构.md)。
