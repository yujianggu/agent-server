# Agent Server

Web 工作区通过 Agent Server 创建会话、执行任务和恢复历史。首个执行适配器接入 Codex App Server。

```sh
npm ci
npm run build
npm run config:project-root -- "$PWD/.agent-server/workspace"
npm start
```

打开 `http://127.0.0.1:8787`。本机个人模式需要安装并登录 Codex CLI。多人托管部署通过 Docker 和团队模型网关执行聊天，按用户和项目选择工作目录。使用模拟模式时，在配置目录和启动服务的命令前均设置 `AGENT_PROVIDER=mock`。

[本地开发与验收](docs/development/本地开发.md) · [聊天前后端设计](docs/design/web/首页前后端设计.md) · [数据模型](docs/design/data/数据模型与归属.md) · [Codex App Server 接入](docs/design/integrations/codex-app-server.md) · [Codex 技能发现与加载指南](docs/development/codex-skills-guide/Codex-Skills.md)
