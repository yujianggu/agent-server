# 产品入口与运行位置

要让 Codex 读取你刚改过、还没提交的文件，可以在这个仓库的终端运行 `codex`。如果你在桌面端使用 Codex，就选择 **Local** 并打开同一个目录。两种入口都能读到这份文件，因为它们使用同一个工作目录。

| 从哪里使用 Codex | 读取哪份代码、在哪里运行命令 |
| --- | --- |
| 终端中的 Codex CLI | 在开发机的仓库目录启动 `codex`，它就在这台机器上使用该目录。 [CLI](https://learn.chatgpt.com/docs/codex/cli) |
| IDE 扩展 | 在本地模式下使用编辑器打开的项目。把任务交给 Cloud 后，它使用云环境中的仓库副本。 [IDE 扩展](https://learn.chatgpt.com/docs/codex/ide) |
| 桌面端 | **Local** 使用选中的项目目录。**Worktree** 在同一台机器上使用单独的 Git 工作目录。 [Git worktree](https://learn.chatgpt.com/docs/environments/git-worktrees) |
| 支持 **Cloud** 的客户端 | 选择 **Cloud** 后，Codex 在托管环境中检出仓库、读取文件并运行命令。 [云环境](https://learn.chatgpt.com/docs/environments/cloud-environments) |

如果想在脚本里调用 CLI，见[非交互执行示例](../../../工程/CLI命令/CLI入门与常用指令/README.md#非交互执行并保留结果)。如果想在代码仓库的 CI 流水线中运行 Codex，见[GitHub Actions 工作流示例](../../../运维/部署与运行/本地与CI运行/README.md#受信任的-github-actions-工作流)。

**主题 ID** `codex.cli.business.product-surfaces` · 概念 · 2026-11-27 依据上述官方在线文档核对。

[返回产品与概念](../README.md)
