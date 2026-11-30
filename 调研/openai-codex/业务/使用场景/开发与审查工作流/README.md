# 开发与审查工作流

**主题 ID** `codex.cli.business.workflows` · **类型** 方法

**概述**　用 Codex CLI 从代码阅读、复现问题、实施改动推进到测试和审查。开始前明确工作目录、改动范围和交付证据。 [Codex 提示指南](https://learn.chatgpt.com/docs/prompting)

**适用范围与核验状态**　以本地 Git 仓库中的 Codex CLI 为主，参照 2026-11-27 查阅的 CLI、代码审查和非交互模式在线官方文档。示例用于演练，未在真实业务仓库执行。特定选项以本机版本的帮助为准。

## 从任务选择入口

| 任务 | 建议流程 | 交付证据 |
| --- | --- | --- |
| 理解代码 | 在仓库运行 `codex`，用 `@` 引用入口、调用方和测试。需要保留只读操作时，可从 `codex --sandbox read-only` 启动。 [提示指南](https://learn.chatgpt.com/docs/prompting) · [全局参数](https://learn.chatgpt.com/docs/developer-commands?surface=cli#global-flags) | 请求路径、关键文件和对应测试。 |
| 修复可复现问题 | 给出输入、操作步骤和预期结果。先复现，再修改并重新运行相关用例。 [提示指南](https://learn.chatgpt.com/docs/prompting) | 修改前后的行为差异、回归测试命令和结果。 |
| 复杂重构 | 先用 `/plan` 明确范围、迁移顺序和检查方式。完成条件明确后，可用 `/goal` 持续跟踪较长的任务。 [长任务](https://learn.chatgpt.com/docs/long-running-work) | 计划、改动摘要和各项验收结果。 |
| 本地审查 | 用 `/review` 选择未提交改动或基准分支，也可在 Shell 中运行 `codex review --uncommitted`。审查模式报告发现，保持工作树内容。 [本地代码审查](https://learn.chatgpt.com/docs/code-review#review-local-changes) · [CLI 审查参数](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-review) | 文件和行号、触发条件、影响、严重度及复查结果。 |
| 并行开发 | 对互相独立的任务分别开 Git Worktree，再比较各自的改动。 [Worktree](https://learn.chatgpt.com/docs/environments/git-worktrees) | 各任务的工作树、基线提交和可独立验证的改动。 |
| 脚本生成交付摘要 | 用 `codex exec` 接受固定提示，再检查退出状态和产出。需要逐条消费事件时加 `--json`。 [非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode) | 退出状态、最终摘要或结构化事件，以及单独运行的确定性检查。 |

## 示例任务

假设项目的 CSV 导出在结果为空时丢失表头，可以从这样的说明开始。

```text
目标：空结果时仍输出一行 CSV 表头。
入口：查看导出函数、调用它的接口和现有导出测试。
约束：保持现有列名、顺序、编码和非空结果行为。
验收：先复现空结果错误，再覆盖空结果和非空结果两种情况。
交付：列出修改文件、执行的测试命令和结果。证据缺失时明确标记。
```

拿到实现后，用 `/diff` 检查改动范围。再用 `/review` 审查兼容性和遗漏的边界条件。若审查指出缺陷，先复现或定位对应分支，再修复并重跑相关测试。

任务写法和结果判定见 [任务说明与交付验收](../../需求与验收/任务说明与交付验收/README.md)。

[返回使用场景](../README.md)
