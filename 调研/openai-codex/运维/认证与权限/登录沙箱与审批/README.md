# 登录、沙箱与审批

**主题 ID** `codex.cli.operations.auth-permissions` · **类型** 运行手册

**概述**　认证决定以哪个身份访问服务及其产品权益。沙箱约束模型发起的本地进程可访问的文件和网络。审批策略决定哪些请求需要额外审核。排查权限时分别核对三项。

**适用范围与核验状态**　适用于 Codex CLI 本地运行。2026-11-27 核对 OpenAI 在线认证、权限和指令文档。设备授权、企业访问令牌和权限配置受当前版本、账号和管理策略约束。以下配置和认证流程未用真实凭据实测。 [认证文档](https://learn.chatgpt.com/docs/auth?surface=cli) · [审批与沙箱](https://learn.chatgpt.com/docs/agent-approvals-security) · [登录命令](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-login)

## 选择和检查认证

| 场景 | 操作 | 需要确认 |
| --- | --- | --- |
| 本地个人使用 | `codex login`，在浏览器完成登录。 | 确认登录账号、目标工作区和 Codex 使用权益。 |
| 终端与浏览器在不同机器 | 可用时运行 `codex login --device-auth`，按设备授权提示完成流程。 | 账号或工作区允许设备授权，且授权提示由本次运行生成。 |
| 使用 OpenAI Platform API 计费 | 在已有 `OPENAI_API_KEY` 环境变量时运行 `printenv OPENAI_API_KEY \| codex login --with-api-key`。 | API 项目权限和计费设置有效。部分依赖 ChatGPT 工作区的功能受限。 |
| CI 单次调用 | 在受信任的执行器为 `codex exec` 注入 `CODEX_API_KEY`，或使用官方 Action 的 secret 参数。 | 只向需要该凭据的步骤或进程注入，并限制受信任的输入。 |
| 企业 CI 需要 ChatGPT 工作区身份 | 有权限的企业工作区可按文档使用 Codex access token。 | 确认工作区授权、有效期与轮换方式。 |

`codex login status` 可查看实际认证方式。退出码为 0 表示检查到了登录凭据。进一步确认模型或工作区权限时，需要从目标环境执行一次低权限请求。`codex logout` 清除当前存储的登录凭据。 [认证与登出](https://learn.chatgpt.com/docs/auth?surface=cli#check-authentication-or-sign-out) · [自动化认证](https://learn.chatgpt.com/docs/non-interactive-mode#authenticate-in-automation)

## 凭据存储

`cli_auth_credentials_store` 支持 `file`、`keyring`、`auto` 和 `ephemeral`。`file` 在 `CODEX_HOME` 下使用 `auth.json`，`keyring` 使用系统凭据库，`auto` 优先用系统凭据库，`ephemeral` 仅在当前进程内保留。管理策略可约束允许的选项。把 `auth.json` 当作登录密钥保管，保持在仓库、运行产物和支持工单之外。 [凭据存储](https://learn.chatgpt.com/docs/auth#credential-storage)

## 按任务配置权限

| 任务 | 沙箱与审批选择 | 验证 |
| --- | --- | --- |
| 阅读、分析和规划 | `read-only`。有人值守且需要按次批准例外时选择 `on-request`。 | 用 `/status` 和 `/permissions` 检查生效的模式。 |
| 在工作区改代码并跑测试 | `workspace-write` 与 `on-request`。 | 确认工作目录、可写范围和可选的网络权限。 |
| 无人值守生成只读摘要 | `read-only`，按 CI 的审批策略禁用交互审批。 | 确认预期命令能在沙箱内完成，无人值守时能正常返回结果。 |

以下命令将交互式会话限制为只读，并允许按请求审批。进入会话后，按任务所需从 `/permissions` 检查或调整权限。

```sh
codex --sandbox read-only --ask-for-approval on-request
```

`never` 控制是否出现审批请求，沙箱仍独立限制本地访问。管理规则可以限制用户可选择的配置。MCP 服务器和应用连接器还各自有权限、凭据和工具副作用。使用这些工具前要检查服务器的实际来源和授权范围。 [沙箱与审批组合](https://learn.chatgpt.com/docs/agent-approvals-security#common-sandbox-and-approval-combinations) · [MCP](https://learn.chatgpt.com/docs/extend/mcp)

[返回认证与权限](../README.md)
