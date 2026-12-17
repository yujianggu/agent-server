# 技能与插件开发

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 定位作者的托管作品草稿 | `ManagedPackageDraft` | 技能和插件在各自仓库共用固定分支 `draft/shared`，按作者登录用户名和作品代号定位。[目录规则与切换说明](#托管作品草稿) |
| 查看作者提交的上架请求 | `MarketPublicationOperation` | 任务记录执行状态，成功发布记录固定分发版本，卡片决定当前市场可见性。[官方发布任务](#官方发布任务) |
| 确认并分发托管技能或插件 | `ManagedSkill`、`SkillVersion`、`SkillPublication`、`ManagedPlugin`、`PluginVersion`、`PluginPublication`、`MarketItem` | 草稿提交、确认版本、当前上架版本和实际安装版本是独立状态。 |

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

清单位于 `.codex-plugin/plugin.json`。导入按完整目录保留资源，识别应用、MCP、命令、钩子、脚本和界面等组件。结构有效且符合容量限制的复杂包可静态预览。清单内联的钩子对象只展示，外部仓库中的 .gitkeep 文件不能作为组件引用。[清单结构和路径测试](../../../../packages/protocol/test/plugin-structure.test.ts)覆盖这些情况。版本确认、安装和专家执行只接受运行时支持的纯技能包，清单版本与平台版本分别记录。参见[解析与校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts)。

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。 `{skills|plugins}` 代表技能或插件路由。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 托管作品元数据 | `GET /{skills\|plugins}/mine`，`POST /{skills\|plugins}`，`PATCH /{skills\|plugins}/{id}`。两类作品在各自作者名下按代号判重，归档保留代号。写入已有作品需提交所见主键。 | `ReadManagedPackageDirectory`、`CreateManagedPackage`、`EditManagedPackageMetadata`、`ArchiveManagedPackage` | [EPackageApi、EPackageFlow、EPackageDraftPath](#实现证据) · [页面证据](../../product-interaction/sources.md) |
| 草稿、版本确认和试跑包下载 | `GET /{skills\|plugins}/{id}/detail`，`GET` 或 `PUT /{skills\|plugins}/{id}/sources`，`GET /{skills\|plugins}/{id}/trial-package`、`POST /{skills\|plugins}/{id}/versions`。确认版本只需在请求体中提交 `commit`，试跑包可按需下载。草稿和试跑包从各自仓库的 `draft/shared` 分支按作者登录用户名和作品代号定位，安装源码按有效安装读取。 | `ReadManagedPackageDirectory`、`ReadManagedPackageSources`、`SavePackageDraft`、`ConfirmPackageVersion` | [EPackageApi、EPackageFlow、EPackageDraftPath](#实现证据) |
| 托管发布和安装 | `GET /{skills\|plugins}/market`、`GET /{skills\|plugins}/market/categories`、`GET /{skills\|plugins}/installations`，`DELETE /{skills\|plugins}/{id}/publication` 下架，`PUT` 或 `DELETE /{skills\|plugins}/{id}/installation` 管理安装。两类作品上架写入各自的 `market/shared`。均支持个人和项目安装及系统预装查询。作者可用 `version` 安装已有版本，或以 `source: mine` 和 `approval.commit` 在安装时确认草稿。发布使用已成功安装过的最新确认版本和已启用的分类。 | `ReadManagedPackageDirectory`、`PublishManagedPackage`、`UnlistManagedPackage`、`ChangeManagedPackageInstallation` | [EPackageApi、EPackageFlow](#实现证据) · [EInstallProjection](../installations/README.md#实现证据) |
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
| ESkillModel | 托管技能、版本、发布、安装、分类及各安装归属的持久化约束 | [技能模型](../../../../apps/agent-server/schema/model/managed-skills.json) · [按作者、市场和安装记录定位作品](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [不同作者同代号与安装目录隔离](../../../../apps/agent-server/test/managed-skill-http.test.ts) · [市场分类模型](../../../../apps/agent-server/schema/model/skill-market-categories.json) · [当前共享模型入口](../../../../apps/agent-server/schema/index.mjs) |
| EPluginModel | 托管插件及其固定包版本、发布、卡片和安装 | [安装与专家测试](../../../../apps/agent-server/test/managed-plugin-http.test.ts) · [生命周期测试](../../../../apps/agent-server/test/managed-plugin-storage.test.ts) · [安装目录测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts) · [插件共享模型](../../../../apps/agent-server/schema/model/managed-plugins.json) · [作品表映射](../../../../apps/agent-server/src/modules/managed-skills/records.ts) |
| EPackageApi | 读写草稿、确认版本、上架、下架和安装入口 | [技能与插件 HTTP 路由](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [共享协议](../../../../packages/protocol/src/managed-skills.ts) · [草稿安装参数校验](../../../../packages/protocol/test/skill-replacement.test.ts) |
| EPackageFlow | 所有者写入草稿、确认版本和发布的边界，发布资格、Git 镜像、当前上架和安装状态 | [托管作品服务](../../../../apps/agent-server/src/modules/managed-skills/service.ts) · [发布与安装事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [共享草稿分支](../../../../apps/agent-server/src/modules/managed-skills/draft-branch.ts) · [按目录读写与提交校验](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [共享分支并发与历史版本测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) |
| EPackageDraftPath | 技能按创建人、插件按创建人解析草稿目录，使用作者的登录用户名 `users.username` 构建路径。 | [作品创建事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [作品草稿定位](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [目录生成](../../../../apps/agent-server/src/modules/managed-skills/package-paths.ts) |

**相关主题**　[删除、归档与恢复](../lifecycle/README.md) · [市场卡片与技能代号](../market/README.md) · [市场来源与 Git 凭据](../repositories/README.md)
