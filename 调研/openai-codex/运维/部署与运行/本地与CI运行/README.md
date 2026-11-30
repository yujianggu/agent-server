# 本地与 CI 运行

**主题 ID** `codex.cli.operations.runtime` · **类型** 运行手册

**概述**　终端中有人值守时用交互式 `codex`。脚本、调度器和 CI 用 `codex exec`。使用 GitHub Actions 时，可由官方 Action 安装 CLI、运行任务并交付输出。

**适用范围与核验状态**　适用于本地 Codex CLI 和 GitHub 托管的 Linux runner。2026-11-27 核对 OpenAI 在线文档。版本固定示例使用已发布的 CLI `0.172.0` 与 `openai/codex-action@v1`。示例未在已授权的 CI 环境执行。 [命令参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-exec) · [版本记录](https://learn.chatgpt.com/docs/changelog?date=2026-11-24) · [GitHub Action](https://learn.chatgpt.com/docs/github-action)

## 本地冒烟检查

在目标 Git 仓库中用当前终端确认执行路径、安装版本和登录状态。已有身份后，从只读任务检验当前项目是否可读。

```sh
command -v codex
codex --version
codex login status
git rev-parse --show-toplevel
codex exec --sandbox read-only '读取根目录 README，概述项目用途，附上引用的文件路径。'
```

`codex exec` 通常要求从 Git 仓库运行。只读任务成功的判断依据是退出码为 0，回答引用的文件确实存在，且内容与当前检出版本一致。脚本输入的项目配置与 MCP 是否生效取决于项目是否受信任。审阅 `.codex` 配置及其可能启动的工具后，再决定是否使用会持久保存信任的 `--trust`。 [非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode)

## 无人值守任务的输出

非交互模式默认的最终消息写入 `stdout`，运行进度走 `stderr`。`--json` 将 `stdout` 改为 JSONL 事件流，`--output-last-message` 可另存最终消息。脚本应检查进程退出码，再检查是否有可用结果。JSONL 采集时，保留 `turn.failed` 与 `error` 等事件供排障。 [输出与事件](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable)

```sh
codex exec --sandbox read-only --json --output-last-message codex-summary.md \
  '总结 HEAD 提交影响的模块，并列出需要人工验证的行为。' > codex-events.jsonl
```

示例中的两个输出文件由 CLI 和外层 Shell 写入当前目录。CI 可将它们保存在受控的产物路径，设置有限的保留时间。需要改文件的任务在专用 checkout 中选择 `--sandbox workspace-write`，将补丁或测试结果作为阶段输出，再核验是否允许提交、推送或发布。 [非交互权限](https://learn.chatgpt.com/docs/non-interactive-mode#permissions-and-safety)

## 受信任的 GitHub Actions 工作流

这里的 CI 指代码仓库的持续集成流水线。把下面的工作流保存到仓库的 `.github/workflows/codex-summary.yml`。手动触发后，GitHub Actions 分配一台执行作业的机器（runner），先检出仓库，再由 Codex Action 调用 `codex exec`。Codex 读取的是 runner 上检出的那份代码。

这个示例使用只读仓库权限。先在仓库配置 `OPENAI_API_KEY` secret。仅针对可信分支运行，并在需要时将 `codex-output.md` 交给后续内部检查步骤。

```yaml
name: Codex repository summary
on: workflow_dispatch

jobs:
  summarize:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - uses: openai/codex-action@v1
        with:
          openai-api-key: ${{ secrets.OPENAI_API_KEY }}
          codex-version: '0.172.0'
          sandbox: read-only
          safety-strategy: drop-sudo
          prompt: 总结仓库根目录 README，并给出关键目录的路径。
          output-file: codex-output.md
```

执行时记录检出提交、Codex CLI 版本、身份类型和沙箱模式。读取私有仓库的工作流要考虑输出受众和保留策略。采用其他 CI 时，将 `CODEX_API_KEY` 仅注入被授权的 Codex 调用所在进程，避免同一凭据环境运行不可信代码。 [GitHub Action 输入与权限](https://learn.chatgpt.com/docs/github-action#manage-privileges) · [自动化认证](https://learn.chatgpt.com/docs/non-interactive-mode#authenticate-in-automation)

[返回部署与运行](../README.md) · [登录、沙箱与审批](../../认证与权限/登录沙箱与审批/README.md)
