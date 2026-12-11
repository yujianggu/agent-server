# 专家与技能插件能力目录

目录按可确认的业务能力列出入口、适用范围、本体条目和实现证据。表中 HTTP 路径均相对于 `/api/v1`，`{skills|plugins}` 代表各自的实际路由。所有条目均在当前仓库找到实现，环境验证状态见末节。

## 专家

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 专家列表、详情和能力选择 | `GET /experts`、`GET /experts/{id}`、`GET /experts/capabilities`。平台用户按内置、拥有、分享及安装范围浏览，详情仅向所有者返回完整指令。 | `ReadExpertDirectory`、`ResolveExpertAccess`、`ResolveExpertCapabilities` | [EExpertApi、EExpertAccess、EExpertCapability](sources.md#专家与回合) |
| 新建、编辑和移除专家 | `POST /experts`，`PATCH` 或 `DELETE /experts/{id}`。有效平台用户可创建，已有自建专家由所有者管理。专家分类和配置修订可分别变化。 | `CreateExpert`、`EditExpertConfiguration`、`RemoveExpert` | [EExpertApi、EExpertWrites、EExpertCategories](sources.md#专家与回合) |
| 分类和个人置顶 | `GET` 或 `POST /experts/folders`，`GET`、`PATCH` 或 `DELETE /experts/folders/{id}`，`PATCH /experts/{id}/pin`。分类按平台管理，置顶按当前用户保存。部分专家及分类读入口按需初始化默认分类。 | `ReadExpertFolders`、`CreateExpertFolder`、`EditExpertFolder`、`RemoveExpertFolder`、`SetExpertPin` | [EExpertApi、EExpertCategories、EExpertWrites](sources.md#专家与回合) |
| 直接分享和市场分发 | `GET` 或 `PATCH /experts/{id}/shares`、`/experts/{id}/publication`，`PATCH /experts/{id}/publication/classification`。分享对指定的有效平台用户生效，上架固定修订，市场归类可单独改动。 | `InspectExpertDistribution`、`ShareExpert`、`PublishExpert`、`ClassifyExpertPublication` | [EExpertApi、EExpertDistribution、EExpertTaxonomy](sources.md#专家与回合) |
| 市场查询和个人安装 | `GET /experts/market`、`GET /experts/market/{id}`、`GET /experts/market/taxonomy`，`PATCH /experts/{id}/installation`。市场列表保留已上架的停用专家及其可用状态，新安装要求专家启用。 | `ReadExpertMarket`、`ChangeExpertInstallation` | [EExpertApi、EExpertDistribution、EExpertTaxonomy](sources.md#专家与回合) |
| 评估停用影响和修改可用性 | `GET /experts/{id}/disable-impact`、`PATCH /experts/{id}/availability`。实际改动写审计记录，停用代次参与派发前的核验。 | `InspectExpertDistribution`、`ChangeExpertAvailability`、`RequireExecutionCapabilityAccess` | [EExpertWrites、EExpertDistribution、EExpertTurn](sources.md#专家与回合) |

## 托管作品与仓库市场

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 托管作品元数据 | `GET /{skills\|plugins}/mine`，`POST /{skills\|plugins}`，`PATCH` 或 `DELETE /{skills\|plugins}/{id}`。我的技能目录为空时，通过主内容区的创建按钮打开表单。创建时按需分配成员的个人草稿空间。归档检查上架和安装状态。 | `ReadManagedPackageDirectory`、`CreateManagedPackage`、`EditManagedPackageMetadata`、`ArchiveManagedPackage` | [EPackageApi、EPackageFlow、EPackageDraftSpace](sources.md#托管作品与市场) · [页面证据](../product-interaction/sources.md) |
| 草稿、确认版本和试跑 | `GET /{skills\|plugins}/{id}/detail`，`GET` 或 `PUT /{skills\|plugins}/{id}/sources`，`GET /{skills\|plugins}/{id}/trial-package`、`POST /{skills\|plugins}/{id}/versions`。草稿和试跑经作者路径，安装源码按有效安装读取。 | `ReadManagedPackageDirectory`、`ReadManagedPackageSources`、`SavePackageDraft`、`ConfirmPackageVersion` | [EPackageApi、EPackageFlow](sources.md#托管作品与市场) |
| 托管发布和安装 | `GET /{skills\|plugins}/market`、`GET /skills/market/categories`、`GET /{skills\|plugins}/installations`，`PUT` 或 `DELETE /{skills\|plugins}/{id}/publication`、`/installation`。插件按个人安装，技能还支持项目安装及查询系统预装。 | `ReadManagedPackageDirectory`、`PublishManagedPackage`、`UnlistManagedPackage`、`ChangeManagedPackageInstallation` | [EPackageApi、EPackageFlow、EInstallProjection](sources.md#托管作品与市场) |
| 统一市场目录 | `GET /market/sources`、`GET /market/items[/{id}]`、`GET /market/skills`。平台来源和卡片查询，普通结果受启用和发布状态限制。 | `ReadMarketDirectory`、`ListSkillMarketCatalog` | [EMarketApi、EMarketQuery](sources.md#托管作品与市场) |
| 系统配置 · 市场来源配置 | 平台管理员通过 `GET /admin/market/sources` 查询技能与插件来源，通过 `POST /admin/market/sources` 新增官方来源或仓库来源，通过 `PATCH /admin/market/sources/{code}` 修改，通过 `DELETE /admin/market/sources/{code}` 删除未被使用的来源。「所属市场」选项读取 `GET /dictionaries/market_kinds`，保存所选编码。 | `ReadMarketDirectory`、`ManageMarketSource`、`MarketSourceUsesKindValue` | [EMarketApi、EMarketKindDictionary](sources.md#托管作品与市场) |
| 市场来源和卡片后台 | `/admin/skills` 或 `/market/admin` 下的 `/sources` 与 `/items` 读写入口。技能后台使用平台管理员权限并限制技能类，通用入口使用市场管理员名单。这两个入口均将官方来源作为只读记录。来源名称按保存值在平台内判重，区分大小写。 | `ReadMarketDirectory`、`ManageMarketSource`、`ManageMarketItem` | [EMarketApi、EMarketQuery、EMarketModel](sources.md#托管作品与市场) |
| 外部技能安装、刷新和卸载 | `GET /market/skill-installations`、`GET /market/items/{id}/installation/sources`，`PUT` 或 `DELETE /market/items/{id}/installation`，`POST /market/items/{id}/installation/refresh`。按个人或有权管理的项目位置固定仓库快照。 | `ReadRepositorySkillInstallation`、`ChangeRepositorySkillInstallation` | [EMarketApi、ERepositoryInstall、EInstallProjection](sources.md#托管作品与市场) |
| 技能安装投影和恢复 | `SkillInstallSync.run`、`SkillInstallSync.recover`。处理仍有效的安装意图，远程文件写入成功后激活安装，补偿任务负责清理或复核路径。 | `ReconcileSkillInstallOperation`、`GuardSkillGitProjection` | [EInstallProjection](sources.md#托管作品与市场) |

## 证据与核验范围

条目以当前源码为证据。托管仓库、部署目录、市场管理员名单及 Git 队列在运行环境中的启用状态和有效权限需按部署核验。一次性草稿空间迁移和系统预装初始化属于运维路径，本目录记录业务与常态恢复入口。 [结构化本体](ontology.yaml) · [部署和同步证据](sources.md#托管作品与市场)
