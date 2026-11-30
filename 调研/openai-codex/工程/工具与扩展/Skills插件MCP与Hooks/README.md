# Skills、插件、MCP 与 Hooks

**主题 ID** `codex.cli.engineering.skills-plugins-mcp-hooks` · **类型** 操作参考

**概述**　用 Skill 复用做事方法，用插件分发扩展，用 MCP 接入工具和数据，用 Hooks 在 Codex 生命周期事件上执行处理器。

**适用范围与核验状态**　聚焦本地 Codex CLI，依据 2026-11-27 查阅的在线官方文档。以桌面应用内置 `0.171.0-alpha.13.2` 的 `mcp --help`、`mcp add --help` 和 `plugin --help` 对应核对命令。连接示例、Skill 触发和 Hook 信任流程未实跑。 [Skills 与插件](https://learn.chatgpt.com/docs/skills-and-plugins) · [MCP](https://learn.chatgpt.com/docs/extend/mcp) · [Hooks](https://learn.chatgpt.com/docs/hooks)

| 需求 | 选用能力 | 确认入口 |
| --- | --- | --- |
| 反复执行一组审查、验证或产出步骤 | Skill，核心内容为一份 `SKILL.md` | `$技能名` 或 CLI 的 `/skills` |
| 将技能、外部连接和 Hooks 面向多项目安装 | 插件 | `/plugins`、`codex plugin list` |
| 查询文档、工单等外部系统 | MCP Server | `codex mcp list` 看已配置项，`/mcp` 看会话工具 |
| 在会话启动、工具调用等事件上运行既定检查 | Hook | `/hooks` 检查来源、信任和启用状态 |

[构建 Skills](https://learn.chatgpt.com/docs/build-skills) · [构建插件](https://learn.chatgpt.com/docs/build-plugins) · [MCP 配置](https://learn.chatgpt.com/docs/extend/mcp) · [Hooks 生命周期](https://learn.chatgpt.com/docs/hooks)

## 复用一套仓库内流程

在仓库的 `.agents/skills/review-api/SKILL.md` 保存下面的内容后，在 CLI 输入 `$review-api` 并提供检查范围。Skill 的 `description` 也用于隐式匹配，适合写清触发场景和产出。 [本地 Skill 发现位置](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

```markdown
---
name: review-api
description: 检查当前改动对 HTTP 接口契约的影响，适用于接口变更审查。
---

1. 对照当前 diff、接口定义和调用方。
2. 核对字段、状态码及兼容性变化。
3. 按文件位置报告发现，并列出可运行的验证命令。
```

## 接入远程 MCP 文档工具

示例使用 OpenAI 文档的 Streamable HTTP 入口。添加会写入本机 MCP 配置。完成后，在新会话输入 `/mcp` 确认工具是否可用，并发起一次明确的文档查询。对支持 OAuth 的其他服务，使用 `codex mcp login <名称>`。 [OpenAI 文档 MCP](https://developers.openai.com/learn/docs-mcp) · [配置外部 MCP 服务](https://learn.chatgpt.com/docs/extend/mcp#configure-with-the-cli)

```sh
codex mcp add openaiDeveloperDocs --url https://developers.openai.com/mcp
codex mcp list
codex mcp get openaiDeveloperDocs
```

对于 STDIO 服务，`codex mcp add <名称> -- <启动命令及参数>` 使用本地命令启动进程。审阅实际启动命令和可访问的数据范围后再连接，令牌从环境变量或受管凭证传递。 [STDIO 与 Streamable HTTP 配置](https://learn.chatgpt.com/docs/extend/mcp#stdio-servers)

## 查 Hook 从哪里执行

本地 Hook 可配置在 `~/.codex/hooks.json`、受信任项目的 `.codex/hooks.json` 或等效 TOML 配置中。启用的插件也可提供 Hook。不同来源的匹配 Hook 可以同时生效。新增或变化的非受管定义需要审阅并信任，工作区受管定义由政策决定。团队试运行时，可先用 `Stop` 事件打印一条无敏感信息的诊断，再用 `/hooks` 核对实际来源。 [Hook 加载与信任](https://learn.chatgpt.com/docs/hooks)

**延伸阅读**　[配置层级与仓库指令](../../配置与指令/配置层级与仓库指令/README.md) · [返回工具与扩展](../README.md)
