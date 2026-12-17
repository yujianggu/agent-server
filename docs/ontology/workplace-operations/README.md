# 工作台、定时任务与系统配置

[本体索引](../README.md) · [本体定义](ontology.yaml) · [能力目录](capability-catalog.md) · [证据与边界](sources.md)

本主题覆盖工作台的个人工作项、业务系统目录与业务看板，执行侧的定时任务与运行记录，以及平台级数据字典和服务端工作目录记录。工作项和计划直接归用户，系统目录、看板、字典和服务端工作目录按平台配置，详见各链接与治理策略。

| 场景 | 对象与实现路径 |
| --- | --- |
| 登记并完成下一步 | `HomeWorkItem` 归当前用户。完成动作把处理说明和完成时间写入同一记录，已完成项仍在最近工作中可查。 |
| 定时或手动发起执行 | `ScheduledTask` 绑定所有者在「个人聊天」项目下的专用会话。每次派发生成 `ScheduledTaskRun` 和排队回合，任务详情跟随该次运行的最新重试回合。 |
| 找业务系统或看板 | 业务系统目录投影启用的系统及其分类。看板目录组织外部嵌入报表，成员的置顶以独立记录关联报表。 |
| 管理字典与工作目录 | `DataDictionaryType` 定义字典结构，`DataDictionaryValue` 保存稳定类型内编码。`ServerWorkDirectory` 用 `sys_server_dir_type` 中的值编码分类。运行根目录由服务启动时选取并验证。 |

排查定时任务时沿 `ScheduledTask → ScheduledTaskRun → Turn` 核对派发、执行和重试。排查目录配置时沿 `ServerWorkDirectory → DataDictionaryValue` 核对字典启用状态，再检查服务启动时使用的路径。看板管理名单、外部报表访问权限和宿主机路径都需要结合目标环境确认。

## 计划派发的对象、关系与逻辑

`DispatchScheduledTask` 按 `DueScheduledTaskEligibility` 选择到期计划。`DispatchDueScheduledRun` 锁定计划，`MaterializeScheduledTaskRun` 以所有者身份向 `ScheduledTaskUsesConversation` 指向的会话提交提示词。同一事务内建立 `ScheduledTaskHasRuns` 和 `ScheduledTaskRunStartsTurn`，把本次运行及原始回合连回计划。单次计划此时完成，业务执行结果仍由 `ResolveScheduledRunStatus` 从最近一次回合读取。 [本体定义](ontology.yaml) · [实现证据](sources.md)

## 数据字典与工作目录页面

页面入口和编辑方式见 [后台管理页面事实](../product-interaction/admin-pages.md#页面事实)。字段约束、保存校验和业务引用保护见 [领域证据](sources.md)。

**服务从数据库读取目录。** 本机 PGlite 或 SQLite 空库的[初始化 SQL](../../../apps/agent-server/schema/init-local-work-directories.sql)写入三条配置。启动时按启用的目录类型从 `server_work_directories` 取最新记录，任一项缺失则启动失败。后台修改路径后重启生效。[目录校验证据](sources.md)

| 目录类型 | 服务端用途 |
| --- | --- |
| `project-root-dir` | 保存用户的项目工作区。新库初值由初始化 SQL 指定，运行时只读取数据库配置 |
| `skill_repo_dir` | 长期保留官方技能仓库 `installed/shared` 分支的完整本地克隆 |
| `plugin_repo_dir` | 长期保留官方插件仓库 `installed/plugins` 分支的完整本地克隆 |

[官方安装分支快照](../expertise-capabilities/repositories/README.md#官方安装分支快照)包含工作树和 `.git`，操作结束及服务重启时保留。目录可能包含多位用户的文件，平台未将完整克隆挂载到聊天。宿主机同一系统账号下的进程仍可能读取它，跨用户隔离需另行验证。启动时校验三项路径与按数据库隔离的[公开市场裸仓](../expertise-capabilities/sync/README.md#本地版本与历史恢复)互不重叠。

导出以版本 1 文档读取完整字典。导入预览比较当前状态与拟导入文档，返回差异与确认版本。确认时重新核验版本和工作目录引用，再同步字典类型、值和父子关系。 [导入和导出能力](capability-catalog.md#字典与工作目录)
