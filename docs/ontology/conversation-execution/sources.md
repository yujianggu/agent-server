# 会话与执行证据

| 证据 ID | 支持的事实 | 仓库来源 |
| --- | --- | --- |
| E-EXEC-01 | 会话、消息、回合、事件、作业及上游映射的列、主键、外键、唯一和状态约束。当前表定义由 `schemaTables` 汇集。 | [核心数据模型](../../../apps/agent-server/schema/model/core.json) · [当前 Schema](../../../apps/agent-server/schema/index.mjs) |
| E-EXEC-02 | 会话 ID 的十进制格式与取值范围，消息和回合 UUID，模型、反馈与事件投影。 | [共享协议](../../../packages/protocol/src/index.ts) · [标识和状态](../../../packages/protocol/src/primitives.ts) |
| E-EXEC-03 | 会话提交、历史、事件、停止、反馈与附件路由及其入参和授权。 | [HTTP 入口](../../../apps/agent-server/src/transport/http/api.ts) |
| E-EXEC-04 | 会话归属、项目访问、列表查询、置顶归档、任务会话保护、删除和事件游标。 | [可见性与事件写入](../../../apps/agent-server/src/adapters/persistence/model.ts) · [会话查询及维护](../../../apps/agent-server/src/adapters/persistence/conversations.ts) · [项目移除](../../../apps/agent-server/src/adapters/persistence/projects.ts) |
| E-EXEC-05 | 首次提交、续聊、重试及幂等处理，消息、回合、作业与事件的事务边界。 | [提交事务](../../../apps/agent-server/src/adapters/persistence/submissions.ts) · [会话创建](../../../apps/agent-server/src/adapters/persistence/create-conversation.ts) · [请求去重](../../../apps/agent-server/src/adapters/persistence/idempotency.ts) |
| E-EXEC-06 | 领取、续租、守卫派发、线程及上游回合绑定、停止和终态，以及恢复与结果未知路径。 | [作业持久化](../../../apps/agent-server/src/adapters/persistence/executions.ts) · [执行器](../../../apps/agent-server/src/modules/turns/application/runner.ts) |
| E-EXEC-07 | SSE 初始和后续授权检查，事件序号恢复及游标失效后的历史重载。 | [SSE 实现](../../../apps/agent-server/src/transport/http/events.ts) · [游标查询](../../../apps/agent-server/src/adapters/persistence/conversations.ts) · [客户端恢复](../../../apps/web/src/features/chat/useConversation.ts) |
| E-EXEC-08 | 上传附件的物理存放和访问边界，消息中的文件版本引用，执行摘录及重试校验。 | [文本附件](../../../apps/agent-server/src/adapters/attachments/text-files.ts) · [文件版本授权](../../../apps/agent-server/src/adapters/persistence/library-catalog.ts) · [上下文解析](../../../apps/agent-server/src/modules/turns/application/context.ts) · [派发记录](../../../apps/agent-server/src/adapters/persistence/executions.ts) |
| E-EXEC-09 | 本机托管登录的真实执行条件、项目目录的按需解析与启动索引、容器挂载及按十进制会话 ID 定位的状态目录。 | [执行环境检查](../../../apps/agent-server/src/auth-config.ts) · [目录准备](../../../apps/agent-server/src/adapters/providers/codex/working-directory.ts) · [启动目录索引](../../../apps/agent-server/src/named-directory-startup.ts) · [容器适配器](../../../apps/agent-server/src/adapters/providers/codex/container.ts) · [部署选择](../../../apps/agent-server/src/main.ts) |
| E-EXEC-10 | Codex 的终态映射、取消与响应丢失后的结果核对。本地模拟上游覆盖匹配准确性、已结束回复恢复和无法确认的中断。 | [Codex 适配器](../../../apps/agent-server/src/adapters/providers/codex/adapter.ts) · [适配器测试](../../../apps/agent-server/test/provider.test.ts) |
| E-EXEC-11 | 提交幂等与回滚、重试保留原消息、停止前后的状态、租约版本阻断过期写入、游标裁剪，以及已派发作业恢复和 SSE 断开后继续执行。 | [持久化测试](../../../apps/agent-server/test/storage.test.ts) · [HTTP 集成测试](../../../apps/agent-server/test/http.test.ts) |
| E-EXEC-12 | 资料空间会话提交、空间和源端权限变化、派发前复核、受保护资料执行限制，以及 SSE 拒绝释放已被撤权的事件批次。 | [资料会话测试](../../../apps/agent-server/test/library-chat.test.ts) · [资料输入测试](../../../apps/agent-server/test/library-chat-context.test.ts) |
| E-EXEC-13 | 会话选项的模型查询及可选模型校验，后台作业、已派发恢复上下文和终态接口。 | [模型选择](../../../apps/agent-server/src/modules/turns/application/model-selection.ts) · [执行仓储协议](../../../apps/agent-server/src/modules/turns/ports/turn-repository.ts) |
