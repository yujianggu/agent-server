# 接入方式与状态隔离

**主题 ID** `codex.cli.architecture.integration-and-isolation` · **类型** 选型参考

**概述**　接入方式由调用方需要的控制粒度决定。为方案选定入口后，分别确定会话历史、代码工作区和权限的边界。

**适用范围与核验状态**　2026-11-27 核对 CLI、SDK、App Server 和 worktree 的在线官方文档。以下选型与评估步骤是基于公开接口的本库建议。服务容量、时延和隔离效果需在实际部署环境验证。 [非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode) · [Codex SDK](https://learn.chatgpt.com/docs/codex-sdk) · [App Server](https://learn.chatgpt.com/docs/app-server)

## 选择面向调用方的入口

| 任务形态 | 入口 | 接入方需要承担的工作 |
| --- | --- | --- |
| 开发者在终端处理具体仓库任务，需要随时追问或手动审批 | `codex` 交互界面 | 选择工作区，确认权限范围，检查变更和测试。 |
| CI 一次任务产出总结、补丁或审查结果 | `codex exec`，按需加 `--json` | 设置执行权限，判断退出状态，解析所需结果并管理日志、版本和凭据。 |
| 内部服务需要用代码创建、继续或恢复线程 | Codex SDK | 保存业务对象到线程 ID 的映射，处理任务状态和超时。 |
| IDE 或自定义界面需要渲染细粒度事件、处理审批或控制回合 | App Server | 实现协议握手、事件和请求关联、审批交互、断线恢复及版本兼容。 |

将 App Server 用在需要富交互的原型之前，先核对部署版本和传输的成熟度。官方将 CLI 中的 App Server 入口标为实验性。 [CLI 命令成熟度](https://learn.chatgpt.com/docs/developer-commands?surface=cli#command-overview) · [SDK 和 App Server 的用途](https://learn.chatgpt.com/docs/codex-sdk)

## 三个独立边界

1. **会话**。同一线程可以继续追加回合。分叉可保留上下文并生成新线程 ID。对两个任务分别记录线程 ID 和当前回合，避免把事件归到错误任务。 [会话的恢复和分叉](https://learn.chatgpt.com/docs/app-server#lifecycle-overview)
2. **文件**。两个运行可以指向同一个工作目录，也可以分别使用独立 checkout。Git worktree 为同一仓库提供分开的工作树，共享仓库元数据。并行修改时，每项任务应记录明确的工作目录和基准分支。 [Git Worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees)
3. **授权**。沙箱定义文件和网络资源能访问到哪里，审批策略定义何时需要确认。worktree 划分路径之后，仍要检查每项任务的可写根目录、外部工具授权和审批配置。 [沙箱与审批](https://learn.chatgpt.com/docs/sandboxing?surface=cli) · [Codex MCP 权限与配置](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## 落地示例

- **只读 CI 摘要**。以当前提交为输入发起一次 `codex exec` 作业，记录提交、CLI 版本、退出码和结果。需要更新 PR 时，由另一个有对应授权的流程提交结果。
- **并行修复两组测试**。为两项任务创建各自的工作目录和线程，收集各自的 diff 与测试结果，再由集成分支合并并运行交叉测试。
- **内部编辑器原型**。从 App Server 的本机 `stdio` 传输开始，先验证回合事件和人工审批，升级时用目标版本生成的 schema 重新核对接口。连接方式与进程管理见 [App Server 事件与协议](../../接口与协议/AppServer事件与协议/README.md)。

[返回架构决策](../README.md) · [npm 启动器与原生运行时](../../系统组成/npm启动器与原生运行时/README.md)
