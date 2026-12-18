# 产品交互

[本体索引](../README.md) · [结构化定义](ontology.yaml) · [证据](sources.md)

本专题维护已实现的页面入口和交互事实，以及可跨页面复用的建议方案。按页面和操作查实现，按适用场景查建议。业务对象、状态、权限判断和数据归属仍由对应的领域专题维护。

**成员端和后台新建或改造列表页时，设计、开发和验收默认采用[列表页通用方案](list-pages.md)。** 按页面已有的业务能力应用对应规则，例外在具体页面说明。已有页面的实际行为以 `systemFacts` 及其证据为准。

| 专题 | 使用场景 | 关联领域 |
| --- | --- | --- |
| [单选下拉框通用方案](#单选下拉框通用方案) | 表单、弹窗和工具栏中的单选下拉框 `SingleSelectDefault` | 各页面所属领域 · 「安装技能」的安装位置 |
| [列表页通用方案](list-pages.md) | 当页多选与全选 `ListPageSelection`、单条与批量删除 `ListDeletionConfirmation`、编码进入详情抽屉 `ListDetailEntry` | 各页面所属领域 · [市场来源配置示例](admin-pages.md) |
| [后台管理导航与详情编辑](admin-pages.md) | 核对后台入口、菜单路由、项目详情、市场技能与插件列表、详情、批量下架及删除、市场来源详情、官方来源删除保护、仓库来源多选删除和受限原因、来源启停、外部技能和插件同步、文件预览、排除名单、官方 Git 凭据与仓库连接测试、字典编辑、工作目录编辑及后台列表新增、详情、修改默认使用右侧抽屉的建议，查阅统一二级菜单的推荐方案 | [身份与项目](../identity-projects/README.md) · [专家、技能与插件](../expertise-capabilities/README.md) · [工作台与后台配置](../workplace-operations/README.md) |

## 单选下拉框通用方案

成员端和后台新建或调整普通单选下拉框时，默认复用[共享 Select](../../../apps/web/src/app/Select.tsx) 和[组件样式](../../../apps/web/src/app/select.css)。以「安装技能」的[安装位置](../../../apps/web/src/features/plugins/SkillInstallationTarget.tsx)为样例。多选和可搜索输入框另行设计。

- **选择框**在表单中填满字段宽度，在工具栏中由外层容器控制宽度。选择框白底、细边框、8px 圆角，文字左侧留 12px，箭头距右侧 12px。选中值和箭头均在选择框内垂直居中。选择框和选项最小高度为 40px，触屏为 44px。
- **展开时**边框高亮，箭头向上。列表在选择框下方 4px 处展开，与选择框等宽，左右对齐。列表最高 290px，下方空间不足时缩短列表并在内部滚动，保持向下展开。
- 鼠标悬停时浅色高亮，**选中项**使用浅色底、深色文字和右侧对勾。长选项可换行，收起后超长文本显示省略号。
- 为选择框提供**关联标签或可访问名称**，保留原生键盘操作、焦点提示和禁用状态。不支持自定义选择器的浏览器使用系统菜单，展开方向由系统决定。

具体页面负责选项、默认值和切换逻辑。参见[源文件版本选择](../../../apps/web/src/features/plugins/SkillDetail.tsx)和[实现证据](sources.md)。

## 成员端页面与操作

按具体场景在 [结构化定义](ontology.yaml) 中定位事实，再按证据编号查当前页面实现。

| 页面或功能 | 事实标识 | 关联领域 |
| --- | --- | --- |
| 用户名或邮箱登录、账号入口 | `PlatformLoginAccess` | [身份与项目](../identity-projects/README.md) |
| 首页工作项、定时任务 | `HomeWorkItemCompletion`、`TaskHistoryAndControl` | [工作台与后台配置](../workplace-operations/README.md) |
| 会话停止与重试 | `ConversationTurnControls` | [会话与执行](../conversation-execution/README.md) |
| 聊天选择专家、文本点名技能与使用范围 | `ChatExpertSkillAccess` | [聊天中的技能使用与各后端实现状态](../conversation-execution/README.md#聊天中的技能使用) |
| 聊天中插件仓库核验失败与恢复提示 | `ChatPluginNotices` | [聊天触发的插件仓库核验](../conversation-execution/README.md#聊天触发的插件仓库核验) |
| 聊天中技能暂不可用、恢复和显式点名失败提示 | `ChatSkillNotices` | [技能异常与重试](../conversation-execution/README.md#技能异常与重试) |
| 成员端项目详情 | `ProjectWorkspaceDetail` | [身份与项目](../identity-projects/README.md) |
| 资料总览、资料详情、空间操作 | `LibraryBrowseAndPreview`、`LibrarySpaceOwnerControls` | [资料空间](../library/README.md) |
| 专家、技能与插件入口 | `ExpertDirectoryViews`、`PluginDirectoryViews` | [专家、技能与插件](../expertise-capabilities/README.md) |
| 项目详情的已装技能，按项目、个人、系统选版 | `ProjectEffectiveSkills` | [生效技能及权限](../expertise-capabilities/installations/README.md#安装位置与代号) |
| 我的插件、安装详情、内置技能与项目生效版本 | `PluginAuthorLifecycle`、`PluginInstallationViews`、`ProjectEffectivePlugins` | [托管作品](../expertise-capabilities/packages/README.md) · [安装范围](../expertise-capabilities/installations/README.md) |
| 技能和插件市场卡片的分类、来源与仓库选项 | `MarketCardSelections` | [单选下拉框通用方案](#单选下拉框通用方案) · [后台操作](admin-pages.md) |
| 插件市场筛选、加载更多与版本预览、插件卡片和同步 | `PluginMarketVersions`、`AdminPluginMarketCards`、`AdminPluginMarketSync` | [插件与技能](../expertise-capabilities/README.md) · [后台操作](admin-pages.md) |
| 后台系统安装插件、安装子页、市场快捷安装及用户安装插件只读查询 | `AdminSystemPlugins`、`AdminSystemPluginPicker`、`AdminPluginInstallations` | [后台操作](admin-pages.md) · [系统安装插件](../expertise-capabilities/installations/README.md#系统安装插件) |
| 后台系统安装技能、安装子页和市场快捷安装 | `AdminSystemSkills`、`AdminSystemSkillPicker` | [后台操作](admin-pages.md) · [安装规则](../expertise-capabilities/installations/README.md#安装位置与代号) |
| 后台用户安装技能查询和只读详情 | `AdminSkillInstallations` | [后台操作](admin-pages.md) · [个人与项目安装](../expertise-capabilities/installations/README.md#能力目录) |
| 技能代号说明、市场搜索与后台市场技能列表、详情、下架和删除 | `SkillCodeDiscovery`、`AdminMarketSkillDirectory`、`AdminMarketSkillUnlisting`、`AdminMarketSkillCode`、`AdminMarketSkillDeletion` | [市场卡片与技能代号](../expertise-capabilities/market/README.md#市场卡片与技能代号) |
| 市场来源详情、官方来源删除保护、仓库来源多选删除与删除限制、外部来源启停、同步预检查、强制同步、重试、后台预览和排除名单 | `AdminMarketSourceDirectory`、`AdminMarketSourceDeletion`、`AdminMarketSourceSync`、`AdminPluginMarketSync`、`AdminMarketExclusions` | [后台操作](admin-pages.md) · [来源与市场可见性](../expertise-capabilities/sync/README.md#公开来源与市场可见性) · [同步预检查与强制同步](../expertise-capabilities/sync/README.md#同步预检查与强制同步) |
| 外部技能市场预览、版本下载与安装更新 | `ExternalSkillVersions` | [外部技能同步与版本](../expertise-capabilities/sync/README.md#外部技能同步与版本) |
| 个人和项目同代号技能或插件覆盖确认 | `SkillInstallationReplacement` | [安装位置与代号](../expertise-capabilities/installations/README.md#安装位置与代号) |
| 技能和插件发布进度、取消、失败重试和下架 | `ManagedPublicationProgress` | [官方发布任务与市场生效](../expertise-capabilities/packages/README.md#官方发布任务) |
| 作者详情页的用户与项目安装状态、项目版本明细和按位置卸载 | `AuthorInstallationSummary` | [个人与项目安装](../expertise-capabilities/installations/README.md#安装位置与代号) |
| 技能和插件草稿保存、源文件版本选择、安装位置与用户维度说明、试跑包下载 | `ManagedDraftSave` | [托管作品草稿](../expertise-capabilities/packages/README.md#托管作品草稿) |
| 我的技能工作区、删除、归档和恢复 | `MySkillsWorkspaceEmptyState`、`SkillAuthorLifecycle` | [删除、归档和恢复技能](../expertise-capabilities/lifecycle/README.md#删除归档和恢复技能) |
| 业务系统目录、业务看板 | `BusinessSystemDirectoryFilters`、`BusinessDashboardReportPin` | [工作台与后台配置](../workplace-operations/README.md) |
