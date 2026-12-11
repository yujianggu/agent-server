# 产品交互证据

[主题索引](README.md) · [后台页面](admin-pages.md) · [结构化定义](ontology.yaml)

| ID | 证据 | 支持结论 |
| --- | --- | --- |
| E-HOME-WORK | [首页近期工作](../../../apps/web/src/features/quality-home/WorkPanels.tsx) · [工作项处理表单](../../../apps/web/src/features/quality-home/WorkItemDialog.tsx) | 搜索、工作类型筛选及登记处理结果的入口。 |
| E-CHAT | [会话页面](../../../apps/web/src/features/chat/ConversationView.tsx) · [输入区](../../../apps/web/src/features/chat/Composer.tsx) · [会话地址](../../../apps/web/src/app/navigation.tsx) · [静态页面路由](../../../apps/agent-server/src/transport/http/static-web.ts) | 活动回合停止按钮、失败重试入口及会话地址。 |
| E-PROJECT | [项目路由](../../../apps/web/src/features/projects/model.ts) · [项目详情](../../../apps/web/src/features/projects/ProjectWorkspace.tsx) | 详情页签、置顶和所有者移除入口。 |
| E-TASK | [任务路由](../../../apps/web/src/features/tasks/model.ts) · [任务详情](../../../apps/web/src/features/tasks/TaskWorkspace.tsx) | 编辑、暂停与恢复、立即运行及运行状态和历史。 |
| E-LIBRARY | [资料路由](../../../apps/web/src/features/library/model.ts) · [资料页面](../../../apps/web/src/features/library/LibraryWorkspace.tsx) | 来源与名称过滤、点击或直接打开资料，以及所有者空间操作。 |
| E-EXPERT | [专家路由](../../../apps/web/src/features/experts/model.ts) · [专家工作区](../../../apps/web/src/features/experts/ExpertWorkspace.tsx) | 专家目录、分组、置顶与市场页面入口。 |
| E-PLUGIN | [插件工作区](../../../apps/web/src/features/plugins/PluginWorkspace.tsx) · [个人目录](../../../apps/web/src/features/plugins/local-directory.ts) | 开发、已安装、市场导航及浏览器个人目录保存。 |
| E-MY-SKILLS | [我的技能工作区](../../../apps/web/src/features/plugins/SkillsWorkspace.tsx) · [空态样式](../../../apps/web/src/features/plugins/skills.css) · [技能端到端测试](../../../tests/e2e/skills.spec.ts) | 无分隔线的列表头部、空目录的创建引导和搜索无匹配提示。 |
| E-BUSINESS-SYSTEM | [业务系统目录](../../../apps/web/src/features/business-systems/BusinessSystemsWorkspace.tsx) | 系统名称或负责人搜索、分类过滤、定位卡片。 |
| E-BUSINESS-DASHBOARD | [看板工作区](../../../apps/web/src/features/business-dashboards/BusinessDashboardWorkspace.tsx) | 报表置顶保存与侧栏状态更新。 |
| E-ADMIN-ACCESS | [会话与前端入口](../../../apps/web/src/app/App.tsx) · [首页栏目](../../../apps/web/src/app/WorkspaceHome.tsx) · [头像菜单](../../../apps/web/src/features/auth/AccountMenu.tsx) · [后台 API 权限](../../../apps/agent-server/src/transport/http/api.ts) · [后台端到端测试](../../../tests/e2e/admin.spec.ts) | 入口展示、普通成员访问限制和后台 API 授权。 |
| E-AUTH | [登录表单](../../../apps/web/src/features/auth/LoginPage.tsx) · [登录边界](../../../apps/web/src/features/auth/AuthBoundary.tsx) · [账号面板](../../../apps/web/src/features/auth/AccountPanel.tsx) · [会话接口](../../../apps/agent-server/src/transport/http/auth.ts) · [登录端到端测试](../../../tests/e2e/auth.spec.ts) | 单一用户名或邮箱输入、登录后的应用入口，以及个人资料和第三方绑定入口。 |
| E-ADMIN-NAVIGATION | [后台导航与路由](../../../apps/web/src/features/admin/AdminWorkspace.tsx) · [工作区侧栏状态](../../../apps/web/src/app/App.tsx) · [共享分组控件](../../../apps/web/src/app/SidebarGroup.tsx) · [共享菜单布局](../../../apps/web/src/style.css) · [后台端到端测试](../../../tests/e2e/admin.spec.ts) | `/admin` 的落地页、三级菜单、子页面路由和项目详情地址。覆盖分组默认收起、侧栏响应式默认状态、共享菜单行样式、按钮位置和窄屏关闭行为。 |
| E-ADMIN-PROJECT | [项目列表与详情](../../../apps/web/src/features/admin/AdminProjectsWorkspace.tsx) · [项目列表查询](../../../apps/agent-server/src/adapters/persistence/admin-projects.ts) · [后台端到端测试](../../../tests/e2e/admin.spec.ts) | 项目 ID 列、默认筛选、右侧详情抽屉和列表状态保持。 |
| E-ADMIN-MARKET-SOURCES | [市场来源配置表格](../../../apps/web/src/features/plugins/MarketAdminSources.tsx) · [市场来源查询](../../../apps/agent-server/src/adapters/persistence/market.ts) | 统一列表的筛选条件、来源字段与行操作；[后台端到端测试](../../../tests/e2e/admin.spec.ts)验证详情、修改抽屉的位置和窄屏宽度。 |
| E-ADMIN-MARKET-KINDS | [市场来源配置](../../../apps/web/src/features/plugins/MarketAdminSources.tsx) · [来源表单](../../../apps/web/src/features/plugins/AdminMarketSourceForm.tsx) · [后台端到端测试](../../../tests/e2e/admin.spec.ts) | 新增与修改时的官方类型、默认分支、所属市场字典名称和编码，及详情字段。 |
| E-ADMIN-DICTIONARY | [数据字典页面](../../../apps/web/src/features/admin/DictionaryWorkspace.tsx) · [编辑表单](../../../apps/web/src/features/admin/DictionaryDialogs.tsx) · [字典更新协议](../../../packages/protocol/src/data-dictionaries.ts) · [后台端到端测试](../../../tests/e2e/admin.spec.ts) | 两类编辑的右侧抽屉、可修改字段、只读上下文和 JSON 校验。 |
| E-ADMIN-DIRECTORY | [工作目录页面](../../../apps/web/src/features/admin/WorkDirectoriesWorkspace.tsx) · [居中弹窗样式](../../../apps/web/src/features/admin/dictionary-workspace.css) · [后台端到端测试](../../../tests/e2e/admin.spec.ts) | 工作目录编辑入口、居中弹窗、启用类型选择和路径修改。 |
| E-SECONDARY-NAVIGATION-RECOMMENDATION | 用户于 2026-12-10 确认分组默认收起和项目菜单层级 · [插件分组参考](../../../apps/web/src/features/plugins/PluginWorkspace.tsx) · [共享菜单样式](../../../apps/web/src/style.css) | 推荐默认收起二级菜单的分组。项目管理作为分组行，项目列表作为其三级菜单项。插件分组和共享样式提供菜单项的参考。 |
| E-DRAWER-RECOMMENDATION | 用户于 2026-12-11 确认 · [市场来源配置实现](../../../apps/web/src/features/plugins/MarketAdminSources.tsx) · [后台抽屉样式](../../../apps/web/src/features/admin/admin-workspace.css) | 右侧抽屉是后台管理列表新增、详情和修改的默认推荐方案。共享样式将操作栏放在表单或详情内容末尾，按钮随内容滚动。 |
