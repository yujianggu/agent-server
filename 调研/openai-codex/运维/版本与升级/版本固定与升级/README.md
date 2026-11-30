# 版本固定、升级与回退

**主题 ID** `codex.cli.operations.versioning` · **类型** 运行手册

**概述**　日常更新沿用原安装渠道。供团队和 CI 复用的命令明确固定 CLI 版本，升级前核对变更记录，升级后重新检查认证、配置和任务输出。

**适用范围与核验状态**　适用于 Codex CLI 公共发布版和安装于 GitHub Actions runner 的 CLI。于 2026-11-27 核对 OpenAI CLI 文档与变更日志。`0.172.0` 是日志所列的具体发行版本，用于演示固定版本。此处未执行安装、升级或回退。 [CLI 安装与更新](https://learn.chatgpt.com/docs/codex/cli) · [版本记录](https://learn.chatgpt.com/docs/changelog?date=2026-11-24)

## 选定升级方式

| 情况 | 做法 |
| --- | --- |
| 个人终端希望跟进稳定发布 | 核对变更日志，沿用当前安装渠道提供的更新方式。npm 安装可显式选择 `@latest`。 |
| 团队脚本需要可复现 | 记录目标版本、平台与安装渠道。npm 使用带版本的包名，GitHub Action 配置 `codex-version`。 |
| 独立安装器或应用内 CLI | 优先遵循对应渠道的官方更新方式。`codex update` 由支持自更新的发行版提供。 |
| 需要试用 Alpha 或其他预发行版 | 在独立测试执行器比较行为，记录完整版本标记。 |

先确认当前 `codex` 来自哪里。下列两条安装命令分别展示 npm 的更新和固定版本方式，按需要执行其中一条。

```sh
command -v codex
codex --version

# 跟随 npm latest 标签
npm install -g @openai/codex@latest

# 固定在已知发行版本
npm install -g @openai/codex@0.172.0
```

混用包管理器时，Shell 可能仍选中旧入口。安装后再次运行 `command -v codex` 和 `codex --version`，必要时在新终端核对 `type -a codex`。在 CI 还应将 Codex Action 自身的引用与其安装的 CLI 版本分别记入运行记录。 [CLI 更新命令](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-update) · [GitHub Action 版本输入](https://learn.chatgpt.com/docs/github-action#configure-codex-exec)

## 升级验证与回退

1. 记录当前可用版本、安装渠道、操作系统与架构、项目提交、认证类型与预期权限。保存经过筛选的配置记录，排除凭据和私有会话正文。
2. 查阅当前版本至目标版本之间的官方变更日志。核对用到的命令、配置键、MCP、认证方式和输出格式。涉及 App Server 或 JSONL 消费端时，在测试环境对比实际事件和字段。
3. 在可信测试仓库用只读任务验证项目可读、会话可运行、结果能被现有流程消费。逐项确认必需的工具、配置和权限仍生效，再推广到常用终端或 CI。
4. 遇到阻断问题时，用原渠道切回已确认可用的版本。将版本和相应配置一并核对，然后复跑相同的冒烟任务。若配置或会话数据已经迁移，先查该版本的发布说明和数据兼容性，再决定如何恢复。

例如，独立 `codex mcp-server` 入口已移除，依赖该入口的自定义客户端需要评估迁移到 `codex app-server`。作为 Codex 客户端管理外部 MCP 服务仍使用 `codex mcp`。 [MCP 服务器入口迁移](https://learn.chatgpt.com/docs/mcp-server) · [App Server](https://learn.chatgpt.com/docs/app-server)

[返回版本与升级](../README.md) · [本地与 CI 运行](../../部署与运行/本地与CI运行/README.md)
