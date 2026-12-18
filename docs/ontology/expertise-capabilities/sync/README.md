# 外部技能和插件的导入与更新

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 同步、强制同步、重试及按来源排除技能或插件 | `MarketSourceSyncTask`、`MarketSourceSyncDetail`、`MarketSourceItemExclusion` | [判断是否需要扫描](#同步预检查与强制同步)，按任务 ID [查看处理结果和版本变化](#能力目录)。 |

## 公开来源与市场可见性

仓库来源（`source_type = repository`）只需允许匿名读取。同步不依赖官方来源、Git 凭据或远端写权限。管理员可直接重试因缺少官方凭据而失败的 [OpenAI 来源](../repositories/README.md#openai-外部来源)任务。

| 操作 | 对来源和卡片的影响 |
| --- | --- |
| 同步、强制同步或重试 | 无论来源是否启用，平台管理员都可以发起。只更新同步状态和结果，保留来源开关。同步期间沿用原有版本，失败项保留此前有效版本。 |
| 启用来源 | 立即展示该来源下已上架的卡片。不会触发同步、恢复手动下架的卡片或更新安装。无已上架卡片时，市场没有可展示内容。 |
| 停用来源 | 普通用户无法访问该来源的市场卡片、预览或下载市场版本，也不能新装或更新。进行中的同步继续执行，已有安装仍按固定版本和当前权限使用。 |
| 后台核验 | 平台管理员可查看任务明细，并按来源、卡片和版本预览已同步的文件，包括停用来源和已下架卡片。 |

扫描 `github.com` 仓库时，接口限流或网络连接失败可触发 HTTPS 匿名浅拉取。服务端使用临时裸仓，不检出工作树。若尚未解析分支且有可比对的上游提交，先查询远端分支指向，提交相同即可跳过拉取。已解析的提交保持不变，按 Git 对象哈希校验文件。内容校验失败仍按原流程报错。

## 同步预检查与强制同步

技能和插件仓库共用以下规则。同一来源没有活动任务时，发起同步会新建任务记录。已有排队或运行中的任务时，直接返回该任务，不改变其执行方式。

| 条件 | 处理 |
| --- | --- |
| 同一来源最近一次任务成功，本地基准提交一致且已有提交可验证，扫描配置、排除名单和卡片与上次成功后一致，分支仍指向同一上游提交 | 记录「无变化」，跳过目录扫描、版本写入和卡片发布。 |
| 首次同步、没有可用的比对记录、上次失败或部分成功、上游提交不同，或本地同步条件变化 | 完整扫描。即使上游提交相同，修改扫描根目录或移出排除名单后也会重新处理。 |
| 选择「强制同步」或重试失败、部分成功的任务 | 完整扫描并按内容摘要比较。内容相同仍保留原版本，手动下架及排除规则继续生效。 |
| 已记录的本地提交无法访问，或无法确定上游提交 | 报告异常，保留既有版本。强制同步也要核验[本地历史](#本地版本与历史恢复)。 |

服务端按来源主键查紧邻的上一次任务，不跨过失败或部分成功记录。成功发布后，任务快照 `config_snapshot.syncInputHash` 保存市场类型、Git 平台、仓库地址、分支、扫描根目录、排除代号及卡片信息的摘要。旧记录缺少摘要时先完整扫描一次。排除名单中的代号被未同步手工卡片复用时，旧摘要不再匹配。下一次普通同步完整扫描并清理遗留目录，成功后恢复常规预检查。单独修改来源名称、排序或启停状态不会要求重新扫描。旧任务恢复时，仅当计划包含本次草稿清理并且发布成功，才记录清理后的新摘要。否则，下次普通同步仍会补扫。

「无变化」任务返回 `status=success` 和 `noChanges=true`，刷新来源最近同步时间，保留上游和本地提交。处理数量为 0，也没有逐项明细。完整扫描后的「未变化」按作品计入 `unchangedCount`，可在明细中查看。两种情况都不会因此增加作品版本。

## 本地版本与历史恢复

服务端按数据库确定根目录，将技能和插件分别写入其中的 `skills.git` 和 `plugins.git`。按需创建目录，检查目录归服务账号所有、组和其他用户无访问权限，并验证裸仓。

| 数据库 | 公开市场快照根目录 |
| --- | --- |
| PGlite、PostgreSQL、MySQL | `<数据目录>.market-git`。各库分别配置 `AGENT_DATA_DIR`。 |
| SQLite 文件库 | `<数据目录>.market-git.sqlite-<数据库绝对路径的 SHA-256>`。移动数据库时同步迁移快照。 |
| SQLite 内存库 | 每次启动独立使用 `<数据目录>.market-git.memory-<UUID>` 临时目录。 |

同库多实例须共享同一持久化存储，备份与恢复应包含数据库和两个裸仓。已有远端历史的部署须在切换前导入并核验仍被引用的提交。参见[公开市场快照的备份与恢复](../../../development/本地开发.md#公开市场快照的备份与恢复)。

来源已有 `last_market_commit` 时，执行和恢复任务都先核对该提交能否从本地来源分支访问。历史缺失时记录 `MARKET_HISTORY_UNAVAILABLE` 对应的提示，保留现有卡片、版本和安装。恢复原仓库后再重试，缺失版本不得用最新文件替代。

## 外部插件同步与版本

在「系统配置 → 市场来源配置」选择外部插件来源，点击「同步 → 开始同步」。来源表单的 `pluginsRoot` 指定扫描根目录，可填 `plugins` 或留空。接口的任务和排除记录沿用 `skillsRoot` 和 `skillCode` 字段，分别表示本次扫描根目录和该来源下的作品代号。

- 以最外层 `.codex-plugin/plugin.json` 定位整包，按清单的 `name` 匹配来源内的 `plugin_code`。允许仓库根目录就是一个插件。包内技能、资源和嵌套测试样本保留在整包中。技能来源扫描遇到插件根会跳过其中的技能。
- 同步手动创建的卡片时，先把清单文件路径换算为包目录。例如 `example/.codex-plugin/plugin.json` 与目录 `example` 指向同一个插件。来源、代号和目录都一致时，沿用原卡片主键。
- 清单版本写入 `upstream_version`，平台版本以完整目录内容为准。同一清单版本修改资源仍会增加平台版本。兼容性判断同时检查清单、配置和实际目录。仅含组件的插件也能安装。空模板、配置无效或技能不完整时，明细记录原因。安装前另行核验文件、技能及其引用，不自动加载外部连接。
- [系统安装插件](../installations/README.md#系统安装插件)从与卡片、内部版本、提交和内容摘要匹配的最近一条成功同步明细（排除自动下架明细） `after_metadata` 读取 `packageVersion`、`packageDigest` 和 `pluginSkills`。旧明细缺少这些信息时，可强制同步重新校验并写入明细。
- 扫描上限为 256 个插件、16384 个目录与文件条目、64 MiB 读取内容。单包最多 1024 个目录与文件条目、8 MiB，单个文件最多 1 MiB。清单无效或单包超限在明细中标记，暂停自动下架。大型 GitHub 插件目录可用固定提交的压缩包缓存，逐文件按 Git 树校验摘要。`github.com` 插件扫描限时 180 秒，其他来源限时 60 秒。
- 写入本地插件裸仓的 `external/<来源代号>` 分支，目录为 `plugins/<安全代号>/`。与技能共用下述任务、重试、比对、异常下架保护、排除和读取机制。参见[实现证据](#实现证据)。

## 外部技能同步与版本

平台管理员在「系统配置 → 市场来源配置」选择外部技能来源，点击「同步 → 开始同步」。[来源配置与凭据](../repositories/README.md) · [后台操作](../../product-interaction/admin-pages.md)

`skillsRoot` 仅用于外部技能来源，留空时从仓库地址指向的目录扫描。`mine` 保留给作者安装，不可用作来源代号。同步从配置的分支解析一个上游提交，需要扫描时以该 SHA 为准匿名读取技能根目录下的 `SKILL.md` 及配套文件。

管理员可查看任务状态和扫描明细。重试失败或部分成功的任务会创建关联原任务的新记录。

| 情况 | 处理 |
| --- | --- |
| 扫描范围 | 网络读取限时 60 秒，最多 256 个技能、8192 个目录与文件条目、64 MiB 内容。相互嵌套的技能目录会记录冲突，管理员可缩小根目录范围后重试。 |
| 首次同步 | 从 `SKILL.md` 的 `name` 确定代号。成功写入本地 Git 后建立 v1，自动上架。来源停用时仅后台可见。 |
| 同一代号再次同步 | 按完整目录内容的 SHA-256 判断是否增加版本。上游其他文件变化不会增加该技能的版本。保留管理员的展示覆盖和手动下架状态。 |
| 代号重复或目录变动产生冲突 | 将目录与入口文件归到同一作品目录，逐个核对同一来源的所有占用者。入口文件原路径同样保留占用。任一其他卡片占用时，逐项记录冲突并保留原卡片。已同步技能在代号不变时可移动到空闲路径，单独移动不增加版本。 |
| 上游移除 | 正常完整扫描中自动下架，重新出现时可恢复。扫描结果为空、解析失败或一次缺失至少 5 项且达到可自动下架的已发布卡片数一半时，暂停自动下架。 |
| 排除名单 | 按来源和作品代号跳过，已发布的卡片同时下架。已删除的同步卡片在下次成功同步时清理本地分支中的旧目录，保留 Git 历史。同代号的未同步草稿不占用该内部目录。移出名单后可在后续同步中再次处理。 |

上游提交用于预检查和追溯，作品升版由内容摘要决定。平台在本地技能裸仓的 `external/<来源代号>` 分支，按 `skills/<安全技能代号>/` 存放源文件。一次任务的文件变更合并提交，卡片以 `version_number` 和 `market_commit` 标识最新内部版本。没有文件变化时复用基准提交。

执行期间持续续租。若本地 Git 写入结果不明，服务用原任务的计划和提交回执核对，延迟复查后再判定写入是否失败。任务执行和恢复均核对来源配置及基准提交，期间允许单独切换来源的 `enabled`。旧任务停在 `writing_git` 且没有回执时，若重新扫描与原计划不符，下一轮只核对原任务的回执。收到迟到回执后继续发布，仍无回执则结束为失败并释放来源。恢复旧的 `publishing` 计划时，确认 Git 回执后再次检查作品目录。冲突项记录 `MARKET_SYNC_CONFLICT`，保留原卡片及已确认的 Git 提交，其他项继续发布。

用户可查看或下载已启用来源中当前上架版本的文件。服务在读取 Git 文件后再次核对卡片及固定提交，发送响应前复核会话。后台预览另行复核管理员权限。可选参数 `version` 用于核对所见版本，版本不一致时需刷新卡片。首次安装和主动更新使用当前上架的最新同步版本。同一位置重复安装同一卡片沿用原固定版本。同步本身不升级任何安装。个人与项目安装记录以 `repository_item_id`、`version_number` 和本地 `source_commit` 固定卡片及版本，`installation_metadata` 保存已安装时的展示信息。外部技能和插件的安装目录分别写入[对应官方仓库](../installations/README.md#仓库选择与来源停用)。已安装详情和下载从本地 Git 的固定提交读取，无需访问上游。外部插件返回前核对安装快照的内容摘要和已保存的整包摘要。数据库仅保存版本引用和元数据。[动作与接口](#能力目录) · [同步与安装证据](#实现证据)

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 来源同步、强制同步与重试 | 平台管理员通过 `POST /admin/market/sources/{code}/sync-tasks` 创建任务，默认先检查是否需要扫描，提交 `{"force":true}` 可强制完整扫描。停用来源同样适用，返回 HTTP 202。已有活动任务时返回该任务。失败或部分成功可通过 `POST /admin/market/sources/{code}/sync-tasks/{id}/retry` 另建任务，重试接口不接受 `force`。 | `QueueMarketSourceSync`、`EnqueueSourceSync`、`ManageExternalSourceSync` | [EMarketSync、EMarketSyncModel](#实现证据) |
| 同步执行与版本 | `MarketSourceSync.run` 轮询，`MarketSourceSync.process` 领取并续租任务，结果不明时凭原任务回执恢复。按[预检查规则](#同步预检查与强制同步)决定是否扫描。需要扫描时固定一个上游 SHA，比较目录摘要并向对应本地裸仓的 `external/<来源代号>` 写入，发布卡片、内部版本和明细。 | `ExecuteMarketSourceSync`、`CheckMarketSyncBaseline`、`DiscoverExternalSkills`、`CompareExternalSkills`、`PublishExternalSkills`、`PreserveSyncedVersions` | [EMarketDiscovery、EMarketSyncGit、EMarketSync](#实现证据) |
| 同步记录 | `GET /admin/market/sources/{code}/sync-tasks` 支持 `status`、`operator`、`from`、`to`、`page` 和 `limit`，返回 `items` 和 `total`。`GET /admin/market/sources/{code}/sync-tasks/{id}` 查看任务与逐项明细。任务可选字段 `force` 表示强制同步，`noChanges` 表示预检查后无需扫描。 | `ReadSourceSyncRecords` | [EMarketSync、EMarketSyncModel](#实现证据) |
| 来源排除名单 | `GET /admin/market/sources/{code}/exclusions` 查询。向同一路径 `POST` 提交 `skillCode` 和可选 `reason`（最多 500 字符），排除并下架。`DELETE /admin/market/sources/{code}/exclusions?skillCode=...` 恢复下次同步资格，另支持 `/exclusions/{skillCode}` 路径形式。 | `ManageMarketExclusions`、`SetSourceExclusion` | [EMarketSync](#实现证据) |
| 管理员预览 | 平台管理员通过 `GET /admin/market/sources/{sourceCode}/items/{itemId}/sources?version={version}` 预览同来源已同步卡片，`version` 必须是单个正整数，版本已变化时返回 HTTP 409。 | `ReadExternalMarketFiles` | [EMarketSync、EMarketSyncGit](#实现证据) |
| 外部市场源码和下载 | `GET /market/items/{id}/sources` 和 `GET /market/items/{id}/download` 从已启用来源的已上架卡片读取本地提交的源码和 ZIP。可选 `version` 核对页面所见版本，版本变化时刷新卡片。外部插件预览按安装规则检查整包，返回 `executable`。无法安装时保留源码并返回 `compatibilityReason` 错误码，例如包内技能仅有标题时返回 `SKILL_BODY_REQUIRED`。 | `ReadExternalMarketFiles` | [EMarketSync、EMarketSyncGit](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EMarketSync | 普通与强制同步排队、预检查、重试、历史过滤、名单、逐项发布和管理员预览权限 | [任务与排除接口](../../../../apps/agent-server/src/transport/http/market-sync.ts) · [启动](../../../../apps/agent-server/src/server.ts) · [执行与恢复](../../../../apps/agent-server/src/adapters/persistence/market-sync.ts) · [同步条件比对和无变化结果](../../../../apps/agent-server/src/adapters/persistence/market-sync-baseline.ts) · [HTTP 与 Git 集成测试](../../../../apps/agent-server/test/market-sync-http.test.ts) · [管理与记录](../../../../apps/agent-server/src/adapters/persistence/market-sync-records.ts) · [发布事务](../../../../apps/agent-server/src/adapters/persistence/market-sync-publish.ts) · [同步测试](../../../../apps/agent-server/test/market-sync.test.ts) |
| EMarketDiscovery | 解析分支提交，相同时可跳过扫描。需要扫描时固定上游提交，按清单确定插件边界，扫描技能或插件目录，处理冲突、排除、移除保护及版本变化 | [仓库发现](../../../../apps/agent-server/src/modules/marketplace/repository-skill-files.ts) · [匿名浅拉取](../../../../apps/agent-server/src/modules/marketplace/github-public-git.ts) · [匿名拉取测试](../../../../apps/agent-server/test/github-public-git.test.ts) · [GitHub 归档读取](../../../../apps/agent-server/src/modules/marketplace/github-skill-archive.ts) · [插件结构](../../../../packages/protocol/src/plugin-structure.ts) · [插件内容校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts) · [插件发现与镜像测试](../../../../apps/agent-server/test/plugin-source-sync.test.ts) · [技能元数据](../../../../apps/agent-server/src/modules/managed-skills/validate-source.ts) · [差异计算](../../../../apps/agent-server/src/modules/marketplace/source-sync-plan.ts) · [差异测试](../../../../apps/agent-server/test/source-sync-plan.test.ts) · [扫描测试](../../../../apps/agent-server/test/repository-skill-discovery.test.ts) |
| EMarketSyncModel | 同步任务、逐项结果与来源排除名单，任务历史与当前卡片解耦 | [共享模型](../../../../apps/agent-server/schema/model/market-source-sync.json) · [约束测试](../../../../apps/agent-server/schema/market-sync.test.mjs) · [同步协议](../../../../packages/protocol/src/market-sync.ts) |
| EMarketSyncGit | 本地裸仓按市场和来源隔离，按代号写入和读取固定版本 | [启动装配](../../../../apps/agent-server/src/main.ts) · [市场运行装配](../../../../apps/agent-server/src/market-runtime.ts) · [公开仓库定位](../../../../apps/agent-server/src/modules/marketplace/public-git.ts) · [公开来源运行测试](../../../../apps/agent-server/test/public-market-runtime.test.ts) · [分支提交与读取](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [插件整包校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts) · [预览响应协议](../../../../packages/protocol/src/managed-skills.ts) · [插件安装与 Git 树测试](../../../../apps/agent-server/test/plugin-source-sync.test.ts) · [Git 测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) |

**相关主题**　[市场来源与 Git 凭据](../repositories/README.md) · [市场卡片与技能代号](../market/README.md) · [个人与项目安装](../installations/README.md)
