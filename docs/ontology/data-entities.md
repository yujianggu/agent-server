# 数据实体索引

[平台本体知识库](README.md) · [现行共享 Schema](../../apps/agent-server/schema/index.mjs) · [校验和维护](validation.md)

按表名可查到对应的本体对象、业务关系或支撑记录。专题的本体定义记录业务关键属性、关系和作用域。完整列定义、主键、业务唯一键、外键与默认值以现行 `schemaTables` 为准。

## 身份与项目

[对象与关系](identity-projects/ontology.yaml) · [实现证据](identity-projects/sources.md)

| 数据表 | 本体对象或关系 |
| --- | --- |
| `auth_account_tokens` | `AccountToken` |
| `auth_identity_providers` | `IdentityProvider` |
| `auth_oidc_flows` | `OidcFlow` |
| `auth_sessions` | `AuthSession` |
| `external_identities` | `ExternalIdentity` |
| `local_credentials` | `LocalCredential` |
| `project_pins` | `ProjectPin` |
| `projects` | `Project` |
| `users` | `User` |

## 会话与执行

[对象与关系](conversation-execution/ontology.yaml) · [实现证据](conversation-execution/sources.md)

| 数据表 | 本体对象或关系 |
| --- | --- |
| `conversation_events` | `ConversationEvent` |
| `conversation_user_states` | `ConversationViewState` |
| `conversations` | `Conversation` |
| `execution_jobs` | `ExecutionJob` |
| `message_files` | `MessageFileReference` |
| `messages` | `Message` |
| `provider_threads` | `ProviderThread` |
| `provider_turn_refs` | `ProviderTurnReference` |
| `turn_library_inputs` | `TurnLibraryInput` |
| `turns` | `Turn` |

## 专家与技能插件

[按问题查阅](expertise-capabilities/README.md) · [本体清单](expertise-capabilities/ontology.yaml) · [实现证据](expertise-capabilities/sources.md)

| 数据表 | 本体对象或关系 | 定义与证据 |
| --- | --- | --- |
| `expert_availability_events` | `ExpertAvailabilityEvent` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_folders` | `ExpertFolder` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_market_categories` | `ExpertMarketCategory` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_market_domains` | `ExpertMarketDomain` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_market_installs` | `ExpertInstallation` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_market_listings` | `ExpertListing` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_pins` | `ExpertPin` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_revisions` | `ExpertRevision` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `expert_shares` | `ExpertShare` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `experts` | `Expert` | [定义](expertise-capabilities/experts/ontology.yaml) · [证据](expertise-capabilities/experts/README.md#实现证据) |
| `managed_plugin_installations` | `PluginInstallation` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `plugin_install_git_operations` | `PluginInstallGitOperation` | [定义](expertise-capabilities/installations/ontology.yaml) · [证据](expertise-capabilities/installations/README.md#实现证据) |
| `managed_plugin_releases` | `PluginPublication` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `managed_plugin_versions` | `PluginVersion` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `managed_plugins` | `ManagedPlugin` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `managed_skill_installable_versions` | `SkillVersion` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `managed_skill_installations` | `SkillInstallation` | [定义](expertise-capabilities/installations/ontology.yaml) · [证据](expertise-capabilities/installations/README.md#实现证据) |
| `managed_skill_market_publications` | `SkillPublication` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `managed_skills` | `ManagedSkill` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `market_items` | `MarketItem` | [定义](expertise-capabilities/market/ontology.yaml) · [证据](expertise-capabilities/market/README.md#实现证据) |
| `market_publication_operations` | `MarketPublicationOperation` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `market_sources` | `MarketSource` | [定义](expertise-capabilities/repositories/ontology.yaml) · [证据](expertise-capabilities/repositories/README.md#实现证据) |
| `market_source_skill_exclusions` | `MarketSourceSkillExclusion` | [定义](expertise-capabilities/sync/ontology.yaml) · [证据](expertise-capabilities/sync/README.md#实现证据) |
| `market_source_sync_details` | `MarketSourceSyncDetail` | [定义](expertise-capabilities/sync/ontology.yaml) · [证据](expertise-capabilities/sync/README.md#实现证据) |
| `market_source_sync_tasks` | `MarketSourceSyncTask` | [定义](expertise-capabilities/sync/ontology.yaml) · [证据](expertise-capabilities/sync/README.md#实现证据) |
| `skill_install_git_operations` | `SkillInstallGitOperation` | [定义](expertise-capabilities/installations/ontology.yaml) · [证据](expertise-capabilities/installations/README.md#实现证据) |
| `skill_market_categories` | `SkillMarketCategory` | [定义](expertise-capabilities/packages/ontology.yaml) · [证据](expertise-capabilities/packages/README.md#实现证据) |
| `user_resource_changes` | `UserResourceChange` | [定义](expertise-capabilities/installations/ontology.yaml) · [技能变更与本地确认](expertise-capabilities/installations/README.md#技能变更与本地确认) · [证据](expertise-capabilities/installations/README.md#实现证据) |

## 资料空间

[对象与关系](library/ontology.yaml) · [实现证据](library/sources.md)

| 数据表 | 本体对象或关系 |
| --- | --- |
| `library_feishu_flows` | `LibraryFeishuFlow` |
| `library_feishu_grants` | `LibraryFeishuGrant` |
| `library_item_recents` | `LibraryItemRecent` |
| `library_item_saves` | `UserSavesLibraryItem` |
| `library_item_versions` | `LibraryItemVersion` |
| `library_items` | `LibraryItem` |
| `library_sources` | `LibrarySource` |
| `library_space_items` | `LibrarySpaceGroupsItem` |
| `library_space_memberships` | `LibrarySpaceMembership` |
| `library_spaces` | `LibrarySpace` |
| `project_catalog_items` | `ProjectReferencesLibraryItem` |
| `project_library_files` | `ProjectLegacyLibraryFile` |

## 工作台与后台配置

[对象与关系](workplace-operations/ontology.yaml) · [实现证据](workplace-operations/sources.md)

| 数据表 | 本体对象或关系 |
| --- | --- |
| `business_dashboard_folders` | `BusinessDashboardFolder` |
| `business_dashboard_pins` | `BusinessDashboardPin` |
| `business_dashboard_reports` | `BusinessDashboardReport` |
| `business_system_categories` | `BusinessSystemCategory` |
| `business_systems` | `BusinessSystem` |
| `data_dictionary_types` | `DataDictionaryType` |
| `data_dictionary_values` | `DataDictionaryValue` |
| `home_work_items` | `HomeWorkItem` |
| `scheduled_task_runs` | `ScheduledTaskRun` |
| `scheduled_tasks` | `ScheduledTask` |
| `server_work_directories` | `ServerWorkDirectory` |

## 系统支撑与兼容记录

本体映射列的 `—` 表示该表在本节直接登记用途和实现。

| 数据表 | 本体对象或关系 | 用途与实现证据 |
| --- | --- | --- |
| `business_dashboard_legacy_ids` | — | 按资源类型映射旧看板文件夹或报表 ID。 [看板标识解析](../../apps/agent-server/src/adapters/persistence/business-dashboards.ts) |
| `expert_category_initializations` | — | 平台默认专家分类初始化标记。 [专家分类初始化](../../apps/agent-server/src/adapters/persistence/expert-categories.ts) |
| `expert_folder_legacy_ids` | — | 映射旧专家分类 UUID。 [专家分类标识解析](../../apps/agent-server/src/adapters/persistence/expert-categories.ts) |
| `home_work_item_legacy_ids` | — | 按所有者映射旧工作项 ID。 [工作项标识解析](../../apps/agent-server/src/adapters/persistence/home-work-items.ts) |
| `idempotency_requests` | — | 按用户、作用域、操作和请求键保存输入摘要及回执，用于重放与冲突判定。 [幂等请求持久化](../../apps/agent-server/src/adapters/persistence/idempotency.ts) |
| `library_legacy_ids` | — | 按资源类型映射旧资料来源、空间、条目或版本 ID。 [资料标识解析](../../apps/agent-server/src/adapters/persistence/library-identity.ts) |
| `market_item_legacy_ids` | — | 映射旧市场卡片 ID，并为仍使用旧键的外部技能路径提供反查。删除外部技能卡片前核对旧键对应的任务，删除后级联清除映射。 [市场卡片标识解析](../../apps/agent-server/src/adapters/persistence/market-item-identity.ts) |
| `scheduled_task_legacy_ids` | — | 映射旧定时任务 UUID，读取时核验所有权。 [定时任务标识解析](../../apps/agent-server/src/adapters/persistence/tasks.ts) |
| `schema_migrations` | — | 初始化时保存一条数据库结构版本记录，后续启动时校验版本与现行模型是否兼容。默认本地 PGlite 按现行版本选择数据目录。 [数据库初始化与校验](../../apps/agent-server/src/adapters/persistence/initialize.ts) · [本地目录选择](../../apps/agent-server/src/auth-config.ts) |
