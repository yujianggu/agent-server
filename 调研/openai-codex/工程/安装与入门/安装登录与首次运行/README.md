# 安装、登录与首次运行

**主题 ID** `codex.cli.engineering.install-first-run` · **类型** 操作指南

**概述**　从 npm 安装 `@openai/codex`，在已有 Git 仓库中启动 CLI，并用一个范围明确的只读任务验证连接。

**适用范围与核验状态**　适用于在终端运行的 Codex CLI。安装与登录按 2026-11-27 查阅的在线官方文档核对。只在本机桌面应用内置的 `0.171.0-alpha.13.2` 二进制上查看了版本和帮助，安装、认证和模型请求步骤未在本次执行。 [CLI 安装](https://learn.chatgpt.com/docs/codex/cli#getting-started) · [认证方式](https://learn.chatgpt.com/docs/auth)

## 安装并确认终端找到的版本

在有 npm 的终端全局安装，再核对 Shell 找到的路径和版本。

```sh
npm install -g @openai/codex
command -v codex
codex --version
```

`command -v codex` 显示 Shell 当前解析的入口。若电脑同时有 npm、独立安装或 Homebrew 版本，先确认该入口属于希望使用的安装方式。macOS、Linux 及 Windows 的独立安装方式见官方安装页。 [CLI 安装](https://learn.chatgpt.com/docs/codex/cli#getting-started)

## 登录与验证

```sh
codex login
codex login status
```

`codex login` 默认走 ChatGPT 浏览器登录流程。API key 是另一个登录入口，使用 API 组织的计费和数据设置。使用 CI 或无浏览器环境时按项目的认证方式选择相应命令。 [CLI 登录与认证](https://learn.chatgpt.com/docs/auth#sign-in-with-chatgpt)

在目标仓库内先查看工作区状态，再用只读模式启动。

```sh
git status --short
codex --sandbox read-only "阅读此仓库的 README，说明项目用途和启动方式。请列出引用的文件。"
```

在会话中输入 `/status` 检查工作目录、当前模型和权限。首次验证时，检查回答引用的文件是否存在。退出后再运行 `git status --short`，确认工作区状态与启动前一致。 [CLI 命令参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli) · [沙箱与审批](https://learn.chatgpt.com/docs/agent-approvals-security#sandbox-and-approvals)

## 起不来时从入口排查

| 现象 | 先查什么 |
| --- | --- |
| Shell 找不到 `codex` | 确认安装成功，重新开启 Shell，并检查正确安装前缀是否在 PATH 中 |
| 入口存在，运行 `--version` 报找不到二进制 | 记录入口路径、安装来源和系统架构，核对该次安装是否包含相应平台的可执行文件 |
| 版本可读，任务报登录或权限错误 | 先跑 `codex login status`，再核对账号、工作区及本地审批设置 |

**延伸阅读**　[CLI 入门与常用指令](../../CLI命令/CLI入门与常用指令/README.md) · [返回安装与入门](../README.md)
