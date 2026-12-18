# 专家与技能插件证据

[专题首页](README.md) · [能力目录](capability-catalog.md)

使用仓库当前源码核对业务和约束。数据库关系以 [当前共享模型入口](../../../apps/agent-server/schema/index.mjs) 装配的表为准。Git 仓库、制品及部署能力目录需在目标环境按实际配置核验。

## 专家与回合

| 证据所在页 | 证据 ID |
| --- | --- |
| [专家与回合](experts/README.md#实现证据) | `EExpertModel`、`EExpertApi`、`EExpertWrites`、`EExpertCategories`、`EExpertAccess`、`EExpertDistribution`、`EExpertTaxonomy`、`EExpertCapability`、`EExpertTurn` |

## 托管作品与市场

| 证据所在页 | 证据 ID |
| --- | --- |
| [技能与插件开发](packages/README.md#实现证据) | `ESkillModel`、`EPluginModel`、`EPackageApi`、`EPackageFlow`、`EPackageDraftPath`、`EPublicationModel`、`EPublicationApi`、`EPublicationRecovery`、`EPublicationGit` |
| [删除、归档与恢复](lifecycle/README.md#实现证据) | `ESkillLifecycle`、`ESkillDraftDeletion` |
| [市场卡片与技能代号](market/README.md#实现证据) | `EMarketModel`、`EMarketPlugin`、`EMarketApi`、`EMarketQuery`、`EMarketSkillDelete`、`EMarketSkillCode`、`EMarketSkillSeed`、`EMarketPluginSeed` |
| [市场来源与 Git 凭据](repositories/README.md#实现证据) | `EOfficialMarketSources`、`EMarketKindDictionary`、`EPrivateRepository`、`EMarketCredential`、`EPackageRuntime`、`ESkillRepoDirectory` |
| [外部技能和插件同步与版本](sync/README.md#实现证据) | `EMarketSync`、`EMarketDiscovery`、`EMarketSyncModel`、`EMarketSyncGit` |
| [系统安装技能和插件](installations/README.md#实现证据) | `ESystemPluginInstallation`、`ESystemInstallJournal`、`ESystemSkillDirectory`、`ESystemSkillWrites`、`ESystemSkillChanges` |
| [插件变更、核验与修复](installations/README.md#实现证据) | `EUserResourceChange`、`EPluginCheckout`、`EPluginRepair` |
| [个人与项目安装](installations/README.md#实现证据) | `EAdminSkillInstallations`、`ERepositoryInstall`、`EEffectiveInstallations`、`ESkillReplacement`、`EInstallPath`、`EInstallProjection`、`EInstallConcurrency`、`EPluginInstallGit`、`EUserResourceChange` |
| [聊天选版与本机项目技能准备](installations/README.md#实现证据) | `ESkillChangeMarker`、`EChatSkillPlan`、`EChatSkillFiles`、`EChatSkillSnapshot`、`EChatSkillLinks`、`EChatSkillIsolation` |
