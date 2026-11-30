# @openai/codex 学习知识库

`@openai/codex` 是 OpenAI 发布的 Codex CLI npm 包。这里集中收录它的安装、终端命令、App Server 接入和运行排查文档。

## 直接查阅

| 想做什么 | 打开文档 |
| --- | --- |
| 安装并启动 CLI | [安装、登录与首次运行](工程/安装与入门/安装登录与首次运行/README.md) |
| 查 `codex …` 和 `/…` 指令 | [CLI 命令速查](工程/CLI命令/CLI入门与常用指令/README.md) |
| 启动 `codex app-server` 或写协议客户端 | [App Server 命令、握手和事件](架构/接口与协议/AppServer事件与协议/README.md) |
| 接入脚本、SDK 或 CI | [SDK、App Server 与 CI](工程/SDK与服务集成/SDKAppServer与CI/README.md) |
| 排查启动、登录或权限问题 | [故障分层排查](运维/监控与诊断/故障分层排查/README.md) |

## 完整目录

### [业务](业务/README.md)

- [产品入口与运行位置](业务/产品与概念/产品入口与运行位置/README.md) · 从终端、IDE 或桌面端使用 Codex 时，它读取哪份代码？
- [开发与审查工作流](业务/使用场景/开发与审查工作流/README.md) · 从阅读代码、规划、实现到审查和并行开发。
- [任务说明与交付验收](业务/需求与验收/任务说明与交付验收/README.md) · 定义目标、操作边界与可核对的完成证据。

### [架构](架构/README.md)

- [npm 启动器与原生运行时](架构/系统组成/npm启动器与原生运行时/README.md) · 从包管理器入口到原生可执行文件和长生命周期服务。
- [线程、回合与工具执行](架构/运行机制/线程回合与工具执行/README.md) · 会话、回合和工具交互的生命周期。
- [App Server 事件与协议](架构/接口与协议/AppServer事件与协议/README.md) · 传输、消息类型、审批和协议类型生成。
- [接入方式与状态隔离](架构/架构决策/接入方式与状态隔离/README.md) · 比较 CLI、SDK 和 App Server 的适用场景。

### [工程](工程/README.md)

- [安装、登录与首次运行](工程/安装与入门/安装登录与首次运行/README.md) · 安装渠道、版本确认和第一次仓库任务。
- [CLI 入门与常用指令](工程/CLI命令/CLI入门与常用指令/README.md) · npm 包、安装、常用命令和斜杠指令。
- [配置层级与仓库指令](工程/配置与指令/配置层级与仓库指令/README.md) · 生效顺序、仓库约定与配置排查。
- [Skills、插件、MCP 与 Hooks](工程/工具与扩展/Skills插件MCP与Hooks/README.md) · 扩展方式及其配置与核验入口。
- [SDK、App Server 与 CI](工程/SDK与服务集成/SDKAppServer与CI/README.md) · 程序化集成与非交互执行。
- [源码构建与行为验证](工程/开发与测试/源码构建与行为验证/README.md) · 固定源码版本，构建并检查命令行为。

### [运维](运维/README.md)

- [本地与 CI 运行](运维/部署与运行/本地与CI运行/README.md) · 运行环境、批处理和流水线产物。
- [登录、沙箱与审批](运维/认证与权限/登录沙箱与审批/README.md) · 认证方式、权限层次与故障区分。
- [故障分层排查](运维/监控与诊断/故障分层排查/README.md) · 从启动器、配置和认证查到网络与运行结果。
- [版本固定、升级与回退](运维/版本与升级/版本固定与升级/README.md) · 固定版本、检查变更、升级验证和回退。

## 核验范围

首版覆盖上述 17 个子类。官方在线文档查阅于 2026-11-27，涉及源码实现的主题注明固定版本或提交。部分参数用 macOS 桌面应用内附的 CLI `0.171.0-alpha.13.2` 核对了帮助输出，App Server 协议另做了 schema 生成与解析检查。各主题注明具体实测范围。 [官方 CLI 指令参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli)

[按需阅读](LOADING.md) · [贡献约定](CONTRIBUTING.md) · [Codex 其他专题](../codex/README.md) · [项目首页](../README.md)
