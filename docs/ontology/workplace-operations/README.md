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

`skill_repo_dir` 和 `plugin_repo_dir` 指定服务端创建临时 Git 仓库的父目录。工作目录的变更在重启后生效，托管仓库地址来自[官方市场来源](../expertise-capabilities/repositories/README.md#官方市场来源)。[公开市场版本](../expertise-capabilities/sync/README.md#本地版本与历史恢复)使用按数据库确定的独立存储路径。启动时校验临时 Git 目录和项目根目录与该路径互不重叠。[目录校验证据](sources.md)

导出以版本 1 文档读取完整字典。导入预览比较当前状态与拟导入文档，返回差异与确认版本。确认时重新核验版本和工作目录引用，再同步字典类型、值和父子关系。 [导入和导出能力](capability-catalog.md#字典与工作目录)
