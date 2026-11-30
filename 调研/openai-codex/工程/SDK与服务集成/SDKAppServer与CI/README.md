# SDK、App Server 与 CI

**主题 ID** `codex.cli.engineering.sdk-app-server-ci` · **类型** 集成指南

**概述**　按调用方需要的控制粒度选入口。Shell 或 CI 优先使用 `codex exec`，应用代码可以通过 SDK 管理线程，定制客户端可用 App Server 处理会话、流式事件和审批交互。

**适用范围与核验状态**　依据 2026-11-27 查阅的在线官方 Codex SDK、App Server 和 GitHub Action 文档。Action 入口以 `openai/codex-action@v1` 为例，TypeScript 使用服务器端 `@openai/codex-sdk` 的文档 API，流式方法对照 `rust-v0.125.0` 源码核对。未安装 SDK、发起模型请求或部署 CI。 [SDK](https://learn.chatgpt.com/docs/codex-sdk) · [App Server](https://learn.chatgpt.com/docs/app-server) · [GitHub Action](https://learn.chatgpt.com/docs/github-action)

| 接入场景 | 入口 | 读取结果 |
| --- | --- | --- |
| Shell 单次任务 | `codex exec` | 默认 stdout 读取最终消息，`--json` 读取 JSONL 事件 |
| Node.js 服务内发起和延续任务 | `@openai/codex-sdk` | `thread.run()` 返回结果，`thread.runStreamed()` 提供事件流 |
| 自建能处理审批和运行状态的交互客户端 | `codex app-server` | 按协议处理请求响应、服务端请求和流式通知 |
| GitHub Actions 中执行 Codex | `openai/codex-action@v1` | Step 输出 `final-message`，可用 `output-file` 写入工作目录 |

[非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode) · [SDK 流式方法定义](https://github.com/openai/codex/blob/rust-v0.125.0/sdk/typescript/src/thread.ts#L60-L63) · [Action 输出](https://learn.chatgpt.com/docs/github-action#capture-outputs)

## TypeScript 读取当前仓库概览

在已配置好认证、且进程会从目标 Git 仓库启动的 Node.js 18+ 环境中安装 `npm install @openai/codex-sdk`。以下服务器端 TypeScript 程序用只读线程发起一轮任务。

```typescript
import { Codex } from "@openai/codex-sdk";

async function summarizeRepository(): Promise<void> {
  const codex = new Codex();
  const thread = codex.startThread({ sandboxMode: "read-only" });
  const result = await thread.run("概括当前仓库的用途和主要测试入口，注明依据文件。");
  console.log(result.finalResponse);
}

summarizeRepository().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Codex task failed");
  process.exitCode = 1;
});
```

需要续接时保存 SDK 返回的 `thread.id`，再用 `resumeThread(id)`。流式场景应消费完成、失败和错误事件，按实际运行结果驱动后续动作。 [TypeScript SDK 用法](https://learn.chatgpt.com/docs/codex-sdk#typescript-library)

## App Server 客户端建立一轮对话

使用 `codex app-server` 时，先按所用版本的协议完成 `initialize` / `initialized` 握手，再发出 `thread/start` 和 `turn/start`，按 `threadId`、`turnId` 聚合事件，最后读取 `turn/completed` 携带的状态。审批请求是独立的服务端消息，客户端需按文档提供明确响应。版本升级时对照双方的 schema 和能力声明。 [App Server 连接与初始化](https://learn.chatgpt.com/docs/app-server#initialization)

## CI 中消费结果

`openai/codex-action@v1` 的 `final-message` 是供后续步骤读取的最终消息。需要机器处理时，可将 `--output-schema` 放到 Action 的 `codex-args`，再解析通过校验的结果。以 Action 步骤状态判断调用是否完成，并由 CI 自身的测试和检查决定是否放行变更。完整 workflow、CLI 版本固定与运行权限见[本地与 CI 运行](../../../运维/部署与运行/本地与CI运行/README.md)。 [Action 参数与输出](https://learn.chatgpt.com/docs/github-action#capture-outputs)

**延伸阅读**　[CLI 入门与常用指令](../../CLI命令/CLI入门与常用指令/README.md) · [返回 SDK 与服务集成](../README.md)
