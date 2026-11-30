# 故障分层排查

**主题 ID** `codex.cli.operations.troubleshooting` · **类型** 运行手册

**概述**　从第一个失败的操作定位层级，依次核对命令入口、运行目录、认证、配置、网络与工具调用。记录实际版本和最小复现，再验证修复是否让该操作正常完成。

**适用范围与核验状态**　适用于 Codex CLI。本页命令和诊断能力于 2026-11-27 对照 OpenAI 在线指令文档核对。仅「启动失败实例」记录当日的本地实测。 [CLI 诊断](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-doctor)

## 先做最小检查

```sh
command -v codex
codex --version
git rev-parse --show-toplevel
codex login status
```

逐条运行并记录首个失败点。对于 macOS 或 Linux 的常见 Shell，`type -a codex` 可列出别名和多个同名入口，`uname -m` 可查看主机架构。若使用 npm 或 pnpm 安装，也可用 `node -p 'process.arch'` 对比该 Node 进程的架构。若 `--version` 失败，先检查入口指向的安装目录及平台包。

| 首个失败现象 | 优先核对 | 恢复验证 |
| --- | --- | --- |
| 找不到命令，或 `spawn ... ENOENT` | Shell 解析到的路径、发行渠道、平台架构及目标二进制是否存在。 | `codex --version` 返回预期的版本，`codex --help` 能读到命令列表。 |
| 登录失败、请求被认证端拒绝 | 当前身份、工作区、设备授权条件或 API 项目权限。 | `codex login status` 可识别身份类型，低权限请求能跑通。 |
| 解析配置报错或能力未显示 | 运行目录、当前版本的配置键、项目的信任状态与管理规则。 | 运行目标命令时配置正常加载，`/status` 中显示预期的会话状态。 |
| CLI 能启动，连接模型超时 | 网络代理、实际 provider 和连接模式。 | 同一环境下诊断可连接，最小任务可返回结果。 |
| 任务启动后 MCP 或本地命令失败 | `codex mcp list`、交互界面的 `/mcp` 或 `/permissions`、首次失败的工具事件。 | 用同一工作目录、权限配置与任务输入复测。 |

配置检查可在当前 CLI 支持时为运行命令加 `--strict-config`，使它报告版本无法识别的配置字段。`/status` 在交互式会话中使用。非交互任务用 `codex exec --json` 收集事件，分别观察会话启动、任务回合和工具结果。 [配置与状态命令](https://learn.chatgpt.com/docs/developer-commands?surface=cli) · [非交互事件](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable)

## 使用 Doctor

终端能启动 `codex` 时，先通过 `codex doctor --help` 了解所装版本的参数。对于支持下列选项的版本，可按故障类型选用：

```sh
codex doctor --summary
codex doctor --network-only
codex doctor --json
```

`--summary` 产出精简检查结果。`--network-only` 关注配置、网络环境及 provider 的连接。`--json` 输出脱敏的机器可读报告。提供给他人前，仍应检查其中的路径、项目标识、内部 URL 与其他工作区信息。涉及用量、缓存或 WebSocket 增量问题时，按缓存专题的指标和适用版本排查。 [Doctor 指令](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-doctor) · [缓存诊断](../../../../codex/运维/监控与诊断/缓存诊断/README.md)

## 启动失败实例（本地实测）

2026-11-27 在 macOS arm64 终端，Shell 解析到 pnpm 的全局 `codex` 启动器。`codex --version` 在尝试执行 `0.125.0-darwin-arm64` 安装目录下缺失的原生文件时返回 `ENOENT`。同机应用内附带的独立 CLI 能运行 `--version` 和 `--help`，报告 `0.171.0-alpha.13.2`。

这组观察将终端失败定位到 pnpm 入口所依赖的原生文件路径。对于相同现象，可先确认计划使用的发行渠道，再用该渠道恢复安装并重新执行 `command -v codex` 和 `codex --version`。此例仅进行了诊断，未改动安装。

[返回监控与诊断](../README.md) · [版本固定、升级与回退](../../版本与升级/版本固定与升级/README.md)
