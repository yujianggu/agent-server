# 配置层级与仓库指令

**主题 ID** `codex.cli.engineering.config-and-guidance` · **类型** 配置参考

**概述**　用 `config.toml` 设置运行默认值，用 `AGENTS.md` 交代仓库工作约定，用启动参数做单次覆盖。排查配置时先定位来源，再核对组织策略允许的取值。

**适用范围与核验状态**　适用于本地 Codex CLI。依据 2026-11-27 查阅的在线官方配置和指令文档。单次配置参数用桌面应用内置 `0.171.0-alpha.13.2` 的帮助核对。配置合并、项目可信状态和组织策略组合未做运行实测。 [配置基础](https://learn.chatgpt.com/docs/config-file/config-basic) · [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)

## 配置取值从哪里来

当前启动参数和 `-c` 优先级最高。其次是受信任项目的 `.codex/config.toml`，离工作目录最近的项目层优先，然后是显式选中的 Profile、个人 `~/.codex/config.toml`、云端下发的工作区默认值、系统配置和内置默认值。项目未受信任时跳过项目 `.codex/` 层。部分字段只能放在个人配置中。组织的 `requirements.toml` 约束允许的取值，单次覆盖同样受约束。 [配置优先级](https://learn.chatgpt.com/docs/config-file/config-basic#configuration-precedence) · [高级配置](https://learn.chatgpt.com/docs/config-file/config-advanced)

下面的个人配置以只读沙箱和中等推理强度作为默认值。

```toml
model_reasoning_effort = "medium"
sandbox_mode = "read-only"
approval_policy = "on-request"
```

单次探索时可用启动参数临时调整推理强度和沙箱。个人配置中的默认值继续用于后续会话。

```sh
codex -s read-only -c 'model_reasoning_effort="low"' "梳理这个仓库的目录和启动入口。"
```

推理强度是否可用取决于当前模型。从 CLI `0.134.0` 起，个人 Profile 使用独立的 `~/.codex/<名称>.config.toml`，用 `--profile <名称>` 选中。升级前若在主配置里用过 `[profiles.<名称>]` 或顶层 `profile`，按版本文档迁移。 [配置字段参考](https://learn.chatgpt.com/docs/config-file/config-reference) · [Profiles](https://learn.chatgpt.com/docs/config-file/config-advanced#profiles)

## 仓库指令怎么生效

`AGENTS.md` 记录测试命令、目录范围、编码约定、完成时要提供的证据。CLI 启动时读取用户级说明，并从项目根到工作目录依次查找各层说明。每层优先采用 `AGENTS.override.md`，其次采用 `AGENTS.md`，再查配置的备选文件名。更靠近工作目录的说明排在后面。若诊断子目录说明的加载，从该子目录启动新会话，例如 `codex -C services/api`。 [指令发现与合并](https://learn.chatgpt.com/docs/agent-configuration/agents-md#how-codex-discovers-guidance)

把项目支持的命令和结果要求写进仓库级说明。下面以使用 npm 脚本的 API 服务为例。

```markdown
# API 服务开发约定

- 修改接口后运行 npm run lint 和 npm test。
- 新增字段时更新接口定义和对应测试。
- 交付时列出改动文件、已执行的检查和剩余问题。
```

## 配置排查顺序

1. 在 Shell 看实际启动参数和 `codex --version`，确认是否选了 Profile。
2. 在会话中用 `/status` 看运行状态，支持时用 `/debug-config` 检查配置层和组织约束。
3. 核对工作目录、项目受信任状态以及最近的配置文件。某个参数只有在新版本出现时，用 `--strict-config` 检查当前版本是否识别。 [CLI 诊断指令](https://learn.chatgpt.com/docs/developer-commands?surface=cli#built-in-slash-commands)

**延伸阅读**　[CLI 入门与常用指令](../../CLI命令/CLI入门与常用指令/README.md) · [返回配置与指令](../README.md)
