# 产品交互

[本体索引](../README.md) · [结构化定义](ontology.yaml) · [证据](sources.md)

本专题维护已实现的页面入口和交互事实，以及可跨页面复用的建议方案。按页面和操作查实现，按适用场景查建议。业务对象、状态、权限判断和数据归属仍由对应的领域专题维护。

| 专题 | 使用场景 | 关联领域 |
| --- | --- | --- |
| [后台管理导航与详情编辑](admin-pages.md) | 核对后台入口、菜单路由、项目详情、市场来源配置、字典编辑、工作目录编辑及后台列表新增、详情、修改默认使用右侧抽屉的建议，查阅统一二级菜单的推荐方案 | [身份与项目](../identity-projects/README.md) · [专家、技能与插件](../expertise-capabilities/README.md) · [工作台与后台配置](../workplace-operations/README.md) |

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
| 我的技能工作区 | `MySkillsWorkspaceEmptyState` | [专家、技能与插件](../expertise-capabilities/README.md) |
| 业务系统目录、业务看板 | `BusinessSystemDirectoryFilters`、`BusinessDashboardReportPin` | [工作台与后台配置](../workplace-operations/README.md) |
