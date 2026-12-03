# 首页 Codex App Server 接入设计

Codex App Server 是首页首版的实际执行后端。Agent Server 保存自有会话、消息、权限和执行记录，由内部 Codex 适配器驱动 App Server。Web 通过本站 HTTP 接口提交任务，并通过单独的 SSE 连接查看进度。首页的路由、公共 API 和事件恢复见[首页前后端设计](../web/首页前后端设计.md)。

## 连接与部署

- **首版进程模型。** Agent Server 在服务端启动 `codex app-server`，通过 stdio 交换 JSONL 消息。连接按服务端执行身份和隔离工作区管理，在该范围内复用；工作区路径、Codex 配置和凭据由服务端的运行环境决定。进程退出时，该连接上的待处理请求归入连接故障处理。每条连接先发送一次 `initialize`，成功后再发送 `initialized`，随后接受业务请求。[官方连接与初始化说明](https://learn.chatgpt.com/docs/app-server#initialization)
- **版本与验证。** 本方案使用本机 Codex CLI `0.172.0` 生成的 JSON Schema 核对请求字段和事件名。上线前固定部署使用的 CLI 版本，将该版本的协议样本纳入适配器契约测试。版本变更时重新生成 Schema 并跑连接、续接、取消和审批的用例。本轮已核对 Schema，真实账户下的运行结果由接入测试记录。
- **实现位置。** `adapters/providers/codex/connection.ts` 负责进程、编解码、请求超时和双向分流，`adapter.ts` 实现 `TurnProvider`，负责线程、回合和事件映射。公开的 HTTP、SSE 和错误类型放在 `packages/protocol`。早期样例可用于理解消息顺序，正式适配按本文约定的连接和审批生命周期实现。[早期 Codex 适配器](../../../调研/server/adapters/codex.js)

## 会话到回合

| 场景 | 调用与持久化 |
| --- | --- |
| 首条消息 | Agent Server 先提交自有会话、用户消息、回合和待执行任务。执行器调用 `thread/start`，收到 `thread.id` 后先保存映射，再调用 `turn/start`。需要续聊的线程使用持久化配置。 |
| 同一会话续聊 | 读取保存的 App Server `threadId`。连接中已有该线程时直接调用 `turn/start`，连接重建后先调用 `thread/resume`。发送本轮输入，复用 App Server 的线程历史。 |
| 源线程核对 | 恢复执行状态时可用 `thread/read` 查看已保存的线程；需要回合或条目详情时使用固定版本支持的读取方法。用户打开历史从 Agent Server 的会话快照读取。 |
| 回合关联 | `turn/start` 响应返回上游回合 ID。Agent Server 持久化自有回合到上游回合的映射，连接按 `threadId`、`turnId` 和 `itemId` 关联通知。提前到达的通知在连接内短暂缓冲，映射确认后按顺序处理。 |

用于持久化的上游标识包括 `providerId`、`providerThreadId`、`providerTurnId` 与绑定的执行环境标识。上游标识留在服务端，公共 URL、消息、审批和结果接口沿用 Agent Server 自有 ID。持久化字段和唯一约束见[数据模型与归属](../data/数据模型与归属.md)。线程与回合的读写行为见[官方 App Server 指南](https://learn.chatgpt.com/docs/app-server)。

### 启动回合的上下文

适配器将用户消息转换为 `turn/start` 的 `input` 数组。项目范围从服务端授权的工作区解析。默认专家和本轮覆盖专家由 Agent Server 解析，每轮重新应用有效配置。可信的执行配置与用户输入、文件摘录等数据分开组装，资源引用经过读取权限检查后才进入上下文。沙箱、审批权限和插件启用状态由运行时配置及服务端授权约束。

本机 Schema 确认 `TurnStartParams` 必需字段为 `threadId`、`input`，当前版本也声明了 `clientUserMessageId`。如部署版本采用该字段，可传入自有消息 ID 便于关联。提交幂等由 Agent Server 的请求记录与持久化约束保证。

Agent Server 通过 `model/list` 读取 Codex 提供的模型选项。前端提交的模型 ID 经过校验。适配器将已选模型传给 `turn/start`，同一上游线程可随回合切换模型。模拟环境使用独立标记的模拟模型。

## 事件、停止与恢复

| App Server 通知 | Agent Server 处理 |
| --- | --- |
| `turn/started` | 进入执行态并对 Web 发布 `turn.started`。以自有回合 ID 记录开始时间。 |
| `item/agentMessage/delta` | 按条目合并文本增量，向 SSE 发布 `message.delta`。 |
| `item/completed` | 校对条目的最终内容。若需修正流式文本，后端用最终条目修正快照并发布 `message.updated`。由完成的文件变更条目生成授权结果引用。 |
| `turn/diff/updated` | 更新相应回合的差异预览。结果可查看时发布 `result.available`。 |
| `thread/tokenUsage/updated` | 保存回合最新用量与线程累计快照，累计值按覆盖处理。用量记录携带来源和可用状态。 |
| `turn/completed` | 映射终态。上游 `completed`、`interrupted`、`failed` 分别对应产品的完成、停止、失败。终态、回复快照和 `turn.finished` 一起提交。 |

通知名称及终态来自本机 Schema 并与[官方 App Server 指南](https://learn.chatgpt.com/docs/app-server)核对。

- **用户停止。** 已进入执行阶段的回合使用 `turn/interrupt`，传入对应的 `threadId` 和 `turnId`，并等待 `turn/completed` 确认结果。停止早于上游回合 ID 时，先记录取消意图，收到 ID 后立即处理。上游确认超时则进入核对流程，保留已经输出的内容和已记录的操作结果。[官方停止回合说明](https://learn.chatgpt.com/docs/app-server#interrupt-a-turn)
- **浏览器断连。** Web 从 Agent Server 的事件记录按游标补流。App Server 连接继续由服务端维持。
- **执行连接断连。** Agent Server 重建进程连接并核对源线程及回合。对于调用已发出、结果尚未确认的 `turn/start`，先按已持久化的关联和可读历史核对。确认终态后补写回合与事件。核对无法判定时，记录执行结果未知并由用户决定下一步，避免重复执行已有外部副作用的任务。

## 审批、文件和用量

- **审批。** 首条真实链路先验收只读环境下的首发、续聊和停止。启用审批能力时，将 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval` 映射为带自有审批 ID 的待审批记录，在会话中展示。用户决定经工作区、回合和审批状态校验后，由适配器在原连接上按原始 JSON-RPC 请求 ID 回复。可用决定来自部署版本允许的范围，超时和连接失效时结束待审批状态，`serverRequest/resolved` 用于确认请求已结束。[官方审批流程](https://learn.chatgpt.com/docs/app-server#file-change-approvals)
- **文件。** App Server 的结果映射为 Agent Server 的结果卡片和下载引用，访问时按项目授权校验。差异事件提供查看依据，撤销设计独立的受控操作，需验证权限、文件版本和更新冲突后执行。
- **Token 用量。** 回合消耗和执行身份的额度分别呈现，采用带来源的字段。上游账户额度按可用的账户接口读取。共享执行身份的额度是否向具体用户展示由产品权限决定，账户快照的百分比和重置窗口按上游返回值展示。[官方账户额度说明](https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt)

## 接入验收

| 用例 | 可验证结果 |
| --- | --- |
| 初始化与首发 | 真实 Codex 连接依次完成握手、创建线程和执行回合。数据库能关联自有会话、上游线程和回合。 |
| 续聊与服务重启 | 同一个会话在连接重建后通过保存的线程继续执行。首页历史与 SSE 恢复从自有存储读取。 |
| 通知顺序与隔离 | 首个事件早于调用响应、不同线程事件交错、同一条目最后补发完整文本时，消息仍按会话和回合正确归属。 |
| 停止与中断 | 验证排队撤销、上游回合 ID 尚未返回时停止、执行中停止、浏览器断连、App Server 退出和完成竞态，最终只落一个终态。 |
| 审批与结果 | 在验收环境验证允许、拒绝、超时、重复决定及连接中断。文件变更卡片与完成条目匹配，未经授权的结果不可读取。 |
| 用量 | 多次收到同一回合或线程更新时，回合记账与线程累计保持一致。 |
