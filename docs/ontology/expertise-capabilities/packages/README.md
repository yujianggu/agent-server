# 技能与插件开发

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 定位作者的托管作品草稿 | `ManagedPackageDraft` | 技能和插件在各自仓库共用固定分支 `draft/shared`，按作者登录用户名和作品代号定位。[目录规则与切换说明](#托管作品草稿) |
| 查看作者提交的上架请求 | `MarketPublicationOperation` | 任务记录执行状态，成功发布记录固定分发版本，卡片决定当前市场可见性。[官方发布任务](#官方发布任务) |
| 确认并分发托管技能或插件 | `ManagedSkill`、`SkillVersion`、`SkillPublication`、`ManagedPlugin`、`PluginVersion`、`PluginPublication`、`MarketItem` | 草稿提交、确认版本、当前上架版本和实际安装版本是独立状态。 |

## 技能和插件共用的表

[托管作品模型](../../../../apps/agent-server/schema/model/managed-packages.json)和[安装任务模型](../../../../apps/agent-server/schema/model/package-install-git-operations.json)按 `package_kind` 区分 `skill` 和 `plugin`。同一作者可创建同代号的技能和插件，二者各有作品主键和版本历史。接口仍按类型提供技能或插件，Git 仓库和运行时能力仍分别管理。

| 记录 | 表 | 约束 |
| --- | --- | --- |
| 作品 | `managed_packages` | `package_code` 在同一类型、同一作者下唯一。 |
| 版本 | `managed_package_versions` | 按类型、作品主键和版本号定位。仅插件填写清单版本、整包摘要和包内技能。 |
| 发布结果 | `managed_package_releases` | 按类型、作品主键和请求标识去重，引用同类型的确认版本。 |
| 生效安装 | `managed_package_installations` | 同一位置按类型和代号判重。托管安装关联同类型作品，外部安装关联同类型市场卡片。 |
| 安装任务 | `package_install_git_operations` | 作品类型和操作类型分别由 `package_kind` 和 `kind` 表示。[安装与清理](../installations/README.md#安装任务与并发控制)按作品类型独立处理。 |

## 托管作品草稿

同一仓库内所有作者共用 `draft/shared`，分支名独立于数据库 Schema 版本。技能按创建人写入 `skills/<username>/<skill-code>/`，插件按创建人写入 `plugins/<username>/<plugin-code>/`。`username` 取自固定的登录用户名，修改显示名不影响路径。服务端校验作品归属并确定目标目录。

空仓首次保存时创建分支。技能和插件发布写入各自的 `market/shared` 分支。个人和项目安装同步至对应官方仓库的安装分支，技能用 `installed/shared`，插件用 `installed/plugins`，按[登录用户名和固定版本](../installations/README.md#已安装技能目录)存放。已有数据须保留提交历史，详见[托管仓库配置与切换](../../../development/本地开发.md#托管仓库配置与切换)。[实现和验证证据](#实现证据)

插件版本和安装见 [PluginVersion 和 PluginInstallation](ontology.yaml)，发布引用见[市场卡片](../market/ontology.yaml)。另见[个人与项目安装](../installations/README.md)。

## 官方发布任务

**代码已实现。** 作者在「我的技能」或「我的插件」上架、更新或重新上架托管作品。两类作品分别写入官方仓库的 `market/shared` 分支，共用 `market_publication_operations` 任务表。外部来源沿用[来源同步](../sync/README.md)，个人及项目安装沿用[安装队列](../installations/README.md#安装任务与并发控制)。

**如何判断是否已上架。** 发布任务记录请求进度。成功发布记录固定版本、分类和市场提交。市场卡片决定当前分发哪个版本。例如 v1 已上架，v2 的 Git 写入完成但平台尚未确认，此时市场继续提供 v1。确认成功后原卡片指向 v2，已有安装仍引用原版本。首次上架在确认前没有新卡片。

### 请求、执行与确认

1. **受理。** 核验作者和所见作品主键。作者须选择启用的分类，发布曾成功安装过的最新确认版本。任务固定作品类型与主键、作者、版本、草稿提交、分类、官方来源和目标目录。
2. **防止重复。** 同一作品按 `requestId` 去重。复用请求标识却改变版本或分类会产生 `IDEMPOTENCY_CONFLICT`。按作品类型、官方来源和目标目录生成唯一键 `active_key`。并发提交同一作品的相同版本和分类时复用活动任务，以返回的请求标识为准。其他请求争用该目标时返回 `PUBLICATION_IN_PROGRESS`。卡片已被另一作品占用时，按类型返回 `MARKET_SKILL_CODE_CONFLICT` 或 `MARKET_PLUGIN_CODE_CONFLICT`。
3. **写入 Git。** 短事务领取任务并分配租约。草稿读取、目录镜像和远端推送在事务外进行。每次实际推送前复核执行资格和租约。其他目录推进分支时可重新获取并重试，同一目录发生不兼容修改时停止覆盖。目标内容已一致时可复用提交。
4. **确认发布。** 镜像成功后先保存市场提交并记为 `git_completed`。恢复该阶段时，核对固定草稿和市场提交可从各自分支到达，验证两个目录的文件名、内容和可执行位。插件另核对包摘要和清单版本。完成事务再次核验资格、租约、仓库绑定、目标路径及原卡片状态，一并保存发布结果、切换官方卡片并完成任务。合并请求成功时，各请求标识分别有发布记录。

**直接复用。** 重放已成功的请求不会再次上架。以新请求标识提交当前已上架的同一版本和分类时，可直接复用当前市场提交和发布时间，无需再次推送。HTTP 202 响应也可能已是 `completed`，客户端按返回状态和实际卡片判断进度。

### 任务状态与恢复

| 状态 | 对作者和市场的影响 |
| --- | --- |
| `pending` | 待执行或等待到期重试，原卡片保持不变。 |
| `running` | 执行者持有租约。过期任务可接管，过期执行者不能确认发布。 |
| `git_completed` | 已记录市场提交。恢复时按固定提交核验和确认，无需再次推送。 |
| `completed` | 已完成本次发布。作品后来下架或发布更新版本时，旧任务不会改变当前卡片。 |
| `failed` | 已停止自动尝试。处理错误后可重新发起发布。 |
| `cancelled`、`superseded` | 原请求已取消或失效，不能据此重新上架。 |

**自动恢复。** 服务启动时立即扫描，任务提交后唤醒，空闲时每 5 秒检查一次。技能和插件分别调度，每类默认每批最多四项。领取时生成 120 秒租约，Git 处理期间每 40 秒以独立短事务续租，记录市场提交时再次更新到期时间。临时故障按 10 秒、30 秒、1 分钟、5 分钟、15 分钟等待。尚无市场提交的任务最多自动重试五次。已记录提交后若仍遇临时故障，继续按最长间隔复核。明确的凭据拒绝、资格变化等终止本次任务。

**同步接口兼容。** 旧版 `PUT /publication` 可主动领取尚无有效租约的可重试任务，无需等待下次后台扫描时间。如果同一作品的最后一条任务因镜像返回未分类错误 `PUBLICATION_FAILED` 而失败，且目标没有其他活动任务，同步接口还可用原请求标识重试。凭据被明确拒绝等已分类的失败需在修正后换用新请求标识。已取消、已失效的任务以及被新任务取代的失败请求不能借此重新上架。

**取消与下架。** 取消定位到具体请求，保留已在市场分发的版本。合并到同一任务的请求标识也能用于取消。取消后重放任一已合并请求都不会创建新任务。下架停止当前分发，已有安装和历史发布保留。下架、取消或归档后，旧任务不能重新上架。若取消时远端已接受写入，服务保留可核对的市场提交，任务仍为取消状态，共享分支不回退。

[页面交互](../../product-interaction/README.md#成员端页面与操作) · [发布故障排查](../../../development/本地开发.md#官方发布任务排查) · [执行证据](#实现证据)

## 插件结构与安装

[我的插件详情](../../product-interaction/sources.md)中，「初始化插件」以作品代号为根目录，按作品名称、说明和代号生成清单。首次保存沿用 `SavePackageDraft`，提交 `operation: initialize` 和空基准提交，不覆盖已有草稿。[初始化模板](../../../../apps/web/src/features/plugins/plugin-sources.ts)仅生成 `.codex-plugin/plugin.json`、`.mcp.json`、`.app.json`、`README.md` 和 `CHANGELOG.md`。清单声明 `./skills/` 和两个空的连接配置文件。初始的 `skills/`、`hooks/`、`scripts/` 和 `assets/` 都为空，清单不引用钩子、图标或截图。

初始化或导入插件后，作者通过「导入插件ZIP」旁的「新建技能」下拉菜单在插件草稿中导入技能 ZIP、复制独立技能的已确认版本或新增技能。[新建技能](../../../../apps/web/src/features/plugins/PluginSkillDialog.tsx)收集名称、代号和说明。[目录生成逻辑](../../../../apps/web/src/features/plugins/plugin-sources.ts)以代号创建 `skills/<代号>/`，写入 `SKILL.md` 和 `agents/openai.yaml`，保留空的 `assets/`、`references/`、`scripts/`。代号写入 `SKILL.md` 文件头的 `name`，名称用于一级标题和 `interface.display_name`。作者仍需填写技能正文。新增和移除只保存插件草稿，不创建或修改独立技能。参见[插件详情测试](../../../../tests/e2e/plugin-structure.spec.ts)和[插件包校验测试](../../../../apps/agent-server/test/managed-plugin-package.test.ts)。

清单位于 `.codex-plugin/plugin.json`。插件至少要有一个有效技能或可识别的组件，例如应用、MCP 服务、钩子、脚本、命令、代理或界面。刚初始化的空模板仅可编辑和预览。空目录、`.gitkeep`、`CHANGELOG.md` 和空的连接配置不计为组件。声明的文件须在包内且存在，配置文件须为有效的 UTF-8 JSON 对象。技能仍需符合目录、文件头、正文和引用规则。参见[清单结构和路径测试](../../../../packages/protocol/test/plugin-structure.test.ts)。

试跑包下载、版本确认、安装和上架都保留整包。插件级和技能级脚本都可携带执行权限。文件路径、内容、执行位和目录参与包摘要计算，清单版本与平台版本分别记录。安装不会自动执行脚本、触发钩子或启动服务。专家只加载已校验的技能正文。参见[解析与校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts)和[安装分支与执行位测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts)。

## 源码读取与权限复核

托管技能和插件在发送查询结果、源文件或试跑包前复核当前会话。访问官方 Git 后，服务还要确认来源仍可用，仓库绑定没有变化。

| 视图 | 返回文件前的核对条件 |
| --- | --- |
| 草稿、作者确认版本和试跑包 | 仍是原作品的作者，作品主键、草稿分支和目录未变。指定提交时还须与读取结果匹配。 |
| 市场 | 作品仍可见且已上架。再次查询当前发布，核对版本、市场提交和发布时间，拒绝返回读取期间已下架或被替换的版本。 |
| 已安装 | 复核账号、项目和实际安装，核对分支、路径、版本及提交。作品下架或归档不撤销已有安装。 |

[实现与测试](#实现证据) · [外部来源的固定版本](../sync/README.md#外部插件同步与版本)

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。 `{skills|plugins}` 代表技能或插件路由。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 托管作品元数据 | `GET /{skills\|plugins}/mine`，`POST /{skills\|plugins}`，`PATCH /{skills\|plugins}/{id}`。两类作品在各自作者名下按代号判重，归档保留代号。写入已有作品需提交所见主键。 | `ReadManagedPackageDirectory`、`CreateManagedPackage`、`EditManagedPackageMetadata`、`ArchiveManagedPackage` | [EPackageApi、EPackageFlow、EPackageDraftPath](#实现证据) · [页面证据](../../product-interaction/sources.md) |
| 草稿、版本确认和试跑包下载 | `GET /{skills\|plugins}/{id}/detail`，`GET` 或 `PUT /{skills\|plugins}/{id}/sources`，`GET /{skills\|plugins}/{id}/trial-package`、`POST /{skills\|plugins}/{id}/versions`。确认版本只需在请求体中提交 `commit`，试跑包可按需下载。插件按[整包规则](#插件结构与安装)校验。插件内技能的新建、复制、导入和移除沿用插件草稿保存操作。草稿和试跑包从各自仓库的 `draft/shared` 分支按作者登录用户名和作品代号定位，安装源码按有效安装读取。详见[源码读取与权限复核](#源码读取与权限复核)。 | `ReadManagedPackageDirectory`、`ReadManagedPackageSources`、`SavePackageDraft`、`ConfirmPackageVersion` | [EPackageApi、EPackageFlow、EPackageDraftPath](#实现证据) |
| 托管发布和安装 | `GET /{skills\|plugins}/market`、`GET /{skills\|plugins}/market/categories`、`GET /{skills\|plugins}/installations`，`DELETE /{skills\|plugins}/{id}/publication` 下架，`PUT` 或 `DELETE /{skills\|plugins}/{id}/installation` 管理安装。两类作品共用已启用的市场分类。没有托管仓库服务时，已登录用户仍能读取分类。两类作品上架写入各自的 `market/shared`。均支持个人和项目安装及系统预装查询。作者可用 `version` 安装已有版本，或以 `source: mine` 和 `approval.commit` 在安装时确认草稿。发布使用已成功安装过的最新确认版本和已启用的分类。 | `ReadManagedPackageDirectory`、`PublishManagedPackage`、`UnlistManagedPackage`、`ChangeManagedPackageInstallation` | [EPackageApi、EPackageFlow](#实现证据) · [EInstallProjection](../installations/README.md#实现证据) |
| [官方发布任务](#官方发布任务) | `PUT /{skills\|plugins}/{id}/publication-operation` 提交 `version`、`categoryId`、`requestId`，HTTP 202 返回任务。同一路径的 `GET` 查询最新任务，无任务时返回 `null`。`DELETE` 以请求体 `{requestId}` 取消指定任务。以上接口不接收查询参数。三者均按类型校验 `X-Skill-Id` 或 `X-Plugin-Id`。 | `MarketPublicationOperation`、`SubmitManagedPublication`、`ReadManagedPublication`、`CancelManagedPublication` | [EPublicationModel、EPublicationApi](#实现证据) |
| 发布执行与恢复 | 后台按类型领取到期或租约失效的任务，从已确认的阶段继续。原 `PUT /{skills\|plugins}/{id}/publication` 保留同步兼容入口。 | `PublishManagedPackage`、`WriteManagedPackagePublication`、`GuardPublicationOperation` | [EPublicationGit、EPublicationRecovery](#实现证据) |

官方仓库的网络、访问令牌、分支写权限以及多实例恢复效果需在目标环境核验。

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EPublicationModel | 技能与插件共用发布任务表。按作品和请求去重，按目标路径限制并发，通过状态和时间索引定位到期任务。 | [共享模型](../../../../apps/agent-server/schema/model/market-publication-operations.json) · [约束和方言用例](../../../../apps/agent-server/schema/market-publication-operations.test.mjs) · [现行 Schema](../../../../apps/agent-server/schema/index.mjs) |
| EPublicationApi | 作者任务接口、作品主键、任务状态及响应字段，拒绝额外参数和错误的作者身份。 | [技能与插件 HTTP](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [请求和状态协议](../../../../packages/protocol/src/managed-skills.ts) · [协议测试](../../../../packages/protocol/test/publication-operation.test.ts) · [任务接口测试](../../../../apps/agent-server/test/managed-publication-http.test.ts) · [页面证据](../../product-interaction/sources.md) |
| EPublicationRecovery | 任务按目标去重，事务外处理 Git。短事务领取、复核及切换分发，支持到期重试和过期接管。 | [作品仓储](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [请求去重、租约与重试](../../../../apps/agent-server/src/modules/managed-skills/publication-queue.ts) · [服务接入](../../../../apps/agent-server/src/modules/managed-skills/service.ts) · [启动与关闭](../../../../apps/agent-server/src/server.ts) · [后台执行](../../../../apps/agent-server/src/modules/managed-skills/publication-worker.ts) · [并发与故障恢复测试](../../../../apps/agent-server/test/publication-operations.test.ts) · [调度测试](../../../../apps/agent-server/test/publication-worker.test.ts) |
| EPublicationGit | 每次推送前复核，恢复时核验固定市场提交及草稿目录，插件另核对包摘要和版本。 | [发布及文件树核验](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [镜像与恢复](../../../../apps/agent-server/src/modules/managed-skills/service.ts) · [发布服务用例](../../../../apps/agent-server/test/publication-service.test.ts) · [共享分支与固定提交用例](../../../../apps/agent-server/test/managed-skill-git.test.ts) · [认证测试](../../../../apps/agent-server/test/managed-git-auth.test.ts) |
| ESkillModel | 托管技能、版本、发布、安装、分类及各安装归属的持久化约束 | [作品共享模型](../../../../apps/agent-server/schema/model/managed-packages.json) · [按作者、市场和安装记录定位作品](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [不同作者同代号与安装目录隔离](../../../../apps/agent-server/test/managed-skill-http.test.ts) · [市场分类模型](../../../../apps/agent-server/schema/model/market-categories.json) · [共享表约束测试](../../../../apps/agent-server/schema/schema.test.mjs) · [类型外键与安装测试](../../../../apps/agent-server/schema/skill-installations.test.mjs) · [当前共享模型入口](../../../../apps/agent-server/schema/index.mjs) |
| EPluginModel | 托管插件及其固定包版本、发布、卡片和安装 | [组件识别](../../../../packages/protocol/src/plugin-structure.ts) · [插件整包校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts) · [完整插件安装测试](../../../../apps/agent-server/test/managed-plugin-package.test.ts) · [安装与专家测试](../../../../apps/agent-server/test/managed-plugin-http.test.ts) · [生命周期与同代号跨类型隔离测试](../../../../apps/agent-server/test/managed-plugin-storage.test.ts) · [安装目录测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts) · [作品共享模型](../../../../apps/agent-server/schema/model/managed-packages.json) · [作品表映射](../../../../apps/agent-server/src/modules/managed-skills/records.ts) |
| EPackageApi | 读写草稿、确认版本、上架、下架和安装入口，响应前复核会话和读取资格。 | [独立分类查询测试](../../../../apps/agent-server/test/market-http.test.ts) · [共享目录](../../../../apps/agent-server/src/adapters/persistence/index.ts) · [会话、来源与上架资格测试](../../../../apps/agent-server/test/managed-source-visibility.test.ts) · [技能与插件 HTTP 路由](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [共享协议](../../../../packages/protocol/src/managed-skills.ts) · [草稿安装参数校验](../../../../packages/protocol/test/skill-replacement.test.ts) |
| EPackageFlow | 所有者写入草稿、确认版本和发布的边界，发布资格、Git 镜像、当前上架和安装状态 | [托管作品服务](../../../../apps/agent-server/src/modules/managed-skills/service.ts) · [发布与安装事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [共享草稿分支](../../../../apps/agent-server/src/modules/managed-skills/draft-branch.ts) · [按目录读写与提交校验](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [共享分支并发与历史版本测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) |
| EPackageDraftPath | 技能按创建人、插件按创建人解析草稿目录，使用作者的登录用户名 `users.username` 构建路径。 | [作品创建事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [作品草稿定位](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [目录生成](../../../../apps/agent-server/src/modules/managed-skills/package-paths.ts) |

**相关主题**　[删除、归档与恢复](../lifecycle/README.md) · [市场卡片与技能代号](../market/README.md) · [市场来源与 Git 凭据](../repositories/README.md)
