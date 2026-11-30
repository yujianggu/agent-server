# 调研

本目录保存正式设计与开发前的全部项目材料。

## 项目原型与说明

- [项目原说明](项目原说明.md)记录现有原型的运行方式和接口。
- [Web 原型](web/)和 [Agent Server 原型](server/)保留源代码与测试。
- [专家与插件设计](docs/design/专家与插件.md)保留归档前的设计文档。

## 知识库

- [@openai/codex 学习知识库](openai-codex/README.md)涵盖安装、CLI、App Server 集成与故障排查。
- [Codex 其他专题](codex/README.md)涵盖资料空间、缓存机制与缓存诊断。

## 旧方案与决策

- [旧实施方案](codex-server-complete-plan.md#方案总览)记录原服务链路、职责边界与验收条件。
- [架构决策记录](docs/decisions/0001-codex-app-server.md)记录旧版的执行引擎选型。
- [缓存概念笔记](cache-and-cache-hit.md)汇总早期缓存讨论。

## 原型与验证

- [工作区交互原型](workspace-prototype/README.md)提供本地预览和测试命令。
- [Codex 界面原型及分析记录](codex-ui-replica/README.md)包含交互演示和原始证据。
- [早期 Web 原型验证记录](docs/web-prototype-validation.md)包含截图及独立源码提交信息。[私有预览](https://agent-workspace-prototype-1123.gratefulcouch5.chatgpt.site)需登录 ChatGPT。仓库中的 `web-prototype` 保留原有的 Git 提交引用。
