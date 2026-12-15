# 外部技能和插件的导入与更新

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 同步、重试及按来源排除技能或插件 | `MarketSourceSyncTask`、`MarketSourceSyncDetail`、`MarketSourceSkillExclusion` | [查看单项结果](#能力目录)，按任务 ID 核对每项作品的处理结果和版本变化。 |

## 外部插件同步与版本

在「系统配置 → 市场来源配置」选择外部插件来源，点击「同步插件 → 开始同步」。来源表单的 `pluginsRoot` 指定扫描根目录，可填 `plugins` 或留空。接口的任务和排除记录沿用 `skillsRoot` 和 `skillCode` 字段，分别表示本次扫描根目录和该来源下的作品代号。

- 以最外层 `.codex-plugin/plugin.json` 定位整包，按清单的 `name` 匹配来源内的 `plugin_code`。允许仓库根目录就是一个插件。包内技能、资源和嵌套测试样本保留在整包中。技能来源扫描遇到插件根会跳过其中的技能。
- 同步手动创建的卡片时，先把清单文件路径换算为包目录。例如 `example/.codex-plugin/plugin.json` 与目录 `example` 指向同一个插件。来源、代号和目录都一致时，沿用原卡片主键。
- 清单版本写入 `upstream_version`，平台版本以完整目录内容为准。同一清单版本修改资源仍会增加平台版本。兼容性判断同时检查清单和实际目录，零技能或依赖未支持组件的包可展示，明细记录原因。安装前另行核验文件、技能及其引用，不自动加载外部连接。
- 扫描上限为 256 个插件、16384 个目录与文件条目、64 MiB 读取内容。单包最多 1024 个目录与文件条目、8 MiB，单个文件最多 1 MiB。清单无效或单包超限在明细中标记，暂停自动下架。大型 GitHub 插件目录可用固定提交的压缩包缓存，逐文件按 Git 树校验摘要。
- 写入官方插件仓库的 `external/<来源代号>` 分支，目录为 `plugins/<安全代号>/`。与技能共用下述任务、重试、比对、异常下架保护、排除和读取机制。参见[实现证据](#实现证据)。

## 外部技能同步与版本

平台管理员在「系统配置 → 市场来源配置」选择外部技能来源，点击「同步技能 → 开始同步」。[来源配置与凭据](../repositories/README.md) · [后台操作](../../product-interaction/admin-pages.md)

`skillsRoot` 仅用于外部技能来源，留空时从仓库根扫描。`mine` 保留给作者安装，不可用作来源代号。只扫描已启用的外部来源。同步从配置的默认分支解析一个上游提交，以该 SHA 为准匿名扫描技能根目录下的 `SKILL.md` 及配套文件。

管理员可以查看每次任务的状态和逐项结果，也可以重试。每个来源同时最多一个排队或运行中的任务，重复提交返回当前任务。失败或部分成功时重试会创建关联原任务的新记录。

| 情况 | 处理 |
| --- | --- |
| 扫描范围 | 网络读取限时 60 秒，最多 256 个技能、8192 个目录与文件条目、64 MiB 内容。相互嵌套的技能目录会记录冲突，管理员可缩小根目录范围后重试。 |
| 首次同步 | 从 `SKILL.md` 的 `name` 确定代号。成功写入内部 Git 后建立 v1，自动上架。 |
| 同一代号再次同步 | 按完整目录内容的 SHA-256 判断是否增加版本。上游其他文件变化不会增加该技能的版本。保留管理员的展示覆盖和手动下架状态。 |
| 代号重复或目录变动产生冲突 | 在任务明细中标出冲突，保留原卡片。已同步技能在代号不变时可移动到空闲路径，单独移动不增加版本。 |
| 上游移除 | 正常完整扫描中自动下架，重新出现时可恢复。扫描结果为空、解析失败或一次缺失至少 5 项且达到可自动下架的已发布卡片数一半时，暂停自动下架。 |
| 排除名单 | 按来源和技能代号跳过，已发布的卡片同时下架。移出名单后可在后续同步中再次处理。 |

上游提交只用于追溯。平台在官方技能私有仓库的 `external/<来源代号>` 分支，按 `skills/<安全技能代号>/` 存放源文件。一次任务的文件变更合并提交，卡片以 `version_number` 和 `market_commit` 标识最新内部版本。没有文件变化时复用基准提交。

执行期间持续续租。若 Git 写入结果不明，服务用原任务的计划和提交回执核对，延迟复查后再判定推送是否失败。恢复期间，平台管理员可以单独更新官方技能仓库的访问凭据，仓库绑定和其他设置必须保持不变。官方市场仍写 `market/shared`，草稿仍写 `draft/shared`。

用户可查看或下载当前上架版本的文件。可选参数 `version` 用于核对所见版本，版本不一致时需刷新卡片。首次安装和主动更新使用当前上架的最新同步版本。同一位置重复安装同一卡片沿用原固定版本。同步本身不升级任何安装。安装记录以 `repository_item_id`、`version_number` 和内部 `source_commit` 固定卡片及版本，`installation_metadata` 保存已安装时的展示信息。已安装文件从内部 Git 的固定提交读取，无需访问上游。数据库仅保存版本引用和元数据。[动作与接口](#能力目录) · [同步与安装证据](#实现证据)

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 来源同步与重试 | 平台管理员通过 `POST /admin/market/sources/{code}/sync-tasks` 启动全量扫描，返回 HTTP 202。已有活动任务时返回该任务，失败或部分成功可通过 `POST /admin/market/sources/{code}/sync-tasks/{id}/retry` 另建任务。 | `QueueMarketSourceSync`、`EnqueueSourceSync`、`ManageExternalSourceSync` | [EMarketSync、EMarketSyncModel](#实现证据) |
| 同步执行与版本 | `MarketSourceSync.run` 轮询，`MarketSourceSync.process` 领取并续租任务，结果不明时凭原任务回执恢复。固定一个上游 SHA，比较目录摘要并向官方私有仓库的 `external/<来源代号>` 写入，发布卡片、内部版本和明细。 | `ExecuteMarketSourceSync`、`DiscoverExternalSkills`、`CompareExternalSkills`、`PublishExternalSkills`、`PreserveSyncedVersions` | [EMarketDiscovery、EMarketSyncGit、EMarketSync](#实现证据) |
| 同步记录 | `GET /admin/market/sources/{code}/sync-tasks` 支持 `status`、`operator`、`from`、`to`、`page` 和 `limit`，返回 `items` 和 `total`。`GET /admin/market/sources/{code}/sync-tasks/{id}` 查看任务与逐项明细。 | `ReadSourceSyncRecords` | [EMarketSync、EMarketSyncModel](#实现证据) |
| 来源排除名单 | `GET /admin/market/sources/{code}/exclusions` 查询。向同一路径 `POST` 提交 `skillCode` 和可选 `reason`（最多 500 字符），排除并下架。`DELETE /admin/market/sources/{code}/exclusions?skillCode=...` 恢复下次同步资格，另支持 `/exclusions/{skillCode}` 路径形式。 | `ManageMarketExclusions`、`SetSourceExclusion` | [EMarketSync](#实现证据) |
| 外部市场源码和下载 | `GET /market/items/{id}/sources` 和 `GET /market/items/{id}/download` 从已发布的内部提交读取源码和 ZIP。可选 `version` 核对页面所见版本，版本变化时刷新卡片。外部插件预览按安装规则检查整包，返回 `executable`。无法安装时保留源码并返回 `compatibilityReason` 错误码，例如包内技能仅有标题时返回 `SKILL_BODY_REQUIRED`。 | `ReadExternalMarketFiles` | [EMarketSync、EMarketSyncGit](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EMarketSync | 同步排队、重试、历史过滤、名单及逐项发布 | [任务与排除接口](../../../../apps/agent-server/src/transport/http/market-sync.ts) · [启动](../../../../apps/agent-server/src/server.ts) · [执行与恢复](../../../../apps/agent-server/src/adapters/persistence/market-sync.ts) · [HTTP 与 Git 集成测试](../../../../apps/agent-server/test/market-sync-http.test.ts) · [管理与记录](../../../../apps/agent-server/src/adapters/persistence/market-sync-records.ts) · [发布事务](../../../../apps/agent-server/src/adapters/persistence/market-sync-publish.ts) · [同步测试](../../../../apps/agent-server/test/market-sync.test.ts) |
| EMarketDiscovery | 固定上游提交，按清单确定插件边界，扫描技能或插件目录，处理冲突、排除、移除保护及版本变化 | [仓库发现](../../../../apps/agent-server/src/modules/marketplace/repository-skill-files.ts) · [GitHub 归档读取](../../../../apps/agent-server/src/modules/marketplace/github-skill-archive.ts) · [插件结构](../../../../packages/protocol/src/plugin-structure.ts) · [插件内容校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts) · [插件发现与镜像测试](../../../../apps/agent-server/test/plugin-source-sync.test.ts) · [技能元数据](../../../../apps/agent-server/src/modules/managed-skills/validate-source.ts) · [差异计算](../../../../apps/agent-server/src/modules/marketplace/source-sync-plan.ts) · [差异测试](../../../../apps/agent-server/test/source-sync-plan.test.ts) · [扫描测试](../../../../apps/agent-server/test/repository-skill-discovery.test.ts) |
| EMarketSyncModel | 同步任务、逐项结果与来源排除名单，任务历史与当前卡片解耦 | [共享模型](../../../../apps/agent-server/schema/model/market-source-sync.json) · [约束测试](../../../../apps/agent-server/schema/market-sync.test.mjs) · [同步协议](../../../../packages/protocol/src/market-sync.ts) |
| EMarketSyncGit | 官方私有仓库按外部来源隔离分支、按代号写入和读取固定版本 | [分支提交与读取](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [插件整包校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts) · [预览响应协议](../../../../packages/protocol/src/managed-skills.ts) · [插件安装与 Git 树测试](../../../../apps/agent-server/test/plugin-source-sync.test.ts) · [Git 测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) |

**相关主题**　[市场来源与 Git 凭据](../repositories/README.md) · [市场卡片与技能代号](../market/README.md) · [个人与项目安装](../installations/README.md)
