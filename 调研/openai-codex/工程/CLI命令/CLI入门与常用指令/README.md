# CLI 入门与常用指令

**主题 ID** `codex.engineering.cli-learning-notes` · **类型** 学习总结

**概述**　OpenAI 通过 npm 包 `@openai/codex` 分发 Codex CLI。安装后在 Shell 运行 `codex`。进入交互界面后，在 Codex 输入框发送自然语言任务，或输入斜杠指令管理会话。 [CLI 概览](https://learn.chatgpt.com/docs/codex/cli)

**适用范围与核验状态**　2026-11-27 按在线官方文档核对。在 macOS 上分别读取桌面应用内置 `0.171.0-alpha.13.2` 的顶层、`exec`、`review` 和 `fork` 帮助，用于核对 Shell 参数。未发起模型任务，也未逐项执行交互指令。npm 发布版、IDE 与桌面端的入口随版本和账号变化。 [开发者命令参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli) · [桌面端斜杠指令](https://learn.chatgpt.com/docs/reference/slash-commands)

**必读前置**　首次使用时先阅读[安装、登录与首次运行](../../安装与入门/安装登录与首次运行/README.md)。

## 在 Shell 启动或管理任务

| 用途 | 命令 |
| --- | --- |
| 打开交互界面 | `codex` 或 `codex "描述任务"` |
| 明确工作目录 | `codex -C ./services/api` |
| 只读探索 | `codex --sandbox read-only "解释项目入口"` |
| 继续当前目录最近的交互会话 | `codex resume --last` |
| 从最近的会话派生新会话 | `codex fork --last` |
| 在单独的 Git 工作树中开始本地任务 | `codex --worktree "补全相关单元测试"` |
| 审查未提交改动、基准分支差异或单个提交 | `codex review --uncommitted`、`codex review --base main`、`codex review --commit <SHA>` |
| 启动供自建客户端连接的协议服务 | `codex app-server`，默认通过标准输入输出交换 JSONL |
| 查询已安装版本支持的选项 | `codex --version`、`codex --help`、`codex exec --help` |

常用启动参数有 `-m <模型>`、`-i <图片路径>`、`--search` 和 `-c <键=值>`。`--worktree` 用于本地 Git 仓库，按命令帮助确认它可与哪些子命令同时使用。审查支持的三种目标分别运行。 [命令与参数](https://learn.chatgpt.com/docs/developer-commands?surface=cli)

## 在 CLI 输入框管理会话

| 用途 | 指令 |
| --- | --- |
| 让 Codex 提实施计划 | `/plan` |
| 在多轮会话中推进到可验证的结果 | `/goal <目标>`，用 `/goal` 查状态或用 `/goal pause`、`/goal resume` 管理 |
| 看本地改动或发起代码审查 | `/diff`、`/review` |
| 新开、恢复、派生会话 | `/new`、`/resume`、`/fork` |
| 开临时旁路对话或查看已启动的子代理 | `/side`、`/subagents` |
| 查看会话状态、整理上下文 | `/status`、`/compact` |
| 选择模型和推理强度 | `/model`，在支持的 CLI 版本也可用 `/model --reasoning=high` |
| 调整会话的权限 | `/permissions` |
| 引用文件或显式调用技能 | `@文件名`、`$技能名` |
| 生成项目说明草稿 | `/init`，在当前目录生成 `AGENTS.md` 草稿 |
| 查看当前可用指令 | 在输入框键入 `/` |

IDE 扩展和桌面端都有各自的指令菜单。例如 IDE 和桌面端提供 `/reasoning` 作为独立入口，桌面端用改动面板查看差异。查找这些入口时从当前客户端输入框的 `/` 菜单确认。 [CLI 内置斜杠指令](https://learn.chatgpt.com/docs/developer-commands?surface=cli#built-in-slash-commands) · [桌面端指令](https://learn.chatgpt.com/docs/reference/slash-commands) · [IDE 扩展指令](https://learn.chatgpt.com/docs/developer-commands?surface=ide)

## 非交互执行并保留结果

从目标 Git 仓库启动。以下例子显式使用只读沙箱，将最终消息与事件流分别写入文件。重定向与输出文件都是调用方保存的运行产物。

```sh
codex exec --sandbox read-only --json -o codex-summary.md \
  "总结当前分支的改动和测试覆盖情况，标记未验证的项目。" > codex-events.jsonl
```

默认输出模式下，stdout 适合接收最终消息，进度走 stderr。加 `--json` 后 stdout 输出逐行 JSON 事件。下游需要固定 JSON 字段时，用 `--output-schema <文件>` 描述最终响应形状，并结合进程退出码和失败事件判断任务结果。 [非交互模式与结构化输出](https://learn.chatgpt.com/docs/non-interactive-mode)

**延伸阅读**　[配置层级与仓库指令](../../配置与指令/配置层级与仓库指令/README.md) · [App Server 命令与协议](../../../架构/接口与协议/AppServer事件与协议/README.md) · [返回 CLI 命令](../README.md)
