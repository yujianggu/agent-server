# 产品交互

[本体索引](../README.md) · [结构化定义](ontology.yaml) · [证据](sources.md)

本专题维护已实现的页面入口和交互事实，以及可跨页面复用的建议方案。按页面和操作查实现，按适用场景查建议。业务对象、状态、权限判断和数据归属仍由对应的领域专题维护。

**成员端和后台新建或改造列表页时，设计、开发和验收默认采用[列表页通用方案](list-pages.md)。** 按页面已有的业务能力应用对应规则，例外在具体页面说明。已有页面的实际行为以 `systemFacts` 及其证据为准。

| 专题 | 使用场景 | 关联领域 |
| --- | --- | --- |
| [列表页通用方案](list-pages.md) | 当页多选与全选 `ListPageSelection`、单条与批量删除 `ListDeletionConfirmation`、编码进入详情抽屉 `ListDetailEntry` | 各页面所属领域 · [市场来源配置示例](admin-pages.md) |
| [后台管理导航与详情编辑](admin-pages.md) | 核对后台入口、菜单路由、项目详情、市场卡片代号及删除、市场来源详情、官方来源删除保护、仓库来源多选删除和受限原因、来源启停、外部技能和插件同步、文件预览、排除名单、官方 Git 凭据与仓库连接测试、字典编辑、工作目录编辑及后台列表新增、详情、修改默认使用右侧抽屉的建议，查阅统一二级菜单的推荐方案 | [身份与项目](../identity-projects/README.md) · [专家、技能与插件](../expertise-capabilities/README.md) · [工作台与后台配置](../workplace-operations/README.md) |

## 成员端页面与操作

按具体场景在 [结构化定义](ontology.yaml) 中定位事实，再按证据编号查当前页面实现。

| 页面或功能 | 事实标识 | 关联领域 |
| --- | --- | --- |
| 用户名或邮箱登录、账号入口 | `PlatformLoginAccess` | [身份与项目](../identity-projects/README.md) |
| 首页工作项、定时任务 | `HomeWorkItemCompletion`、`TaskHistoryAndControl` | [工作台与后台配置](../workplace-operations/README.md) |
| 会话停止与重试 | `ConversationTurnControls` | [会话与执行](../conversation-execution/README.md) |
| 成员端项目详情 | `ProjectWorkspaceDetail` | [身份与项目](../identity-projects/README.md) |
| 资料总览、资料详情、空间操作 | `LibraryBrowseAndPreview`、`LibrarySpaceOwnerControls` | [资料空间](../library/README.md) |
| 专家、技能与插件入口 | `ExpertDirectoryViews`、`PluginDirectoryViews` | [专家、技能与插件](../expertise-capabilities/README.md) |
| 我的插件、安装详情、内置技能与项目生效版本 | `PluginAuthorLifecycle`、`PluginInstallationViews`、`ProjectEffectivePlugins` | [托管作品](../expertise-capabilities/packages/README.md) · [安装范围](../expertise-capabilities/installations/README.md) |
| 插件市场筛选与版本预览、插件卡片和同步 | `PluginMarketVersions`、`AdminPluginMarketCards`、`AdminPluginMarketSync` | [插件与技能](../expertise-capabilities/README.md) · [后台操作](admin-pages.md) |
| 技能代号说明、市场搜索与后台卡片校验和删除 | `SkillCodeDiscovery`、`AdminMarketSkillCode`、`AdminMarketSkillDeletion` | [市场卡片与技能代号](../expertise-capabilities/market/README.md#市场卡片与技能代号) |
| 市场来源详情、官方来源删除保护、仓库来源多选删除与删除限制、外部来源启停、同步预检查、强制同步、重试、后台预览和排除名单 | `AdminMarketSourceDirectory`、`AdminMarketSourceDeletion`、`AdminMarketSourceSync`、`AdminPluginMarketSync`、`AdminMarketExclusions` | [后台操作](admin-pages.md) · [来源与市场可见性](../expertise-capabilities/sync/README.md#公开来源与市场可见性) · [同步预检查与强制同步](../expertise-capabilities/sync/README.md#同步预检查与强制同步) |
| 外部技能市场预览、版本下载与安装更新 | `ExternalSkillVersions` | [外部技能同步与版本](../expertise-capabilities/sync/README.md#外部技能同步与版本) |
| 个人和项目同代号技能覆盖确认 | `SkillInstallationReplacement` | [安装位置与代号](../expertise-capabilities/installations/README.md#安装位置与代号) |
| 技能和插件草稿保存、试跑和版本确认 | `ManagedDraftSave` | [托管作品草稿](../expertise-capabilities/packages/README.md#托管作品草稿) |
| 我的技能工作区、删除、归档和恢复 | `MySkillsWorkspaceEmptyState`、`SkillAuthorLifecycle` | [删除、归档和恢复技能](../expertise-capabilities/lifecycle/README.md#删除归档和恢复技能) |
| 业务系统目录、业务看板 | `BusinessSystemDirectoryFilters`、`BusinessDashboardReportPin` | [工作台与后台配置](../workplace-operations/README.md) |
