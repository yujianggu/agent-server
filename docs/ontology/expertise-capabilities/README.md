# 专家与技能插件

专家是可用于对话的执行角色。其修订固定指令及能力标识，分享和市场安装决定成员如何取得使用权。托管技能与插件各自维护草稿、可用版本、发布及安装。市场卡片用于发现可分发作品，执行时由具体安装记录、部署能力目录和回合记录确定实际使用的版本。

## 从需求定位对象

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 创建专家、配置指令、按业务分类归档 | `Expert`、`ExpertRevision`、`ExpertFolder` | 专家当前修订保存指令及绑定，分类有工作区作用域。 |
| 启用或停用专家、核对启停历史 | `Expert`、`ExpertAvailabilityEvent` | 状态实际变化时记录新状态、操作者和可选原因，停用递增可用性代次。 |
| 分享专家、浏览市场、安装专家 | `ExpertShare`、`ExpertListing`、`ExpertMarketDomain`、`ExpertMarketCategory`、`ExpertInstallation` | 分享使用当前修订。市场使用者取得已安装的修订，市场卡片按领域和市场分类分发。 |
| 定位作者的托管作品草稿 | `ManagedPackageDraftSpace`、`ManagedPackageDraft` | 草稿空间保存成员的 Git 目录前缀，作品草稿保存各自的提交与文件。 |
| 确认并分发托管技能或插件 | `ManagedSkill`、`SkillVersion`、`SkillPublication`、`ManagedPlugin`、`PluginVersion`、`PluginPublication`、`PluginListing` | 草稿提交、确认版本、当前上架版本和实际安装版本是独立状态。 |
| 配置来源、查看市场卡片、安装外部技能 | `MarketSource`、`MarketItem`、`RepositorySkillSnapshot`、`SkillInstallation` | 来源和卡片决定可浏览范围。安装引用固定仓库快照。 |
| 核对项目安装、恢复 Git 同步 | `SkillInstallation`、`SkillInstallGitOperation` | 安装记录是当前选用版本的依据，Git 同步记录跟踪写入或清理。 |

## 执行与分发边界

- 新回合按会话默认专家或本轮覆盖项选择专家并核验权限。派发前再次检查专家可用性和实际能力，记录专家修订及能力的 ID、版本和摘要。重试使用原回合记录的引用进行校验。 [回合派发与证据](sources.md#专家与回合)
- 专家可绑定部署目录提供的技能及纯技能插件，托管插件也可经实际安装参与能力解析。技能的账号或项目安装与专家的技能绑定分别解析，两者使用不同的数据来源。 [能力解析证据](sources.md#专家与回合)
- 官方托管技能通过 `market_items` 指向当前发布记录。托管插件的发布和安装使用自己的记录，由 `/api/v1/plugins/market` 查询。外部技能经统一市场卡片安装并保存仓库快照。 [市场与托管源码证据](sources.md#托管作品与市场)

## 专家上架并被成员安装

所有者执行 `PublishExpert` 时，`SetExpertMarketPublication` 在校验启用状态、分类和当前修订后写入 `ExpertListing`，通过 `ExpertListingPinsRevision` 指向该修订。另一名成员执行 `ChangeExpertInstallation` 时，`SetExpertMarketInstallation` 创建 `ExpertInstallation`，通过 `ExpertInstallationPinsRevision` 固定安装时的修订。所有者发布新修订后，现有安装按 `SeparateInstallationFromListing` 保留各自固定的修订。 [动作和规则](ontology.yaml) · [源码证据](sources.md#专家与回合)

按实际入口、适用范围和实现证据查阅 [能力目录](capability-catalog.md)。对象属性、链接基数、动作参数、变更、执行逻辑和治理规则见 [结构化本体](ontology.yaml)。源码及核验边界见 [证据索引](sources.md)。
