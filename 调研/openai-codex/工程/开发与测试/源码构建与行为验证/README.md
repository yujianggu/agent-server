# 源码构建与行为验证

**主题 ID** `codex.cli.engineering.source-build-verification` · **类型** 开发指南

**概述**　固定源码版本构建 Codex，在局部测试、命令行验证和会话行为验证三个层面复现问题。先确定在验证 npm 分发入口、编译产物，还是某次模型交互。

**适用范围与核验状态**　源码步骤以官方发布标签 `rust-v0.125.0` 为固定示例，对应提交 `637f7dd6d737f3961e6bf32fbb3861c4953269c5`。2026-11-27 对照该标签的安装文档、Rust 工具链和 justfile 静态核对。其工具链文件指定 Rust `1.93.0`。本次只对比检查了桌面应用内置二进制的只读帮助，未编译源码或运行 Rust 测试。 [发布标签](https://github.com/openai/codex/releases/tag/rust-v0.125.0) · [对应提交](https://github.com/openai/codex/commit/637f7dd6d737f3961e6bf32fbb3861c4953269c5) · [构建说明](https://github.com/openai/codex/blob/rust-v0.125.0/docs/install.md) · [Rust 工具链](https://github.com/openai/codex/blob/rust-v0.125.0/codex-rs/rust-toolchain.toml)

## 构建指定版本

在已安装 Git 和 Rustup 的开发环境中，通过固定标签获取源码并构建 CLI。

```sh
git clone --depth 1 --branch rust-v0.125.0 https://github.com/openai/codex.git codex-src
cd codex-src/codex-rs
git rev-parse HEAD
rustup show active-toolchain
cargo build --locked -p codex-cli
cargo run --locked -p codex-cli --bin codex -- --version
```

从 `codex-rs/` 使用 Cargo 可直接读取该工作区的工具链配置。`cargo run` 中的 `--` 将后续参数传给编译出的 CLI。保留实际提交和工具链输出，便于区分 npm 安装版本、桌面应用内置版本与源码自编译版本。 [构建说明](https://github.com/openai/codex/blob/rust-v0.125.0/docs/install.md#build-from-source) · [CLI crate 定义](https://github.com/openai/codex/blob/rust-v0.125.0/codex-rs/cli/Cargo.toml)

## 选择验证层级

| 要验证的变化 | 建议做法 | 可记录的证据 |
| --- | --- | --- |
| CLI 能启动、参数已注册 | `cargo run --locked -p codex-cli --bin codex -- --help`，对子命令追加 `--help` | 版本、子命令帮助和退出码 |
| 某个 crate 的代码或交互行为 | 先跑对应 crate 的测试，例如 `cargo test --locked -p codex-tui` | 失败用例、断言内容、修复后结果 |
| 涉及工作区或多个 crate | 先跑受影响的 crate，再按需要运行 `just test`。此标签的命令依赖 `cargo-nextest` | 工作区用例结果、环境、固定提交 |
| 实际会话的读取、写入或权限行为 | 在干净的测试仓库中固定配置和输入，检查操作前后的状态、工具失败与最终输出 | 运行命令、退出码、脱敏日志、diff |

需要使用仓库自己的格式化和 lint 命令时，可在安装 `just` 后使用 `just fmt` 与 `just clippy -p codex-tui`。该标签的 `just fix` 会尝试自动改代码，适合在可审阅的工作区运行。 [rust-v0.125.0 justfile](https://github.com/openai/codex/blob/rust-v0.125.0/justfile)

## 记录并区分静态检查和实测

记录复现内容时附上提交、构建类型、二进制版本、OS、工作目录、配置来源、操作步骤与预期/实际结果。如果需要提高日志细节，可按固定版本说明设置 `RUST_LOG`。引用日志前清理凭据和敏感项目内容。把“源码中存在选项”“帮助显示选项”和“实际运行验证”分别记录，有助于缩小定位范围。 [该版本日志说明](https://github.com/openai/codex/blob/rust-v0.125.0/docs/install.md#tracing--verbose-logging)

**延伸阅读**　[安装、登录与首次运行](../../安装与入门/安装登录与首次运行/README.md) · [返回开发与测试](../README.md)
