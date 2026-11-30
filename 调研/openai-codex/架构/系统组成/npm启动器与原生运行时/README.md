# npm 启动器与原生运行时

**主题 ID** `codex.cli.architecture.components` · **类型** 实现参考

**概述**　通过 npm 安装时，Shell 中的 `codex` 入口先进入 Node.js 启动器。启动器定位适合当前系统与 CPU 架构的原生程序，由 Rust CLI 处理参数并进入相应运行路径。

**适用范围与核验状态**　2026-11-27 静态核对 `openai/codex` 的 `rust-v0.171.0` 固定提交 `ccf9be8cc458bd6b8336fe84d68d8893f2691a5e`，产品入口另外对照当日官方文档。示例用于阅读源码和定位故障，未编译该提交。 [固定版本 npm 清单](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-cli/package.json) · [官方 CLI 参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli)

## 从命令到执行入口

1. **npm 暴露命令**。包清单的 `bin` 字段把 `codex` 指向 `bin/codex.js`。这个文件以 Node.js 启动，识别操作系统和 CPU 架构，例如 Apple Silicon 对应 `aarch64-apple-darwin`。 [包清单](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-cli/package.json#L1-L14) · [目标平台映射](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-cli/bin/codex.js#L15-L75)
2. **启动器定位原生文件**。启动器在平台包及其支持的备用布局里解析原生程序路径，原样转交命令行参数。在该版本支持 `process.execve` 的非 Windows Node 环境中，原生程序替换 Node 进程，其他环境由启动器异步派生进程。 [原生文件定位逻辑](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-cli/bin/codex.js#L76-L105) · [进程启动逻辑](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-cli/bin/codex.js#L222-L235)
3. **原生 CLI 决定运行入口**。直接运行 `codex` 进入交互式终端界面（TUI），`codex exec` 进入非交互执行，`codex app-server` 启动面向富客户端的协议服务。发布包版本以实际安装件和 `codex --version` 为准，源码清单里的 `0.0.0-dev` 是开发占位版本。 [固定版本命令分发](https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-rs/cli/src/main.rs#L1110) · [官方 CLI 参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli)

## 运行时边界

| 入口或组件 | 主要责任 |
| --- | --- |
| `codex` / TUI | 与人在终端交互，显示工作过程，接收追问和审批操作。文档也支持连接显式启动的远端 App Server。 |
| `codex exec` | 支持脚本和 CI 执行单次任务，输出最终结果或 JSONL 事件。 |
| `codex app-server` | 面向 IDE 和自定义客户端，提供认证、历史、审批、回合与流式事件接口。 |
| Codex Core 与模型服务 | Core 是开源仓库中的代理运行逻辑。模型请求由所选 provider 处理，工作区中的命令与文件操作由执行环境处理。 |

入口说明来自官方参考，Core 的边界为源码阅读视角。 [CLI 参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli) · [非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode) · [App Server](https://learn.chatgpt.com/docs/app-server) · [固定版本 Core](https://github.com/openai/codex/tree/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-rs/core)

## 判断故障发生在哪一层

| 观察到的现象 | 从哪里查起 |
| --- | --- |
| Shell 提示找不到 `codex` | 用 `command -v codex` 确认 PATH 是否有入口。Windows PowerShell 可用 `Get-Command codex`。 |
| Node 启动器报缺少平台包，或尝试执行原生路径时出现 `ENOENT` | 核对包管理器的安装结果、对应平台依赖和错误中显示的原生文件路径。 |
| `codex --version` 能运行，任务启动后出现认证、模型或连接错误 | 继续核对登录、provider、网络和有效配置。 |

这些是按故障出现阶段给出的排查顺序。原生 CLI 能报告版本只验证了启动链路，登录和任务执行还需要分别确认。

[返回系统组成](../README.md) · [App Server 事件与协议](../../接口与协议/AppServer事件与协议/README.md)
