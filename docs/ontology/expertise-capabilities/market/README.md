# 技能市场的上架、代号与卡片管理

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 配置来源、查看市场卡片、安装外部技能 | `MarketSource`、`MarketItem`、`SkillInstallation` | [技能代号按市场来源唯一](#市场卡片与技能代号)，安装固定内部 Git 提交。 |

## 市场卡片与技能代号

| 对象 | 代号的唯一范围 |
| --- | --- |
| 「我的技能」托管作品 | 同一作者名下 `managed_skills.skill_code` 唯一，归档仍占用代号。不同作者可用同一代号。 |
| 市场技能卡片 | 每个来源内 `market_items.skill_code` 唯一。草稿、上架和下架都占用代号，跨来源可重复。来源、类型和仓库路径仍须唯一。 |
| 个人或项目安装 | 每个账号、每个项目分别按 `managed_skill_installations.skill_code` 唯一，系统预装独立。 |

托管技能 API 仍以代号作为 `id`，版本和发布中的 `skill_id` 引用永久数值主键 `managed_skills.id`。官方卡片和托管安装通过 `(skill_id, skill_code)` 同时核对作品主键和代号。官方卡片下架后仍占用代号，其他作者的同代号技能不能发布到同一来源。

对尚未由同步接管的外部技能卡片，新增、修改来源、路径或 Git 引用及提交上架时，服务端匿名读取上游 `SKILL.md`，从 `name` 提取代号。默认分支、指定分支和标签均先解析到对应提交，避免同名标签和分支混用。批量导入按目录快照校验代号。插件卡片的代号为空。停用官方技能来源后，统一市场和托管市场均隐藏该来源的卡片并阻止新安装。作者仍可查阅发布记录。市场和后台均支持按代号搜索。

HTTP 接口遇到同来源路径冲突返回 `MARKET_ITEM_CONFLICT`，不同路径的技能代号冲突返回 `MARKET_SKILL_CODE_CONFLICT`。

## 删除外部技能卡片

平台管理员删除外部技能草稿或已下架卡片前，须核对所见字段，确认该卡片没有个人、项目安装或待处理 Git 任务。删除同步管理的卡片时，默认把该来源下的技能代号加入排除名单，避免下次同步重新导入。同步卡片删除后，下一次成功同步才从内部来源分支清理对应目录。上游文件和内部 Git 历史保留。此入口不适用于官方卡片或插件。[后台删除证据](#实现证据)

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 统一市场目录 | `GET /market/sources`、`GET /market/items[/{id}]`、`GET /market/skills`。技能卡片支持按代号搜索，普通结果受启用和发布状态限制。 | `ReadMarketDirectory`、`ListSkillMarketCatalog` | [EMarketApi、EMarketQuery](#实现证据) |
| 市场来源和卡片后台 | `/admin/skills` 或 `/market/admin` 下的 `/sources` 与 `/items` 读写入口。技能后台使用平台管理员权限并限制技能类，通用入口使用市场管理员名单。这两个入口均将官方来源作为只读记录。来源名称按保存值在平台内判重，区分大小写。 | `ReadMarketDirectory`、`ManageMarketSource`、`ManageMarketItem` | [EMarketApi、EMarketQuery、EMarketModel](#实现证据) |
| 删除外部技能卡片 | 平台管理员通过 `DELETE /admin/skills/items/{id}` 以正整数主键删除。请求体提交所见 `sourceCode`、`skillCode`、`title`、`status`、`repoPath`、`repoPathType`、`repoRef`、`repoRefType`。仅限无安装和待处理任务的草稿或已下架卡片。同步管理的卡片删除时默认加入来源排除名单，下一次成功同步清理内部目录并保留历史。 | `DeleteRepositorySkillCard`、`RemoveRepositorySkillCard` | [EMarketSkillDelete](#实现证据) |
| 市场技能代号校验 | 官方卡片取作品 `skill_code`，外部来源同步以 `SKILL.md` 的规范化 `name` 确定代号。同一来源内按技能代号与目录分别判重，手动下架仍占用代号。 | `ResolveMarketSkillCode`、`OneSkillCodePerMarketSource` | [EMarketSkillCode、EMarketModel](#实现证据) · [EMarketDiscovery](../sync/README.md#实现证据) |
| 批量导入 OpenAI Skills | `npm run market:seed-openai`。从仓库内的目录快照校验技能代号、查找或创建仓库来源，补齐缺失的市场卡片，`skipped` 列出跳过的重复目录。 | `ImportOpenAiSkillCards`、`OneSkillCodePerMarketSource` | [EMarketSkillSeed](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EMarketModel | 市场来源、卡片、内部版本和安装记录 | [市场共享模型](../../../../apps/agent-server/schema/model/market.json) · [安装模型](../../../../apps/agent-server/schema/model/managed-skills.json) |
| EMarketApi | 市场查询与后台管理入口，外部技能安装、刷新和卸载路径 | [市场 HTTP 路由](../../../../apps/agent-server/src/transport/http/market.ts) · [API 管理边界](../../../../apps/agent-server/src/transport/http/api.ts) · [市场协议](../../../../packages/protocol/src/market.ts) |
| EMarketQuery | 来源与能力类型过滤、普通和后台可见性、后台维护官方来源，核对卡片、托管作品、非系统技能安装和待处理任务，保护仓库绑定及卡片目录 | [市场仓储](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [来源选择和绑定保护测试](../../../../apps/agent-server/test/managed-market-source.test.ts) |
| EMarketSkillDelete | 平台管理员按当前卡片主键与确认字段删除外部技能卡片，校验安装、旧标识和 Git 任务，保留同步历史并处理来源排除名单 | [后台入口](../../../../apps/agent-server/src/transport/http/market.ts) · [仓储接口](../../../../apps/agent-server/src/modules/marketplace/marketplace-repository.ts) · [删除事务](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [后台接口测试](../../../../apps/agent-server/test/market-http.test.ts) · [删除确认用例](../../../../tests/e2e/admin.spec.ts) |
| EMarketSkillCode | 市场代号在来源内唯一，官方发布与外部卡片分别确定代号，同步时核对目录和代号，安装使用已发布的内部版本 | [市场模型](../../../../apps/agent-server/schema/model/market.json) · [官方发布](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [外部卡片](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [读取代号](../../../../apps/agent-server/src/modules/marketplace/repository-skill-files.ts) · [文件校验](../../../../apps/agent-server/src/modules/managed-skills/validate-source.ts) · [外部读取测试](../../../../apps/agent-server/test/repository-skill-code.test.ts) · [安装与刷新](../../../../apps/agent-server/src/adapters/persistence/repository-skill-installations.ts) · [市场接口测试](../../../../apps/agent-server/test/market-http.test.ts) |
| EMarketSkillSeed | 从项目随附的目录快照批量校验并导入 OpenAI Skills 市场卡片 | [命令入口](../../../../scripts/seed-openai-skills.mjs) · [快照和卡片写入](../../../../apps/agent-server/src/adapters/persistence/seed-openai-skills.ts) · [重复导入和回滚测试](../../../../apps/agent-server/test/seed-openai-skills.test.ts) · [内置目录快照](../../../../apps/agent-server/schema/model/openai-skills-catalog.json) |

**相关主题**　[技能与插件开发](../packages/README.md) · [外部技能同步与版本](../sync/README.md) · [个人与项目安装](../installations/README.md)
