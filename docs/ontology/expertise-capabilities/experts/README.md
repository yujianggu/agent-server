# 专家与回合

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 创建专家、配置指令、按业务分类归档 | `Expert`、`ExpertRevision`、`ExpertFolder` | 专家当前修订保存指令及绑定，业务分类在平台内唯一。 |
| 启用或停用专家、核对启停历史 | `Expert`、`ExpertAvailabilityEvent` | 状态实际变化时记录新状态、操作者和可选原因，停用递增可用性代次。 |
| 分享专家、浏览市场、安装专家 | `ExpertShare`、`ExpertListing`、`ExpertMarketDomain`、`ExpertMarketCategory`、`ExpertInstallation` | 分享使用当前修订。市场使用者取得已安装的修订，市场卡片按领域和市场分类分发。 |

## 执行与分发边界

- 新回合按会话默认专家或本轮覆盖项选择专家并核验权限。派发前再次检查专家可用性和实际能力，记录专家修订及能力的 ID、版本和摘要。重试使用原回合记录的引用进行校验。 [回合派发与证据](#实现证据)
- 专家可绑定部署目录提供的技能及纯技能插件。能力选择列表也读取本人账号和本人项目安装的托管插件、外部插件，同一绑定仅显示一次。仅含组件的安装不提供专家能力。混合插件只加载内置技能正文。托管插件用 `managed-plugin/<主键>/<代号>`，外部插件用 `repository-plugin/<卡片主键>` 标识。独立技能的安装与专家的技能绑定仍分别解析。
- 执行时使用调用人自己的安装，分享专家不会授予插件访问权。个人聊天只查账号可用的安装，项目聊天优先取当前项目的安装，未安装时可回退到个人。若同代号插件已换为其他作品或外部卡片，不会绕过当前安装使用低优先级的旧绑定。
- 读取 Git 后再次核对生效位置和安装版本。平台将来源、平台版本、提交、适用的项目主键、清单版本及整包摘要记入回合的插件引用。派发前和重试时核对实际引用，变化时拒绝派发。相同技能正文文件按摘要去重，保留各自的绑定记录。 [能力解析证据](#实现证据)
- 外部技能和插件同步到各自的本地裸仓，用户通过统一市场卡片安装固定版本。来源停用后，专家仍可按调用人的权限和生效安装读取外部插件的固定版本。 [公开仓库与版本证据](../sync/README.md#实现证据)

## 专家上架并被成员安装

所有者执行 `PublishExpert` 时，`SetExpertMarketPublication` 在校验启用状态、分类和当前修订后写入 `ExpertListing`，通过 `ExpertListingPinsRevision` 指向该修订。另一名成员执行 `ChangeExpertInstallation` 时，`SetExpertMarketInstallation` 创建 `ExpertInstallation`，通过 `ExpertInstallationPinsRevision` 固定安装时的修订。所有者发布新修订后，现有安装按 `SeparateInstallationFromListing` 保留各自固定的修订。 [动作和规则](ontology.yaml) · [源码证据](#实现证据)

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 专家列表、详情和能力选择 | `GET /experts`、`GET /experts/{id}`、`GET /experts/capabilities`。平台用户按内置、拥有、分享及安装范围浏览，详情仅向所有者返回完整指令。 | `ReadExpertDirectory`、`ResolveExpertAccess`、`ResolveExpertCapabilities` | [EExpertApi、EExpertAccess、EExpertCapability](#实现证据) |
| 新建、编辑和移除专家 | `POST /experts`，`PATCH` 或 `DELETE /experts/{id}`。有效平台用户可创建，已有自建专家由所有者管理。专家分类和配置修订可分别变化。 | `CreateExpert`、`EditExpertConfiguration`、`RemoveExpert` | [EExpertApi、EExpertWrites、EExpertCategories](#实现证据) |
| 分类和个人置顶 | `GET` 或 `POST /experts/folders`，`GET`、`PATCH` 或 `DELETE /experts/folders/{id}`，`PATCH /experts/{id}/pin`。分类按平台管理，置顶按当前用户保存。部分专家及分类读入口按需初始化默认分类。 | `ReadExpertFolders`、`CreateExpertFolder`、`EditExpertFolder`、`RemoveExpertFolder`、`SetExpertPin` | [EExpertApi、EExpertCategories、EExpertWrites](#实现证据) |
| 直接分享和市场分发 | `GET` 或 `PATCH /experts/{id}/shares`、`/experts/{id}/publication`，`PATCH /experts/{id}/publication/classification`。分享对指定的有效平台用户生效，上架固定修订，市场归类可单独改动。 | `InspectExpertDistribution`、`ShareExpert`、`PublishExpert`、`ClassifyExpertPublication` | [EExpertApi、EExpertDistribution、EExpertTaxonomy](#实现证据) |
| 市场查询和个人安装 | `GET /experts/market`、`GET /experts/market/{id}`、`GET /experts/market/taxonomy`，`PATCH /experts/{id}/installation`。市场列表保留已上架的停用专家及其可用状态，新安装要求专家启用。 | `ReadExpertMarket`、`ChangeExpertInstallation` | [EExpertApi、EExpertDistribution、EExpertTaxonomy](#实现证据) |
| 评估停用影响和修改可用性 | `GET /experts/{id}/disable-impact`、`PATCH /experts/{id}/availability`。实际改动写审计记录，停用代次参与派发前的核验。 | `InspectExpertDistribution`、`ChangeExpertAvailability`、`RequireExecutionCapabilityAccess` | [EExpertWrites、EExpertDistribution、EExpertTurn](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EExpertModel | 专家、修订、分类、分享、市场上架、安装及启停记录的字段与关系 | [目录共享模型](../../../../apps/agent-server/schema/model/catalog.json) |
| EExpertApi | 专家读写、分类、分享、发布、安装、停用入口及请求字段 | [专家 HTTP 路由](../../../../apps/agent-server/src/transport/http/experts.ts) · [共享协议](../../../../packages/protocol/src/experts.ts) |
| EExpertWrites | 创建时校验平台账号状态并固定首个修订，所有者修改配置时仅在内容变化时写入新修订，状态变化时写入启停记录，恢复启用时核验当前修订及已上架修订 | [专家写入](../../../../apps/agent-server/src/adapters/persistence/experts.ts) |
| EExpertCategories | 默认分类按平台初始化，分类名在平台内去重，删除分类先解除专家归类，旧分类名入参可映射或创建自定义分类 | [分类实现](../../../../apps/agent-server/src/adapters/persistence/expert-categories.ts) · [专家分类事务](../../../../apps/agent-server/src/adapters/persistence/experts.ts) |
| EExpertAccess | 可见专家按拥有、分享和安装解析，详情指令与绑定只向所有者返回 | [访问解析](../../../../apps/agent-server/src/adapters/persistence/expert-access.ts) · [专家读取](../../../../apps/agent-server/src/adapters/persistence/experts.ts) |
| EExpertDistribution | 直接分享核验接收成员，上架固定分发修订及分类，安装成员自行固定修订，停用影响可查询 | [专家分发](../../../../apps/agent-server/src/adapters/persistence/expert-distribution.ts) |
| EExpertTaxonomy | 专家市场领域与分类独立维护，发布时校验两级启用状态 | [市场分类解析](../../../../apps/agent-server/src/adapters/persistence/expert-market-classification.ts) |
| EExpertCapability | 部署目录审验能力文件和摘要，按调用人及项目核验托管和外部插件安装、主键、版本及摘要 | [能力目录](../../../../apps/agent-server/src/modules/experts/application/capabilities.ts) · [安装插件加载](../../../../apps/agent-server/src/modules/managed-plugins/expert-capabilities.ts) · [安装授权与重试校验](../../../../apps/agent-server/test/managed-plugin-experts.test.ts) · [插件与专家回合](../../../../apps/agent-server/test/managed-plugin-http.test.ts) · [服务装配](../../../../apps/agent-server/src/server.ts) |
| EExpertTurn | 回合提交时解析专家，派发前再授权并留存专家修订和能力摘要 | [回合提交](../../../../apps/agent-server/src/adapters/persistence/submissions.ts) · [执行授权与派发](../../../../apps/agent-server/src/adapters/persistence/executions.ts) · [回合执行器](../../../../apps/agent-server/src/modules/turns/application/runner.ts) |

**相关主题**　[技能与插件开发](../packages/README.md) · [个人与项目安装](../installations/README.md)
