# 线程、回合与工具执行

**主题 ID** `codex.cli.architecture.execution-lifecycle` · **类型** 机制

**概述**　一次用户请求对应一个回合。回合可以读取项目、调用工具并流式输出多个步骤，同一线程可继续多个回合。线程历史、当前工作目录和权限各自有独立的状态。

**适用范围与核验状态**　2026-11-27 核对 Codex CLI 和 App Server 在线文档。会话术语使用 App Server 的公开定义，缓存实现另见固定版本专题。流程示例用于说明公开行为，未发起模型请求或运行工具。 [App Server 核心概念与生命周期](https://learn.chatgpt.com/docs/app-server#core-primitives) · [CLI 交互指令参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli#built-in-slash-commands)

## 线程、回合与条目

| 对象 | 说明 | 例子 |
| --- | --- | --- |
| Thread / 线程 | 一段可连续推进任务的对话。支持创建、恢复、分叉或归档等操作。 | 让一个线程先解释仓库，再继续审查测试覆盖。 |
| Turn / 回合 | 用户输入及其触发的一次代理运行。 | 发出「找出服务入口」后，等待该回合结束。 |
| Item / 条目 | 组成回合的输入或输出单位，能描述消息、命令、文件修改或工具调用等。 | 查询文件路径对应命令条目，最终说明对应消息条目。 |

`codex resume` 继续已有会话，`codex fork` 从历史创建新会话。重新打开旧会话后，继续处理依赖发生变化的代码时，应重新读取实际工作区。文件内容取决于当前工作目录或所用 worktree。 [App Server 生命周期](https://learn.chatgpt.com/docs/app-server#lifecycle-overview) · [CLI 恢复与分叉](https://learn.chatgpt.com/docs/developer-commands?surface=cli)

## 从指令到工具结果

1. **确定环境和指令**。选择工作目录后读取适用配置与 `AGENTS.md`。配置可指定模型、沙箱和 MCP。项目级配置要求信任项目。 [配置基础](https://learn.chatgpt.com/docs/config-file/config-basic) · [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
2. **开始回合并报告进度**。用户提交任务，代理可输出消息、查文件、运行命令、修改文件或调用 MCP。回合可含多个条目，App Server 通过事件连续报告状态。 [App Server 生命周期](https://learn.chatgpt.com/docs/app-server#lifecycle-overview) · [事件说明](https://learn.chatgpt.com/docs/app-server#events)
3. **按权限处理工具动作**。工具、沙箱与审批策略决定动作能否执行以及是否须等待决策。自定义客户端遇到审批时，要把待决请求显示给有权决定的人，并把决定发回 App Server。 [沙箱和审批](https://learn.chatgpt.com/docs/sandboxing?surface=cli) · [App Server 审批](https://learn.chatgpt.com/docs/app-server#approvals)
4. **完成并验证结果**。模型结束或取消后可以看到终态。要验收「服务能启动」之类的结果，应读取退出状态、日志或测试输出，核对命令的实际运行情况。 [App Server 事件说明](https://learn.chatgpt.com/docs/app-server#events)

## 上下文与缓存

- **会话历史**是继续任务时可恢复的记录。运行过程中模型实际处理的输入具有上下文容量，CLI 的 `/status` 可查看用量，`/compact` 可将更早内容整理为摘要。需要精确复用的路径、验收条件或决定宜保存在项目文档中。 [CLI 状态与上下文压缩](https://learn.chatgpt.com/docs/developer-commands?surface=cli#built-in-slash-commands)
- **缓存**的作用取决于所在层。模型服务可能复用输入前缀计算，客户端可能复用连接或工具目录。继续同一线程只说明历史可继续使用，无法据此判断模型侧是否命中缓存。 [固定版本缓存策略与实现](../../../../codex/架构/运行机制/缓存策略与实现/README.md)

[返回运行机制](../README.md) · [App Server 事件与协议](../../接口与协议/AppServer事件与协议/README.md)
