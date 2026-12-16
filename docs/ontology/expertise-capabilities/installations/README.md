# 个人与项目安装

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 核对同代号替换和来源切换 | `SkillInstallation`、`SkillInstallGitOperation` | 对照[安装位置与代号](#安装位置与代号)，按来源和版本查具体文件。 |
| 核对项目安装、恢复 Git 同步 | `SkillInstallation`、`SkillInstallGitOperation` | 安装记录是当前选用版本的依据，Git 同步记录跟踪写入或清理。 |

## 仓库选择与来源停用

技能使用 `installed/shared`，插件使用 `installed/plugins`。作者和官方市场安装写入对应的官方私有仓库，外部市场安装写入对应的[本地裸仓](../sync/README.md#公开来源与市场可见性)。按实际来源选择存储，同样适用于卸载、项目删除、启动回填和待处理任务恢复。跨来源替换后按旧来源清理失去引用的目录，失败时可单独重试。

外部来源新装和更新须在生效前复核来源启用和卡片已上架。期间停用时保留原有效安装。用户仍可按当前权限查看、下载和卸载已有安装。专家调用外部插件时按调用人的生效安装读取固定提交，无需访问上游或官方仓库。

## 插件安装与生效

托管插件和外部插件按整包安装、更新、替换和卸载。个人与项目各自按 `plugin_code` 唯一，技能与插件同代号互不覆盖。托管插件由 `plugin_id` 引用插件主键（id），外部安装引用市场卡片。系统预装独立。项目位置优先于个人和系统，项目所有者管理其项目安装。选择生效版本不会自动执行插件。

- 「我的插件」安装请求携带 `X-Plugin-Id`，可安装已确认版本或在同一次请求中确认已保存的草稿。市场安装固定当前发布或同步版本。切换同代号来源时沿用下述覆盖确认，确认凭据同时校验作品类型。
- 外部插件的已同步文件来自本地插件裸仓 `external/<来源代号>` 分支的 `plugins/<安全代号>/`，静态预览不代表可以安装。安装前核对清单、代号、包内技能和执行限制。插件内技能保留在整包中，不生成独立技能安装记录。
- 插件安装分支 `installed/plugins` 使用 `<登录用户名>/<来源>/<安全代号>/v<平台版本号>/`。队列表 `plugin_install_git_operations` 复用技能队列的列名，`skill_code` 表示插件代号，`skill_key` 标识插件主键或外部卡片。恢复和清理与技能队列分别运行。见[插件安装与 Git 证据](#实现证据)。

## 安装位置与代号

个人账号和每个项目分别按 `skill_code` 管理安装。一个位置内同代号更新原记录，不同代号新增记录。系统预装独立。托管技能的代号来自 `managed_skills.skill_code`，系统预装只存代号，`skill_id` 为空。外部技能同步时取 `SKILL.md` 的 `name`，去掉两端空白，统一为小写的 Unicode NFC 形式，结果非空且长度不超过 255。原名不得含控制字符、格式字符或孤立代理码位。显示名、标题和目录名不用于匹配。

- **替换确认。** 「我的技能」与官方市场之间切换、托管与外部之间切换、不同外部卡片之间切换，均需确认替换。确认凭据绑定安装位置、当前版本和目标版本，托管来源核对对应作品的主键（id），外部来源核对目标卡片及固定内部版本。相同来源升级不提示替换。
- **同步顺序。** 安装前登记请求顺序。Git 文件就绪后，只有所选位置、代号和来源仍符合最新意图，才切换有效记录。旧请求晚到或重试不能覆盖后续操作。失败时保留原有效安装。
- **卸载与文件。** 托管技能卸载时，页面提交所见来源和提交号，后台发现安装已变更时返回冲突并保留新安装。卸载当前安装不会恢复该位置曾用的来源。实际 Git 路径按登录用户名、来源、代号和固定版本定位。清理旧路径前复核其他有效引用。安装替换不改变托管作品的创建或归档状态。

**有效安装清单。** 通过 `GET /api/v1/skills/installations?scope=effective` 按代号选出当前账号的安装引用。带本人拥有的 `projectId` 时，同一代号先选指定项目，再选个人，最后选系统预装。省略项目时只比较个人和系统。卸载项目版本后，下一次查询可选用仍有效的个人或系统版本。各位置独立清单和固定源文件读取方式不变。查询不会将技能挂载到聊天执行环境。 [查询与验证证据](#实现证据)

[替换入口与参数](#能力目录) · [安装与同步证据](#实现证据)

## 已安装技能目录

`installed/shared` 分支根目录下直接按登录用户名分目录，如 `alice.chen/`。个人安装按 `user_id` 查询 `users.username`。项目安装核对项目的 `directory_owner_id` 和 `owner_user_id` 一致后，使用项目所有者的登录用户名。保留用户名中的点号。权限、安装归属和任务关联仍按用户或项目 ID 校验。

完整路径为 `<登录用户名>/<来源>/<安全技能代号>/v<版本号>/SKILL.md`。代号不超过 128 个字符且匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$` 时原样使用，否则用 `~` 加代号的 SHA-256 小写十六进制摘要。内部市场分支和安装分支使用同一代号编码。安装匹配仍使用 `skill_code`，任务仍按 `skill_key` 识别作品或卡片。

| 安装入口 | 登录用户 `alice.chen` 的文件路径 |
| --- | --- |
| 我的技能 | `alice.chen/mine/meeting-notes/v2/SKILL.md` |
| 官方市场，来源代号 `official-skill` | `alice.chen/official-skill/meeting-notes/v2/SKILL.md` |
| 外部市场，来源代号 `openai` | `alice.chen/openai/meeting-notes/v2/SKILL.md` |

系统预装不写入此分支。登录用户名、来源、代号及版本相同的个人和项目安装共用目录。回填生效安装和恢复待处理安装时重算目标路径，保留请求顺序。新目录就绪后，清理前复核旧目录的归属、有效安装和待处理安装引用。详见[回填与核对](../../../development/本地开发.md#已安装技能目录回填)和[实现证据](#实现证据)。

托管作品的发布和安装共用部分接口，详见[托管发布和安装](../packages/README.md#能力目录)。

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 插件安装、更新和卸载 | `GET /plugins/installations` 查询个人安装，可按 `scope=project`、`scope=system` 和 `scope=effective` 分别查项目、系统和生效记录。指定项目可传 `projectId`。托管安装使用 `PUT` 或 `DELETE /plugins/{id}/installation`，外部安装通过 `GET /market/plugin-installations` 查询，按下述市场卡片接口操作。 | `PluginInstallation`、`PluginInstallGitOperation`、`ChangeManagedPackageInstallation`、`ChangeRepositorySkillInstallation`、`ReconcileSkillInstallOperation` | [EPluginInstallGit、EInstallProjection](#实现证据) |
| 查询有效安装引用 | `GET /skills/installations?scope=effective`，可附加 `&projectId=<本人项目ID>`。同一 `skillCode` 优先选指定项目、个人、系统，未指定项目时排除项目安装。`items` 每项含 `skillCode`、`scope`、`source`，仅项目项含 `projectId`。托管项另含 `version`、`commit`，外部项另含 `itemId`、`version`、`commit`，系统项无额外字段。 | `ReadManagedPackageDirectory`、`SkillInstallation` | [EEffectiveInstallations](#实现证据) |
| 同代号技能替换 | `PUT /skills/{id}/installation` 和 `PUT /market/items/{id}/installation`。个人或指定项目内更换来源时返回 HTTP 409（`SKILL_INSTALL_REPLACEMENT_REQUIRED`），`error.details.skillReplacement` 给出 `skillCode`、`currentSource` 和 `replacementToken`。确认后在原请求体带回 `replacementToken`。托管技能卸载可带 `expectedSource` 和 `expectedCommit`，不匹配时返回 `MARKET_INSTALLATION_CHANGED`。 | `ChangeManagedPackageInstallation`、`ChangeRepositorySkillInstallation`、`ConfirmSkillReplacement`、`OneSkillPerScopeAndCode` | [ESkillReplacement、EInstallProjection](#实现证据) |
| 外部技能安装、更新和卸载 | `GET /market/skill-installations`、`GET /market/items/{id}/installation/sources` 查询所选位置及其固定源码，`GET /market/items/{id}/installation/download` 下载已安装 ZIP。项目位置加 `projectId`。`PUT` 或 `DELETE /market/items/{id}/installation` 安装或卸载，`POST /market/items/{id}/installation/refresh` 主动更新。首次安装选最新已同步版本，重复安装保留原版本。外部技能和插件安装、更新时可提交页面所见的 `expectedVersion`。若当前卡片版本或实际安装版本与之不符，返回 `409 MARKET_ITEM_CHANGED`，包括复用待处理安装任务的情况。 | `ReadRepositorySkillInstallation`、`ChangeRepositorySkillInstallation`、`ReadInternalMarketVersion` | [EMarketApi](../market/README.md#实现证据) · [ERepositoryInstall、EInstallProjection](#实现证据) |
| 技能和插件安装投影与恢复 | `SkillInstallSync.run`、`SkillInstallSync.backfill`、`SkillInstallSync.recover`。按位置、代号与来源核对安装意图，写入所选仓库 `installed/shared` 或 `installed/plugins` 的 `<登录用户名>/<来源>/<安全技能代号>/v<版本号>/` 后激活安装。启动时回填生效版本，按原顺序恢复待处理安装，核实归属和引用后清理旧路径。 | `ReconcileSkillInstallOperation`、`ResolveSkillInstallationPath`、`GuardSkillGitProjection` | [EInstallProjection、EInstallPath](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EPluginInstallGit | 插件安装位置、固定版本、Git 队列、整包读取和清理 | [插件模型](../../../../apps/agent-server/schema/model/managed-plugins.json) · [插件队列](../../../../apps/agent-server/schema/model/plugin-install-git-operations.json) · [按类型选择存储](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [托管接口](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [外部接口](../../../../apps/agent-server/src/transport/http/market.ts) · [安装源码校验](../../../../apps/agent-server/src/modules/managed-skills/install-source.ts) · [服务启动](../../../../apps/agent-server/src/main.ts) · [恢复](../../../../apps/agent-server/src/server.ts) · [插件安装测试](../../../../apps/agent-server/test/managed-plugin-http.test.ts) · [同仓库安装隔离测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts) · [插件镜像及安装目录测试](../../../../apps/agent-server/test/plugin-source-sync.test.ts) |
| ERepositoryInstall | 外部安装保留本地提交和安装元数据，主动更新仅影响所选位置 | [本地裸仓与安装](../../../../apps/agent-server/test/public-market-runtime.test.ts) · [固定文件读取](../../../../apps/agent-server/src/modules/managed-skills/install-source.ts) · [外部技能安装仓储](../../../../apps/agent-server/src/adapters/persistence/repository-skill-installations.ts) · [仓库技能读取](../../../../apps/agent-server/src/modules/marketplace/repository-skill-files.ts) · [版本请求协议](../../../../packages/protocol/src/managed-skills.ts) · [版本冲突测试](../../../../apps/agent-server/test/market-http.test.ts) · [待处理任务复用测试](../../../../apps/agent-server/test/repository-skill-install-git.test.ts) |
| EEffectiveInstallations | 按技能代号合并指定项目、个人及系统预装，校验项目权限，返回各来源固定引用 | [createManagedSkillApi](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [ManagedPackageRepository.effectiveInstallations](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [effectiveSkillInstallationsSchema](../../../../packages/protocol/src/managed-skills.ts) · [权限、选择优先级和卸载用例](../../../../apps/agent-server/test/managed-skill-http.test.ts) |
| ESkillReplacement | 安装代号规范化、同一位置的唯一约束、跨来源确认、更新原记录及并发保护 | [代号提取](../../../../apps/agent-server/src/modules/managed-skills/validate-source.ts) · [目标与确认校验](../../../../apps/agent-server/src/modules/managed-skills/install-target.ts) · [生效记录](../../../../apps/agent-server/src/modules/managed-skills/install-state.ts) · [安装协议](../../../../packages/protocol/src/managed-skills.ts) · [错误明细](../../../../packages/protocol/src/index.ts) · [协议用例](../../../../packages/protocol/test/skill-replacement.test.ts) · [数据约束用例](../../../../apps/agent-server/schema/skill-installations.test.mjs) · [跨来源与时序用例](../../../../apps/agent-server/test/skill-install-replacement.test.ts) |
| EInstallPath | 按登录用户名、来源、代号和版本区分安装目录，回填并核验旧路径归属及引用 | [项目所有者](../../../../apps/agent-server/src/adapters/persistence/project-skill-owner.ts) · [目录解析与旧路径归属](../../../../apps/agent-server/src/modules/managed-skills/install-paths.ts) · [路径格式](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [引用检查](../../../../apps/agent-server/src/modules/managed-skills/install-state.ts) · [启动回填](../../../../apps/agent-server/src/installed-skill-recovery.ts) · [路径隔离和代号测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) · [回填、恢复和同名保护测试](../../../../apps/agent-server/test/skill-install-sync.test.ts) · [项目清理测试](../../../../apps/agent-server/test/project-skill-git-cleanup.test.ts) · [外部技能安装测试](../../../../apps/agent-server/test/repository-skill-install-git.test.ts) |
| EInstallProjection | 安装 Git 操作队列、状态推进、重试与已安装分支投影 | [安装与清理行锁](../../../../apps/agent-server/src/adapters/persistence/skill-install-git-operations.ts) · [安装操作模型](../../../../apps/agent-server/schema/model/skill-install-git-operations.json) · [同步服务](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [跨来源安装和清理测试](../../../../apps/agent-server/test/public-install-routing.test.ts) |

**相关主题**　[外部技能和插件同步与版本](../sync/README.md) · [删除、归档与恢复](../lifecycle/README.md) · [专家与回合](../experts/README.md)
