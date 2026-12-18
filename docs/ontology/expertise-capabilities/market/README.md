# 技能与插件市场的上架、代号与卡片管理

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 配置来源、查看市场卡片、安装外部技能或插件 | `MarketSource`、`MarketItem`、`SkillInstallation`、`PluginInstallation` | [技能代号按市场来源唯一](#市场卡片与技能代号)，外部安装固定本地 Git 提交。 |

## 市场卡片与技能代号

[官方发布任务](../packages/README.md#官方发布任务)在最终确认事务中切换卡片。任务已受理或市场 Git 分支有新提交时，原卡片的发布引用仍然有效。普通市场读取已确认的发布记录。

| 对象 | 代号的唯一范围 |
| --- | --- |
| 「我的技能」托管作品 | 同一作者名下 `managed_packages.package_code` 在技能类型内唯一，归档仍占用代号。不同作者可用同一代号。 |
| 市场技能卡片 | 每个来源内 `market_items.skill_code` 唯一。草稿、上架和下架都占用代号，跨来源可重复。来源、类型和仓库路径仍须唯一。 |
| 个人或项目安装 | 每个账号、每个项目分别按安装记录的 `(package_kind, package_code)` 判重。 |
| [系统安装](../installations/README.md#系统安装技能) | 全平台按类型和代号只保留一个系统版本，允许个人和项目另选版本。 |

托管技能 API 仍以代号作为 `id`，版本和发布中的 `package_id` 引用 `managed_packages.id`。官方技能卡片的 `(kind, skill_id, skill_code)` 和托管安装的 `(package_kind, package_id, package_code)` 都引用作品的类型、主键和代号。官方卡片下架后仍占用代号，其他作者的同代号技能不能发布到同一来源。

对尚未由同步接管的外部技能卡片，新增、修改来源、路径或 Git 引用及提交上架时，服务端匿名读取上游 `SKILL.md`，从 `name` 提取代号。来源分支、指定分支和标签均先解析到对应提交，避免同名标签和分支混用。批量导入按目录快照校验代号。停用官方技能来源后，统一市场和托管市场均隐藏该来源的卡片并阻止新安装。作者仍可查阅发布记录。市场和后台均支持按代号搜索。

HTTP 接口遇到同来源路径冲突返回 `MARKET_ITEM_CONFLICT`，不同路径的技能代号冲突返回 `MARKET_SKILL_CODE_CONFLICT`。

## 市场卡片与插件代号

插件与技能分别判重。官方插件卡片以 `(kind, plugin_id, plugin_code)` 引用 `managed_packages` 中的插件，以 `request_id` 定位该插件的当前发布。插件上架、下架和重新上架沿用原卡片。外部插件按仓库目录或清单路径读取 `.codex-plugin/plugin.json` 的 `name`。手工录入、变更来源或引用、提交上架时复核代号。同一来源内的 `plugin_code` 唯一，冲突返回 `MARKET_PLUGIN_CODE_CONFLICT`。只有技能卡片填写 `skill_code`。

成员通过 `GET /market/plugins` 查询可见的官方及外部插件，两类卡片一起筛选、排序和翻页。管理后台只允许平台管理员从插件入口维护插件仓库卡片。删除操作和技能采用相同的状态、已安装版本及待处理任务检查，在共享安装表和 Git 任务表中按 `package_kind` 检查引用。[系统安装插件](../installations/README.md#系统安装插件)按安装元数据的 `itemId` 计入安装数量，同代号其他来源的安装不会阻止删除。旧链接卡片可能没有插件代号。

普通市场只展示来源已启用且卡片已上架的项目。来源停用后，市场旧链接、下载、新装和更新均不可用。管理员仍可查看和管理卡片，按版本[预览已同步文件](../sync/README.md#能力目录)。市场来源、卡片、安装列表等查询在发送结果前复核会话，平台后台入口同时复核管理员资格。

### 导入插件目录快照

`npm run market:seed-plugins -- <插件快照.json>` 按当前存储配置打开目标库，使用本地 JSON 文件补齐外部插件市场卡片。PGlite 要求目标库已初始化且未被服务占用。参见[快照示例和执行方式](../../../development/本地开发.md#从本地快照导入插件市场卡片)。文件上限 4 MiB，包含一个 `source` 和 1 至 256 个 `items`。来源填写 `sourceCode`、`name`、`gitProvider`、`repoUrl` 和 `defaultBranch`，可选 `pluginsRoot`。每项填写仓库相对目录 `path`、取自插件清单的 `name` 和 `description`，可选 `title` 和 `authorName`。路径须含已配置的扫描根目录。快照内的代号和目录不得重复，目录不得相互嵌套。

脚本校验仓库地址和快照，不访问上游。按来源编码复用配置相符的仓库来源或新建启用的插件来源。来源有活动同步任务时拒绝导入。按排除名单跳过代号，保留同代号同目录卡片的原有内容和状态，代号或目录冲突时整批回滚。目录检查覆盖同批和已入库卡片，清单文件按所属目录比较，禁止父子目录重叠。新卡片以系统身份上架，尚无内部版本，市场保留仓库链接并提示「等待管理员同步」。管理员[同步来源](../sync/README.md#外部插件同步与版本)并取得有效版本后才能安装。

## 外部卡片的并发校验

`/admin/skills`、`/admin/plugins` 和 `/market/admin` 共用修改规则。缺少必填的校验值返回 `400 INVALID_INPUT`。管理员保存时须带上打开卡片时取得的校验值。遇到 `MARKET_ITEM_CHANGED` 时，先重新读取卡片再确认操作。

| 操作 | 所见信息 |
| --- | --- |
| 编辑、上架 | `PATCH` 的 `expectedRevision` 取自卡片的 `revision`。服务端以卡片主键、更新时间、展示字段、路径、代号、同步状态、内部版本、提交等计算 SHA-256 摘要，编辑说明、分类等信息也会改变修订。手工卡片沿用来源默认分支时，修订还包含实际分支。管理员切换默认分支后，旧页面需重新读取卡片才能编辑或上架。修订和内部版本号分别校验。编辑只提交有变化的字段，上架另传 `status=published`。 |
| 下架 | `PATCH` 提交 `status=unlisted`。`expected` 必须包含原卡片的来源、技能或插件代号、标题、已上架状态、路径、路径类型、Git 引用及其类型、`expectedVersion`。 |
| 删除 | 仅两种平台后台支持 `DELETE`，直接提交同一组所见字段，状态为草稿或已下架。下架与删除都须提交 `expectedVersion`，同步卡片填所见内部版本，手工卡片填 `null`。 |

新建、变更位置或上架时，同一来源按作品目录核对占用者。目录与指向该目录入口文件的路径算同一位置，文件原路径也保留占用。旧冲突卡片仍可下架或移到空闲目录。新建并直接上架、编辑后上架都核对来源排除名单。已排除的代号需先解除排除才能上架。同步管理的卡片不能手工调整来源、路径或引用。[实现与测试](#实现证据)

## 删除外部技能卡片

平台管理员删除外部技能草稿或已下架卡片前，须核对所见字段，确认来源没有排队或运行中的同步任务，卡片没有个人、项目、系统安装或待处理 Git 任务。系统安装按安装元数据的 `itemId` 计入安装数量，同代号其他来源的安装不阻止当前卡片删除。删除同步管理的卡片时，默认把该来源下的技能代号加入排除名单，避免下次同步重新导入。同步卡片删除后，下一次成功同步才从本地来源分支清理对应目录。上游文件和本地 Git 历史保留。官方卡片由作者管理发布，禁止通过后台删除。[后台删除证据](#实现证据)

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 统一市场目录 | `GET /market/sources`、`GET /market/items[/{id}]`、`GET /market/skills`、`GET /market/plugins`。技能和插件卡片均支持按代号搜索，普通结果受启用和发布状态限制。 | `ReadMarketDirectory`、`ListSkillMarketCatalog` | [EMarketApi、EMarketQuery](#实现证据) |
| 市场来源和卡片后台 | `/admin/skills`、`/admin/plugins` 或 `/market/admin` 下的 `/sources` 与 `/items` 读写入口。技能和插件后台使用平台管理员权限并限制对应类型，通用入口使用市场管理员名单。这些入口均将官方来源作为只读记录。来源名称按保存值在平台内判重，区分大小写。 | `ReadMarketDirectory`、`ManageMarketSource`、`ManageMarketItem` | [EMarketApi、EMarketQuery、EMarketModel](#实现证据) |
| [外部卡片编辑和上架](#外部卡片的并发校验) | 技能、插件和通用市场管理入口均要求 `expectedRevision`，变更前复核卡片修订和上架资格。 | `ManageMarketItem`、`WriteMarketItem` | [EMarketApi、EMarketQuery](#实现证据) |
| 市场插件列表 | `GET /admin/plugins/items?page=…` 分页查询外部插件，附带含系统安装的 `installationCount` 和删除限制 `deletionBlocker`。 | `ReadMarketDirectory` | [EMarketPlugin、EMarketQuery](#实现证据) |
| 下架外部插件卡片 | 对勾选的已上架项逐条调用 `PATCH /admin/plugins/items/{id}`，将 `status` 设为 `unlisted`，通过 `expected` 核对所见 `pluginCode`、来源、标题、上架状态、路径、Git 引用和 `expectedVersion`。下架保留已有安装。 | `ManageMarketItem`、`WriteMarketItem` | [EMarketApi、EMarketQuery](#实现证据) |
| 删除外部插件卡片 | `DELETE /admin/plugins/items/{id}` 核对 `pluginCode` 及所见来源、标题、状态、路径和 Git 引用。必须提交 `expectedVersion` 核对内部版本，手工卡片传 `null`。同步管理的卡片删除时默认排除该代号。 | `DeleteRepositorySkillCard`、`RemoveRepositorySkillCard` | [EMarketPlugin](#实现证据) |
| 外部插件安装 | `GET /market/plugin-installations` 查询个人或项目，返回插件代号 `pluginCode`，项目安装带 `projectName`。与外部技能共用 `/market/items/{id}/installation`、`/refresh`、`/sources` 和 `/download`，按卡片类型筛选安装记录。外部插件从本地裸仓读取固定版本，安装写入官方插件仓库。安装和更新提供 `expectedVersion` 时复核页面所见版本，卸载提供 `expectedCommit` 时复核所见提交。 | [安装与更新](../installations/README.md) | [EMarketPlugin](#实现证据) |
| 市场技能列表 | 平台管理员通过 `GET /admin/skills/items?page=…` 分页查询仓库技能。每条附带含系统安装在内的安装数量 `installationCount` 和删除限制 `deletionBlocker`，按已上架、来源同步中、仍有安装、待处理 Git 任务依次判断。普通市场不返回这些信息。 | `ReadMarketDirectory` | [EMarketSkillDelete、EMarketQuery](#实现证据) |
| 下架外部技能卡片 | 市场技能列表对勾选的已上架项逐条调用 `PATCH /admin/skills/items/{id}`，将 `status` 设为 `unlisted`，并通过 `expected` 核对所见来源、代号、标题、状态、路径、Git 引用和内部版本。所见字段变化时返回 `MARKET_ITEM_CHANGED`。手动下架保留首次发布时间和已有安装，后续来源同步保留手动下架状态。 | `ManageMarketItem`、`WriteMarketItem` | [EMarketApi、EMarketQuery](#实现证据) |
| 删除外部技能卡片 | 平台管理员通过 `DELETE /admin/skills/items/{id}` 以正整数主键删除。请求体提交所见 `sourceCode`、`skillCode`、`title`、`status`、`repoPath`、`repoPathType`、`repoRef`、`repoRefType`。必须提交 `expectedVersion`，同步卡片为所见内部版本，手工卡片为 `null`。仅限无安装和待处理任务的草稿或已下架卡片。同步管理的卡片删除时默认加入来源排除名单，下一次成功同步清理内部目录并保留历史。 | `DeleteRepositorySkillCard`、`RemoveRepositorySkillCard` | [EMarketSkillDelete](#实现证据) |
| 市场技能代号校验 | 官方卡片取作品 `package_code`，外部来源同步以 `SKILL.md` 的规范化 `name` 确定代号。同一来源内按技能代号与目录分别判重，手动下架仍占用代号。 | `ResolveMarketSkillCode`、`OneSkillCodePerMarketSource` | [EMarketSkillCode、EMarketModel](#实现证据) · [EMarketDiscovery](../sync/README.md#实现证据) |
| 批量导入 OpenAI Skills | `npm run market:seed-openai`。从仓库内的目录快照校验技能代号、查找或创建仓库来源，补齐缺失的市场卡片，`skipped` 列出跳过的重复目录。 | `ImportOpenAiSkillCards`、`OneSkillCodePerMarketSource` | [EMarketSkillSeed](#实现证据) |
| [批量导入插件目录快照](#导入插件目录快照) | `npm run market:seed-plugins -- <插件快照.json>`。返回 `sourceCode`、新增数量 `inserted`、已有数量 `existing`，`skipped` 列出排除的代号和路径。 | `ImportPluginCards`、`OneSkillCodePerMarketSource` | [EMarketPluginSeed](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EMarketPlugin | 官方和外部插件统一查询、来源代号校验、后台下架、删除、系统安装引用保护及固定版本读取 | [卡片引用检查](../../../../apps/agent-server/src/adapters/persistence/market-card-references.ts) · [系统安装计数与删除限制](../../../../apps/agent-server/test/market-sync.test.ts) · [市场查询和写入](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [外部安装](../../../../apps/agent-server/src/adapters/persistence/repository-skill-installations.ts) · [安装与分页验证](../../../../apps/agent-server/test/market-http.test.ts) · [类型与权限校验](../../../../apps/agent-server/test/auth-http.test.ts) · [作品共享模型](../../../../apps/agent-server/schema/model/managed-packages.json) |
| EMarketModel | 市场来源、卡片、内部版本和安装记录 | [市场共享模型](../../../../apps/agent-server/schema/model/market.json) · [安装模型](../../../../apps/agent-server/schema/model/managed-packages.json) |
| EMarketApi | 市场和后台查询在响应前复核身份。外部技能及插件的编辑、上架、下架和删除逐项核对请求。 | [查询完成后撤销访问测试](../../../../apps/agent-server/test/market-read-session.test.ts) · [卡片修订、上架与排除测试](../../../../apps/agent-server/test/market-http.test.ts) · [市场 HTTP 路由](../../../../apps/agent-server/src/transport/http/market.ts) · [API 管理边界](../../../../apps/agent-server/src/transport/http/api.ts) · [市场协议](../../../../packages/protocol/src/market.ts) |
| EMarketQuery | 来源与能力类型过滤、普通和后台可见性、两类来源的卡片数量与删除限制，官方来源固定禁止删除，仓库来源在删除时重新核对同步任务、卡片和本地历史 | [市场仓储](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [批量下架](../../../../apps/web/src/features/plugins/market-skill-batch.ts) · [后台操作测试](../../../../tests/e2e/admin.spec.ts) · [官方来源删除接口测试](../../../../apps/agent-server/test/auth-http.test.ts) · [来源选择和绑定保护测试](../../../../apps/agent-server/test/managed-market-source.test.ts) · [来源状态与历史保护](../../../../apps/agent-server/test/market-sync.test.ts) · [后台卡片计数与删除限制](../../../../apps/agent-server/test/market-sync-http.test.ts) |
| EMarketSkillDelete | 平台管理员按当前卡片主键与确认字段删除外部技能卡片，校验个人、项目、系统安装、旧标识和 Git 任务，保留同步历史并处理来源排除名单 | [后台入口](../../../../apps/agent-server/src/transport/http/market.ts) · [仓储接口](../../../../apps/agent-server/src/modules/marketplace/marketplace-repository.ts) · [分页查询与删除事务](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [安装和任务核对](../../../../apps/agent-server/src/adapters/persistence/market-card-references.ts) · [批量查询测试](../../../../apps/agent-server/test/market-card-references.test.ts) · [分页权限及确认字段](../../../../apps/agent-server/test/auth-http.test.ts) · [后台接口测试](../../../../apps/agent-server/test/market-http.test.ts) · [删除确认用例](../../../../tests/e2e/admin.spec.ts) |
| EMarketSkillCode | 市场代号在来源内唯一，官方发布与外部卡片分别确定代号，同步时核对目录和代号，安装使用已发布的内部版本 | [市场模型](../../../../apps/agent-server/schema/model/market.json) · [官方发布](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [外部卡片](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [读取代号](../../../../apps/agent-server/src/modules/marketplace/repository-skill-files.ts) · [文件校验](../../../../apps/agent-server/src/modules/managed-skills/validate-source.ts) · [外部读取测试](../../../../apps/agent-server/test/repository-skill-code.test.ts) · [安装与刷新](../../../../apps/agent-server/src/adapters/persistence/repository-skill-installations.ts) · [市场接口测试](../../../../apps/agent-server/test/market-http.test.ts) |
| EMarketPluginSeed | 校验本地目录快照，按来源、插件代号和目录补齐缺失卡片，跳过排除项并保护已有记录。 | [插件命令](../../../../scripts/seed-plugins.mjs) · [存储配置](../../../../scripts/seed-market.mjs) · [校验与导入](../../../../apps/agent-server/src/adapters/persistence/seed-plugins.ts) · [导入测试](../../../../apps/agent-server/test/seed-plugins.test.ts) |
| EMarketSkillSeed | 从项目随附的目录快照批量校验并导入 OpenAI Skills 市场卡片 | [命令入口](../../../../scripts/seed-openai-skills.mjs) · [快照和卡片写入](../../../../apps/agent-server/src/adapters/persistence/seed-openai-skills.ts) · [重复导入和回滚测试](../../../../apps/agent-server/test/seed-openai-skills.test.ts) · [内置目录快照](../../../../apps/agent-server/schema/model/openai-skills-catalog.json) |

**相关主题**　[技能与插件开发](../packages/README.md) · [外部技能同步与版本](../sync/README.md) · [个人与项目安装](../installations/README.md)
