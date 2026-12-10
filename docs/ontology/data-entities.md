# 数据实体索引

[平台本体知识库](README.md) · [现行共享 Schema](../../apps/agent-server/schema/index.mjs) · [校验和维护](validation.md)

按表名可查到对应的本体对象、业务关系或支撑记录。专题的本体定义记录业务关键属性、关系和作用域。完整列定义、主键、业务唯一键、外键与默认值以现行 `schemaTables` 为准。仅用于历史迁移的表版本可沿 Schema 入口查询。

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
| `workspace_memberships` | `WorkspaceMembership` |
| `workspaces` | `Workspace` |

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

[对象与关系](expertise-capabilities/ontology.yaml) · [实现证据](expertise-capabilities/sources.md)

| 数据表 | 本体对象或关系 |
| --- | --- |
| `expert_availability_events` | `ExpertAvailabilityEvent` |
| `expert_folders` | `ExpertFolder` |
| `expert_market_categories` | `ExpertMarketCategory` |
| `expert_market_domains` | `ExpertMarketDomain` |
| `expert_market_installs` | `ExpertInstallation` |
| `expert_market_listings` | `ExpertListing` |
| `expert_pins` | `ExpertPin` |
| `expert_revisions` | `ExpertRevision` |
| `expert_shares` | `ExpertShare` |
| `experts` | `Expert` |
| `managed_plugin_installations` | `PluginInstallation` |
| `managed_plugin_listings` | `PluginListing` |
| `managed_plugin_releases` | `PluginPublication` |
| `managed_plugin_versions` | `PluginVersion` |
| `managed_plugins` | `ManagedPlugin` |
| `managed_skill_installable_versions` | `SkillVersion` |
| `managed_skill_installations` | `SkillInstallation` |
| `managed_skill_market_publications` | `SkillPublication` |
| `managed_skill_spaces` | `ManagedPackageDraftSpace` |
| `managed_skills` | `ManagedSkill` |
| `market_items` | `MarketItem` |
| `market_sources` | `MarketSource` |
| `repository_skill_snapshots` | `RepositorySkillSnapshot` |
| `skill_install_git_operations` | `SkillInstallGitOperation` |
| `skill_market_categories` | `SkillMarketCategory` |

## 资料空间

[对象与关系](library/ontology.yaml) · [实现证据](library/sources.md)

| 数据表 | 本体对象或关系 |
| --- | --- |
| `library_feishu_flows` | `LibraryFeishuFlow` |
| `library_feishu_grants` | `LibraryFeishuGrant` |
| `library_item_recents` | `LibraryItemRecent` |
| `library_item_saves` | `WorkspaceMembershipSavesLibraryItem` |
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
| `business_dashboard_legacy_ids` | — | 按工作区及资源类型映射旧看板文件夹或报表 ID。 [看板标识解析](../../apps/agent-server/src/adapters/persistence/business-dashboards.ts) |
| `conversation_legacy_ids` | — | 映射旧会话 UUID，解析时仍核验调用者当前可见性。 [会话标识解析](../../apps/agent-server/src/adapters/persistence/model.ts) |
| `expert_category_initializations` | — | 每个工作区最多一条默认专家分类初始化标记。 [专家分类初始化](../../apps/agent-server/src/adapters/persistence/expert-categories.ts) |
| `expert_folder_legacy_ids` | — | 按工作区映射旧专家分类 UUID。 [专家分类标识解析](../../apps/agent-server/src/adapters/persistence/expert-categories.ts) |
| `home_work_item_legacy_ids` | — | 按工作区和用户映射旧工作项 ID。 [工作项标识解析](../../apps/agent-server/src/adapters/persistence/home-work-items.ts) |
| `idempotency_requests` | — | 按工作区、用户、作用域、操作和请求键保存输入摘要及回执，用于重放与冲突判定。 [幂等请求持久化](../../apps/agent-server/src/adapters/persistence/idempotency.ts) |
| `library_legacy_ids` | — | 按工作区及资源类型映射旧资料来源、空间、条目或版本 ID。 [资料标识解析](../../apps/agent-server/src/adapters/persistence/library-identity.ts) |
| `market_item_legacy_ids` | — | 按工作区映射旧市场卡片 ID，并为仍使用旧键的外部技能路径提供反查。 [市场卡片标识解析](../../apps/agent-server/src/adapters/persistence/market-item-identity.ts) |
| `scheduled_task_legacy_ids` | — | 按工作区映射旧定时任务 UUID。 [定时任务标识解析](../../apps/agent-server/src/adapters/persistence/tasks.ts) |
| `schema_migrations` | — | 保存当前数据库结构版本，启动时校验单条版本记录并按迁移进度更新。 [数据库初始化与迁移](../../apps/agent-server/src/adapters/persistence/initialize.ts) |
