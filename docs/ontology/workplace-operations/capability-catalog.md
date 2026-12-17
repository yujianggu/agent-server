# 工作台与系统配置能力目录

[专题入口](README.md) · [本体定义](ontology.yaml) · [实现证据](sources.md)

列出的能力均有当前仓库实现证据。接口路径以 `/api/v1` 为前缀。行动关联参数、对象变更和权限规则，查询关联实现函数和返回语义。部署相关的待核实项记录在本体 `knownGaps` 中。

## 工作台与计划执行

| 实现入口 | 本体行动或函数 | 适用范围及语义 |
| --- | --- | --- |
| `GET /home`、`GET /home/options` | `ResolveHomePersonalProject`、`QueryHomeSummaries` | 当前成员的工作台摘要与对话选项。两个入口都会在缺少个人聊天项目时初始化。 `E-HOME` |
| `GET /home/work-items` | `QueryPersonalWorkItems` | 当前成员的工作项，包括已完成项，按更新倒序返回。 `E-WORKITEM` |
| `POST /home/work-items` | `RegisterHomeWorkItem` | 登记本人工作项，支持可选幂等键。 `E-WORKITEM` |
| `POST /home/work-items/{id}/complete` | `CompleteHomeWorkItem` | 完成本人工作项的下一步，记录结果说明与完成时间。 `E-WORKITEM` |
| `GET /tasks`、`GET /tasks/{id}` | `QueryPersonalScheduledTasks`、`ResolveScheduledRunStatus` | 按所有者读取计划。详情最多返回 20 条运行，状态跟随各运行的最新重试回合。 `E-TASK`、`E-SCHEDULER` |
| `POST /tasks` | `CreateScheduledTask` | 允许执行的成员使用幂等键创建计划和专用会话。 `E-TASK` |
| `PATCH /tasks/{id}` | `UpdateScheduledTask`、`SetScheduledTaskStatus` | 允许执行的计划所有者可提交完整计划或仅提交启停状态。 `E-TASK` |
| `POST /tasks/{id}/run`、`TaskQueries.dispatchNext` | `RunScheduledTaskManually`、`DispatchScheduledTask` | 手动提交保留计划时间。自动派发按资格认领，到期且忙碌的计划等待后续领取。 `E-TASK`、`E-SCHEDULER`、`E-TASK-SUBMISSION` |

## 业务系统与看板

| 实现入口 | 本体行动或函数 | 适用范围及语义 |
| --- | --- | --- |
| `GET /business-systems` | `QueryEnabledBusinessSystems` | 平台目录，只投影系统和分类都启用的条目，无效外链投影为空。 `E-SYSTEM` |
| `GET /business-dashboards`、`GET /business-dashboards/reports/{id}` | `QueryBusinessDashboardDirectory` | 平台的目录、报表、个人置顶和管理资格。单报表入口验证访问并将现行或旧报表引用解析为主键。 `E-DASHBOARD` |
| `POST /business-dashboards/reports` | `CreateBusinessDashboardReport` | 有效成员可用幂等键登记 HTTPS 报表，允许省略目标目录。 `E-DASHBOARD` |
| `PUT`、`DELETE /business-dashboards/reports/{id}` | `UpdateBusinessDashboardReport`、`DeleteBusinessDashboardReport` | 看板管理名单中的成员可移动、编辑或移除报表。删除级联清理置顶。 `E-DASHBOARD` |
| `PUT /business-dashboards/reports/{id}/pin` | `SetBusinessDashboardPin` | 用户增删平台报表的个人置顶。 `E-DASHBOARD` |
| `POST /business-dashboards/folders`、`PUT` 或 `DELETE /business-dashboards/folders/{id}` | `CreateBusinessDashboardFolder`、`RenameBusinessDashboardFolder`、`DeleteBusinessDashboardFolder` | 看板管理名单中的成员可创建、重命名或删除目录，删除限于空目录。 `E-DASHBOARD` |

业务系统目录的写入来源、看板管理名单和报表在外部平台的访问权限需按部署核对。 [证据与边界](sources.md)

## 字典与工作目录

| 实现入口 | 本体行动或函数 | 适用范围及语义 |
| --- | --- | --- |
| `GET /dictionaries/{code}` | `QueryEnabledDictionaryDetail` | 有效平台用户可读取启用字典及有效值。子值须同时满足自身和父值已启用。 `E-DICTIONARY` |
| `GET /admin/dictionaries`、`GET /admin/dictionaries/{code}` | `QueryAdministrativeDictionaries` | 后台管理员读取完整字典，详情携带可用于条件删除的 ETag。 `E-DICTIONARY` |
| `POST /admin/dictionaries`、`PATCH` 或 `DELETE /admin/dictionaries/{code}` | `CreateDataDictionaryType`、`UpdateDataDictionaryType`、`DeleteDataDictionaryType` | 后台管理员维护平台级字典类型，禁用与删除受工作目录引用保护。 `E-DICTIONARY`、`E-DIRECTORY` |
| `POST /admin/dictionaries/{code}/values`、`PATCH` 或 `DELETE /admin/dictionaries/{code}/values/{valueCode}` | `CreateDataDictionaryValue`、`UpdateDataDictionaryValue`、`DeleteDataDictionaryValue` | 后台管理员维护平面或双层字典值，删除父项会同时移除其直接子项。 `E-DICTIONARY`、`E-DIRECTORY` |
| `GET /admin/dictionaries/{code}/export` | `ExportDataDictionaryDocument` | 后台管理员以版本 1 文档读取完整字典及其值。 `E-DICTIONARY` |
| `POST /admin/dictionaries/import/preview` | `PreviewDataDictionaryImport` | 后台管理员提交导入文档，读取得到新增、更新、删除计数和确认版本。 `E-DICTIONARY`、`E-DIRECTORY` |
| `POST /admin/dictionaries/import` | `ConfirmDataDictionaryImport` | 后台管理员提交文档和原预览版本，核验后以文档同步字典及值。 `E-DICTIONARY`、`E-DIRECTORY` |
| `GET /admin/work-directories`、`GET /admin/work-directories/{id}` | `QueryAdministrativeWorkDirectories` | 后台管理员读取工作目录全量配置、可选目录类型或指定记录。 `E-DIRECTORY` |
| `POST /admin/work-directories`、`PUT` 或 `DELETE /admin/work-directories/{id}` | `CreateServerWorkDirectory`、`UpdateServerWorkDirectory`、`DeleteServerWorkDirectory` | 后台管理员维护目录记录，新增及更新校验目录类型，宿主路径在服务启动时校验。 `E-DIRECTORY` |
| `npm run dev` 或服务启动 | `InitializeLocalProjectRoot`、`ResolveConfiguredWorkDirectories` | 本地 PGlite 和 SQLite 空库由 SQL 初始化项目、技能和插件三项工作目录。启动只读取数据库配置，缺少任一项则报错。 `E-LOCAL-STORAGE`、`E-DIRECTORY` |
| `npm run config:project-root -- <absolutePath>`、`WorkDirectoryRepository.configured` | `ConfigureProjectRootOffline`、`ResolveConfiguredWorkDirectories` | 宿主命令按需登记项目根目录。服务启动时以各启用类型的最新记录解出候选路径。 `E-DIRECTORY-OFFLINE`、`E-DIRECTORY` |
