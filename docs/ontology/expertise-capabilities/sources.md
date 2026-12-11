# 专家与技能插件证据

使用仓库当前源码核对业务和约束。数据库关系以 [当前共享模型入口](../../../apps/agent-server/schema/index.mjs) 装配的表为准。Git 仓库、制品及部署能力目录需在目标环境按实际配置核验。

## 专家与回合

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EExpertModel | 专家、修订、分类、分享、市场上架、安装及启停记录的字段与关系 | [目录共享模型](../../../apps/agent-server/schema/model/catalog.json) |
| EExpertApi | 专家读写、分类、分享、发布、安装、停用入口及请求字段 | [专家 HTTP 路由](../../../apps/agent-server/src/transport/http/experts.ts) · [共享协议](../../../packages/protocol/src/experts.ts) |
| EExpertWrites | 创建时校验平台账号状态并固定首个修订，所有者修改配置时仅在内容变化时写入新修订，状态变化时写入启停记录，恢复启用时核验当前修订及已上架修订 | [专家写入](../../../apps/agent-server/src/adapters/persistence/experts.ts) |
| EExpertCategories | 默认分类按平台初始化，分类名在平台内去重，删除分类先解除专家归类，旧分类名入参可映射或创建自定义分类 | [分类实现](../../../apps/agent-server/src/adapters/persistence/expert-categories.ts) · [专家分类事务](../../../apps/agent-server/src/adapters/persistence/experts.ts) |
| EExpertAccess | 可见专家按拥有、分享和安装解析，详情指令与绑定只向所有者返回 | [访问解析](../../../apps/agent-server/src/adapters/persistence/expert-access.ts) · [专家读取](../../../apps/agent-server/src/adapters/persistence/experts.ts) |
| EExpertDistribution | 直接分享核验接收成员，上架固定分发修订及分类，安装成员自行固定修订，停用影响可查询 | [专家分发](../../../apps/agent-server/src/adapters/persistence/expert-distribution.ts) |
| EExpertTaxonomy | 专家市场领域与分类独立维护，发布时校验两级启用状态 | [市场分类解析](../../../apps/agent-server/src/adapters/persistence/expert-market-classification.ts) |
| EExpertCapability | 部署目录审验能力文件和摘要，按调用人核验可用性及托管插件安装 | [能力目录](../../../apps/agent-server/src/modules/experts/application/capabilities.ts) · [托管插件加载](../../../apps/agent-server/src/modules/managed-plugins/expert-capabilities.ts) · [服务装配](../../../apps/agent-server/src/server.ts) |
| EExpertTurn | 回合提交时解析专家，派发前再授权并留存专家修订和能力摘要 | [回合提交](../../../apps/agent-server/src/adapters/persistence/submissions.ts) · [执行授权与派发](../../../apps/agent-server/src/adapters/persistence/executions.ts) · [回合执行器](../../../apps/agent-server/src/modules/turns/application/runner.ts) |

## 托管作品与市场

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| ESkillModel | 托管技能、版本、发布、安装、分类及各安装归属的持久化约束 | [技能模型](../../../apps/agent-server/schema/model/managed-skills.json) · [市场分类模型](../../../apps/agent-server/schema/model/skill-market-categories.json) · [当前共享模型入口](../../../apps/agent-server/schema/index.mjs) |
| EPluginModel | 托管插件及其固定包版本、发布、上架和个人安装 | [插件共享模型](../../../apps/agent-server/schema/model/managed-plugins.json) · [作品表映射](../../../apps/agent-server/src/modules/managed-skills/records.ts) |
| EPackageApi | 读写草稿、确认版本、上架、下架和安装入口 | [技能与插件 HTTP 路由](../../../apps/agent-server/src/transport/http/managed-skills.ts) · [共享协议](../../../packages/protocol/src/managed-skills.ts) |
| EPackageFlow | 所有者写入草稿、确认版本和发布的边界，发布资格、Git 镜像、当前上架和安装状态 | [托管作品服务](../../../apps/agent-server/src/modules/managed-skills/service.ts) · [发布与安装事务](../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [共享草稿分支](../../../apps/agent-server/src/modules/managed-skills/draft-branch.ts) |
| EPackageDraftSpace | 首次创建托管技能或插件时按用户分配个人目录，既有作品按所有者取得草稿目录。 | [目录分配](../../../apps/agent-server/src/modules/managed-skills/draft-spaces.ts) · [作品创建事务](../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [草稿目录查询](../../../apps/agent-server/src/modules/managed-skills/records.ts) |
| EMarketModel | 来源、统一卡片、官方技能发布引用及外部安装快照 | [市场共享模型](../../../apps/agent-server/schema/model/market.json) · [仓库技能快照](../../../apps/agent-server/schema/model/repository-skill-snapshots.json) |
| EOfficialMarketSources | 平台管理员可维护官方来源，部署方也可导入。每个市场最多一条官方来源。官方技能来源用于关联官方技能卡片，官方插件来源用于市场分组和卡片标签。 | [市场来源管理路由](../../../apps/agent-server/src/transport/http/market.ts) · [本地开发数据导入说明](../../development/本地开发.md) · [来源唯一约束](../../../apps/agent-server/schema/model/market.json) · [上架事务](../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [市场目录页面](../../../apps/web/src/features/plugins/MarketCatalog.tsx) |
| EMarketApi | 市场查询与后台管理入口，外部技能安装、刷新和卸载路径 | [市场 HTTP 路由](../../../apps/agent-server/src/transport/http/market.ts) · [API 管理边界](../../../apps/agent-server/src/transport/http/api.ts) · [市场协议](../../../packages/protocol/src/market.ts) |
| EMarketKindDictionary | 新库预置的所属市场字典值编码为 `skill` 和 `plugin`。新增来源或更换所属市场时，服务端校验所选编码对应的字典值是否有效。 | [字典初始值](../../../apps/agent-server/schema/index.mjs) · [数据库初始化](../../../apps/agent-server/src/adapters/persistence/initialize.ts) · [市场仓储](../../../apps/agent-server/src/adapters/persistence/market.ts) · [市场来源表单](../../../apps/web/src/features/plugins/AdminMarketSourceForm.tsx) · [数据字典读取](../../../apps/agent-server/src/transport/http/dictionaries.ts) · [后台来源配置测试](../../../tests/e2e/admin.spec.ts) |
| EMarketQuery | 来源与能力类型过滤、普通和后台可见性、后台维护官方来源，校验市场卡片与托管插件上架记录的引用，保护仓库绑定及卡片仓库目录并清理旧快照 | [市场仓储](../../../apps/agent-server/src/adapters/persistence/market.ts) |
| ERepositoryInstall | 外部技能按仓库快照固定，刷新仅更新所选位置，原内容相同时复用 | [外部技能安装仓储](../../../apps/agent-server/src/adapters/persistence/repository-skill-installations.ts) · [仓库技能读取](../../../apps/agent-server/src/modules/marketplace/repository-skill-files.ts) |
| EInstallProjection | 安装 Git 操作队列、状态推进、重试与已安装分支投影 | [安装与清理行锁](../../../apps/agent-server/src/adapters/persistence/skill-install-git-operations.ts) · [安装操作模型](../../../apps/agent-server/schema/model/skill-install-git-operations.json) · [同步服务](../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) |
| EPackageRuntime | 托管仓库和能力目录按部署配置装配 | [启动装配](../../../apps/agent-server/src/main.ts) · [托管仓库运行配置](../../../apps/agent-server/src/modules/managed-skills/runtime.ts) |
