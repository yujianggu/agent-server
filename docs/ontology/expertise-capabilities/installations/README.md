# 个人、项目与系统安装

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 全平台默认插件的安装、升级、替换或卸载 | `PluginInstallation`、`MarketItem` | 见[系统安装插件](#系统安装插件)。 |
| 全平台默认技能的安装、升级、替换或卸载 | `SkillInstallation`、`MarketItem` | 见[系统安装技能](#系统安装技能)。 |
| 核对用户技能变化和当前环境待处理项 | `UserResourceChange` | 对照[技能变更与本地确认](#技能变更与本地确认)，区分安装生效、文件同步和处理完成。 |
| 核对同代号替换和来源切换 | `SkillInstallation`、`SkillInstallGitOperation` | 对照[安装位置与代号](#安装位置与代号)，按来源和版本查具体文件。 |
| 核对项目安装、恢复 Git 同步 | `SkillInstallation`、`SkillInstallGitOperation` | 安装记录是当前选用版本的依据，Git 同步记录跟踪写入或清理。 |

## 仓库选择与来源停用

**个人与项目的技能安装目录统一写入官方私有技能仓库的 `installed/shared` 分支。** 安装外部技能时，服务从[本地裸仓](../sync/README.md#公开来源与市场可见性)的 `external/<来源代号>` 读取固定版本，将完整技能目录写入官方仓库。外部技能新装与更新须启用官方技能仓库并配置可写凭据。缺少凭据或写入失败时不切换生效版本，也不回退到本地安装。既有外部技能仍可从本地查看和下载固定版本。个人和项目中的作者安装（`mine`）、官方市场安装（`market`）和外部安装（`repository`）均可在官方来源停用、配置缺失或凭据不可用时卸载。核对权限和目标安装后，在同一事务内撤销有效安装、更新变更标记并登记旧目录清理任务。提交后 Git 清理失败由队列重试。

**插件安装目录统一写入官方私有插件仓库的 `installed/plugins` 分支。** 外部插件从本地插件裸仓读取固定版本。新装、升级和替换须能写入官方插件仓库，写入失败时原版本继续有效。官方来源停用或凭据暂不可用时，仍可卸载作者安装（`mine`）、官方市场安装（`market`）和外部安装（`repository`）。卸载事务提交即视为成功。项目删除、跨来源替换和卸载后，队列负责清理旧目录，仓库暂不可用时保留重试任务。

**外部技能的固定文件核验。** 个人或项目安装、更新时按选定版本读取本地裸仓，查看已安装源码和下载 ZIP 时按该位置的安装记录读取。核对固定提交及技能代号后，按目录、文件路径、可执行位和文件内容计算 `contentHash`，与目标快照比对。代号变化返回 `409 SKILL_INSTALL_CODE_CHANGED`。摘要不符返回 `422 SKILL_SOURCE_INVALID`，不写入安装目录、不切换有效版本，也不发送源码或 ZIP。

外部来源新装和更新须在生效前复核来源启用和卡片已上架。期间停用时保留原有效安装。用户仍可按当前权限查看、下载和卸载已有安装。专家调用外部插件时按调用人的生效安装读取固定提交，无需访问上游或官方仓库。

## 插件安装与生效

托管插件和外部插件按整包安装、更新、替换和卸载。个人与项目各自按 `(package_kind, package_code)` 唯一，技能与插件同代号互不覆盖。个人和项目的托管插件通过 `package_kind = plugin` 和 `package_id` 引用插件作品，外部安装引用市场卡片。系统预装独立。项目位置优先于个人和系统，项目所有者管理其项目安装。选择生效版本不会自动执行插件。

- 「我的插件」安装请求携带 `X-Plugin-Id`，可安装已确认版本或在同一次请求中确认已保存的草稿。市场安装固定当前发布或同步版本。切换同代号来源时沿用下述覆盖确认，确认凭据同时校验作品类型。
- 外部插件的已同步文件来自本地插件裸仓 `external/<来源代号>` 分支的 `plugins/<安全代号>/`，静态预览不代表可以安装。托管和外部插件均按[插件结构与安装](../packages/README.md#插件结构与安装)核对清单、代号、配置和包内技能。整包保留脚本、执行位和组件文件，不自动启动组件。外部插件安装在事务外读取一次固定提交，从同一份通过校验的安装文件提取 `pluginSkills`，生效时保存到安装元数据。插件内技能保留在整包中，不生成独立技能安装记录。已安装插件的 `sources` 和 `download` 按固定提交从本地裸仓取文件，核对安装快照的 `contentHash`，并在已记录 `packageDigest` 时核对整包摘要。摘要不符返回 `422 PLUGIN_SOURCE_INVALID`，不发送源码或 ZIP。
- 插件安装分支 `installed/plugins` 使用 `<登录用户名>/<来源>/<安全代号>/v<平台版本号>/`。共享队列表 `package_install_git_operations` 中的插件任务使用 `package_kind = plugin`，`package_code` 表示插件代号，`package_key` 标识插件主键或外部卡片。插件任务的恢复和清理独立于技能任务。见[插件安装与 Git 证据](#实现证据)。

## 安装位置与代号

个人账号和每个项目分别按 `(package_kind, package_code)` 管理安装。同一位置内同类型、同代号更新原记录，不同代号新增记录。系统预装独立。托管技能的代号来自 `managed_packages.package_code`，系统技能的 `package_id` 为空。外部技能同步时取 `SKILL.md` 的 `name`，去掉两端空白，统一为小写的 Unicode NFC 形式，结果非空且长度不超过 255。原名不得含控制字符、格式字符或孤立代理码位。显示名、标题和目录名不用于匹配。

- **替换确认。** 「我的技能」与官方市场之间切换、托管与外部之间切换、不同外部卡片之间切换，均需确认替换。确认凭据绑定安装位置、当前版本和目标版本，托管来源核对对应作品的主键（id），外部来源核对目标卡片及固定内部版本。相同来源升级不提示替换。
- **同步顺序。** 安装前登记请求顺序。Git 文件就绪后，只有所选位置、代号和来源仍符合最新意图，才切换有效记录。旧请求晚到或重试不能覆盖后续操作。失败时保留原有效安装。
- **确认内容。** 技能和插件共用 `error.details.skillReplacement`。`skillCode` 表示本次作品代号。个人位置的 `project` 为 `null`，项目位置包含 `id` 和 `name`。`currentSource` 和 `targetSource` 区分作者、官方市场和外部仓库，`currentSourceInfo` 和 `targetSourceInfo` 在有来源信息时提供 `sourceName` 和 `sourceCode`，否则为 `null`。`currentVersion` 是原安装的平台版本，旧记录可为 `null`。`targetVersion` 是目标平台版本。页面核对项目后显示双方来源与版本，用户确认时带回本次 `replacementToken`。服务端计算凭据时纳入所见项目名称及双方来源信息。项目更名或确认信息变化时重新确认。
- **卸载与文件。** 托管技能卸载时，页面提交所见来源和提交号，后台发现安装已变更时返回冲突并保留新安装。卸载当前安装不会恢复该位置曾用的来源。实际 Git 路径按登录用户名、来源、代号和固定版本定位。清理旧路径前复核其他生效和待生效引用。安装替换不改变托管作品的创建或归档状态。

**系统技能。** 新库默认没有系统技能，重启不补装。`GET /api/v1/skills/installations?scope=system` 只读展示系统范围中带安装元数据的技能。旧库里 `installation_metadata IS NULL` 的系统占位记录保留在库中，不出现在系统清单，也不参与生效选择。个人和项目可以独立安装同代号技能。

**有效安装清单。** 通过 `GET /api/v1/skills/installations?scope=effective` 按代号选出当前账号的安装引用。带本人拥有的 `projectId` 时，同一代号先选指定项目，再选个人，最后选系统预装。省略项目时只比较个人和系统。卸载项目版本后，下一次查询可选用仍有效的个人或系统版本。各位置独立清单和固定源文件读取方式不变。该顺序仅用于返回目录中的引用。本机聊天会独立加载共享目录和项目目录，同名取舍交给 Codex。 [查询与验证证据](#实现证据)

[替换入口与参数](#能力目录) · [安装与同步证据](#实现证据)

## 系统安装技能

平台管理员从「技能管理 → 系统安装技能」管理所有成员的默认技能。「安装系统技能」按钮打开安装子页面。后台市场技能列表也可发起系统安装。两个入口共用同一套权限和版本检查。[后台交互](../../product-interaction/admin-pages.md) · [接口及参数](#能力目录)

1. **选择版本。** 只可安装启用来源中已上架的官方发布版本或已有固定内部版本的同步仓库技能。手工卡片不能直接安装。已有系统安装固定在所选版本，市场更新、下架和来源停用不会改写它。
2. **核对安装。** 系统范围内按技能代号唯一。首次安装提交空的 `expectedRevision`，升级或替换提交当前系统安装的 `revision`。同一卡片仅允许升至更高版本。不同卡片同代号时确认替换，可跨来源切换，版本号各自独立。服务端检查完整候选信息、代号及当前修订，过期请求返回 `409 MARKET_INSTALLATION_CHANGED`。
3. **读取并写入文件。** 官方技能从 `market/shared` 读取发布提交，外部技能从本地裸仓 `external/<来源代号>` 读取同步提交。校验源码、代号和内容摘要后，将文件写入官方私有技能仓库 `installed/shared` 的 `_system/<来源编码>/<安全技能代号>/v<版本号>/`。安装、升级和替换均需可写的官方技能仓库。Git 操作在数据库事务外完成，推送前与生效前复核权限、原安装、卡片和仓库，失效或写入失败时保留原有效版本。若推送成功后生效校验失败，服务会在同一仓库登记未生效目录的清理任务，清理时仍须复核有效引用。
4. **切换有效记录。** 在 `managed_package_installations` 中，系统技能行的 `package_kind` 为 `skill`， `scope_type` 和 `source` 均为 `system`，`user_id`、`project_id` 均为空。`installation_metadata` 保存卡片主键 `itemId`、来源、路径标记 `pathLayout: "source"`、展示字段、版本、提交、内容摘要和新修订 UUID，官方版本另存作品主键 `skillId`。修订号用于后台读写校验。安装人取最近修改记录的管理员，安装时间随切换更新。在同一事务中更新[系统变更标记](#技能变更与本地确认)，升级或替换时登记旧目录清理任务。生效后尝试刷新官方安装分支的本地克隆。
5. **卸载。** 核对代号与所见修订，删除系统安装行，同一事务更新系统变更标记并登记旧目录清理任务。卸载解除安装记录对[外部卡片的删除保护](../market/README.md#删除外部技能卡片)，待处理的清理任务仍会阻止删除。个人和项目安装、已发布的在用快照均保留。安装请求在推送前和生效前复核同代号最近的系统清理任务 ID，即使其他管理员在此期间完成安装和卸载，慢请求也不会重新生效。

**旧路径兼容。** 聊天加载按安装元数据定位。没有 `pathLayout` 的旧版固定记录继续读取 `_system/<市场卡片ID>/<安全技能代号>/v<版本号>/`，不自动搬迁。升级、替换或重新安装后使用来源编码。卡片主键仍用于确认版本归属和删除保护。

**旧目录清理。** `package_install_git_operations` 中的系统技能清理任务使用 `package_kind=skill`、`scope_type=system`、`scope_id=_system`、`kind=cleanup`。任务在生效事务提交后清理官方 `installed/shared` 分支的旧路径，推送前复核路径归属和当前引用。失败时交给后台重试，保留已提交的安装状态和变更标记。目标路径清理未完成时返回 `409 SYSTEM_SKILL_CLEANUP_PENDING`，待清理完成后可重新安装。

**目录复用。** 卡片重建后可能再次使用同一来源、代号和版本号。若原安装仍占用该目录，返回 `409 SYSTEM_SKILL_PATH_IN_USE`，提示先卸载再安装。目录空闲时，在一次 Git 提交中替换旧内容。即使文件相同也推进分支提交，防止基于旧提交的并发推送覆盖本次安装。

## 系统安装插件

平台管理员可从「插件管理 → 系统安装插件」进入安装子页，或在「市场插件列表」操作外部插件。两个入口均按插件类型核验权限、当前修订和候选版本，技能与插件可使用相同代号。[后台交互](../../product-interaction/admin-pages.md) · [接口及参数](#能力目录)

| 操作 | 规则 |
| --- | --- |
| 选择版本 | 只展示启用来源中已上架且有固定版本的插件。官方按对应发布查询作品版本，外部按卡片、版本、提交和内容摘要匹配成功的[同步明细](../sync/README.md#外部插件同步与版本)。手工链接、空模板和未通过整包校验的版本不能直接安装。 |
| 安装、升级或替换 | 首次安装传 `expectedRevision: null`，已有安装须核对其修订。相同卡片只允许升级到更高的平台版本，清单版本可重复。同代号不同卡片须确认替换，两张卡片独立编号。复核所见候选及整包文件，推送前和生效前复核权限、仓库、原安装及最近的系统清理任务。冲突或写入失败时保留原有效版本。 |
| 固定文件 | 官方发布从官方仓库读取，外部同步版本从本地插件裸仓读取。两者均写入官方插件仓库，生效后尝试刷新本地克隆。安装目录使用 `installed/plugins` 的 `_system/<来源编码>/<安全插件代号>/v<平台版本号>/`。已有安装不随市场更新、下架或来源停用而改动。 |
| 卸载与清理 | 卸载按代号和修订删除系统记录，不影响个人或项目安装。升级、替换和卸载在同一事务登记旧目录清理任务。在官方插件仓库核对目录归属和当前引用后清理，失败可重试。系统插件清理任务使用 `package_kind=plugin`、`scope_type=system`、`scope_id=_system`、`kind=cleanup`，只接受 `market` 或 `repository` 来源。 |

系统记录使用 `managed_package_installations` 中的 `package_kind=plugin`、`scope_type=system` 和 `source=system`。`installation_metadata` 固定卡片、来源、平台版本、提交、内容摘要、路径标记和修订，同时记录清单版本 `packageVersion`、整包摘要 `packageDigest` 和内置技能 `pluginSkills`，官方另存 `pluginId`，外部版本写入官方安装分支后标记 `installedRepository=official`。内置技能随包更新，不生成单独安装行。生效时写入[系统插件变更标记](#插件变更与仓库核验)，不触发本机技能同步，不自动运行组件或脚本。

成员通过 `GET /api/v1/plugins/installations?scope=system` 只读查看系统插件。固定版本返回来源名称、平台版本、清单版本、内置技能和修订，省略内部卡片及作品主键、提交和摘要。`scope=effective` 按项目、个人、系统的顺序选取生效版本，选中固定的系统插件时附带 `revision`，用于项目页比对。旧展示记录没有修订，仅保留展示信息，不进入后台固定版本清单。

## 系统安装写入与失败恢复

系统技能与插件共用 `package_install_git_operations`。系统安装、升级、替换以及系统插件的回填和定向修复，都要先读到固定版本的文件，再向官方安装仓库推送。

1. **登记意图。** 在推送前登记 `scope_type=system`、`scope_id=_system`、`kind=install` 的任务，记录正整数版本号和目标路径，`old_path` 为空。`payload.systemPin` 保存目标版本，`repositoryHash` 记录官方仓库地址摘要。写入期间持有路径租约，同类型同代号仍有写入意图或目标路径待清理时返回 `409 SYSTEM_SKILL_CLEANUP_PENDING`。
2. **尝试推送。** 每次推送前，将目标目录的 Git 树对象 ID 写入 `payload.expectedTree` 并续租。即使进程未收到推送回执，恢复任务仍能核对实际写入。
3. **确认生效。** 复核权限、当前安装和仓库。在同一事务内完成写入意图并确认安装结果。仅在有效安装改变时更新变更标记。修复和回填不改变安装修订。
4. **处理失败或过期。** 未尝试推送的意图标记为 `superseded`。已尝试推送的任务将 `target_path` 转为 `old_path`，原地改为 `cleanup`，避免在来源停用或授权失效后重新激活安装。清理只针对原仓库内与所记 Git 树相符且没有有效安装占用的目录。没有修订的展示记录不占用 Git 目录。仅在本地保存的旧外部插件不占用官方分支上的同名路径，首次回填中断时可按推送记录清理未确认的官方副本。官方来源停用或凭据不可用时保留任务等待重试。

[实现证据](#实现证据) · [系统安装技能](#系统安装技能) · [系统安装插件](#系统安装插件)

## 安装任务与并发控制

个人和项目安装由数据库记录当前有效版本。队列保存安装或撤销意图，Git 分支保存版本文件。只有 Git 写入和最终的数据库复核都成功，聊天选版才会切换。

1. **确认草稿。** 作者用 `approval.commit` 同时确认草稿和安装时，先按本人权限读取作品，在事务外校验指定提交，再在写入事务里核对作品标识及草稿提交。期间草稿改变会返回冲突。
2. **领取任务。** 服务在短事务内核对当前意图、授权、来源与安装路径。技能和插件共用 `package_install_git_operations`，按 `package_kind` 分别领取任务。`payload.pathLease` 记录租约令牌和到期时间，`next_attempt_at` 记录再次可领取的时间。每次租约 120 秒，在同一队列中按目标路径协调写入和清理。
3. **处理文件。** 事务提交后才从固定提交读取源码、写入安装目录或清理旧文件。等待 Git 时，其他请求仍可登记新意图或撤销旧安装。执行写入及实际推送前复核任务和路径，并续租。
4. **复核并生效。** 再次进入短事务复核租约、操作状态、权限和固定版本。过期的执行者不能激活安装，待处理任务可在租约失效后重新领取。若安装期间已经撤销，晚到的写入不能激活旧版本。对已写入的残留目录安排复查，仍有安装使用的路径必须保留。暂时的 Git 故障由队列按到期时间重试，保留原有效版本。

**仅供预览的外部插件。** 安装时校验来源提交和内容摘要，再执行整包校验。固定版本因空模板、内置技能缺少正文等确定性错误无法安装时，终止本次安装任务。读取期间若已撤销，后续核验确认该包无法写入后结束，不删除官方目录。修正后同步的新版本可重新安装。缺失提交、镜像读取失败或摘要不符等可能恢复的问题保留重试。

**个人或项目外部插件回填期间卸载。** 本地旧安装与官方目标可以有相同的相对路径。读取来源前取得路径租约不会赋予清理官方目录的权限。固定提交和摘要验证通过、即将写入官方分支时才记录 `payload.projectionTarget=official`。若此后发生卸载，任务保留尝试写入的快照，按 `verifyTarget` 核对官方目录的实际内容与当前引用，只清理相符且已失去引用的副本。旧本地副本保留。

**卸载结果。** 安装记录撤销与移除任务在同一事务提交。提交后 Git 清理失败，卸载仍返回成功，任务留在队列中重试。所见提交不一致等提交前错误仍返回失败。

**共享目录清理。** 个人与项目可能共用同一版本目录。清理时发现另一项待生效安装引用该路径，原清理任务保留并延后复查。新安装生效后复用目录。若新安装撤销，服务重新核对有效引用、待生效引用和目录归属，确认可清理后才删除文件。

[并发与恢复证据](#实现证据) · [安装分支路径](#已安装技能目录)

## 插件变更与仓库核验

系统、个人和项目插件按安装位置分别固定版本。只要有效安装发生变化，就在同一事务更新 `user_resource_changes` 中对应的 `plugin` 标记。系统安装使用 `(_system, plugin)`，个人与项目安装使用 `(所有者 ID, plugin)`。一个项目删除多个插件时只需更新一次所有者标记。卸载最后一项后仍保留标记。重复安装相同引用、登记意图、修复文件、清理旧目录和失败回滚不更新标记。

领取作业时读取系统和用户两个插件标记。新回合及重试在授权后异步核验系统和当前项目的有效插件目录。已派发回合的恢复跳过该步骤。核验只处理官方插件安装仓库，不阻塞聊天、不挂载插件、不自动执行组件。

| 环节 | 核验规则 |
| --- | --- |
| 选择版本 | 核对账号、项目归属、项目类型和两个标记，按数据库中的生效记录重建安装路径。系统单独核验有修订的固定版本。个人项目只选个人安装，普通项目对同代号优先选项目安装，其次选个人安装。不同用户、其他项目和待生效版本均不纳入。 |
| 比对文件 | 核对 `plugin_repo_dir` 的受管标识、官方远端、工作树根目录、`installed/plugins` 分支和本地远端跟踪提交。按 Git 文件树逐包检查工作树、插件代号、清单版本、整包摘要、内置技能及已保存的内容摘要。即使标记相同，也要检测本地损坏。仓库身份不符时停止处理，禁止修改该仓库的进度文件或触发远端修复。 |
| 刷新 | 合并同一用户、项目和标记组合的并发核验。新标记对应空清单或旧清单中有路径已移除时，先核对仓库并按需刷新。旧确认标记有效且发生变化时，若缺少旧清单或旧清单损坏，也会先刷新。旧清单路径仅用来比较，读取文件仍按数据库确认的路径。首次检查非空清单或只有新增项，全部核验通过时无需额外抓取。上次刷新失败或本地分支落后时仍须刷新。即使剩余插件都通过校验，也需刷新成功才能确认移除。 |
| 修复 | 发现可重试的异常时，先请求一次刷新。刷新失败时跳过远端修复。本地分支仅落后于已抓取的远端提交时，先尝试快进。刷新成功后复查，按原固定版本修复仍有问题的目录。系统安装复核修订与仓库绑定。聊天触发的系统修复在读取固定文件后、推送前和确认前均复核用户与项目权限。个人和项目安装复核安装主键、来源、作品或市场卡片主键、版本与提交，复用安装队列且不得覆盖新意图。批量修复即使只有部分成功，也要等本批刷新完成，逐项复验。 |
| 保存进度 | 写入前复核访问权限和两个变更标记。发现版本选择已经变化时重新取值，最多重算一次。每个范围独立保存通过核验的引用，有异常的范围不确认成功。 |

进度只保存在受管克隆的 `plugin_repo_dir/.git/agent-server-plugins/` 内。系统共用 `system/`，用户按 `users/<安全用户 ID>/<安全项目 ID>/` 分开。路径片段不符合安全格式时使用 `~` 加 SHA-256 的 Base64URL 编码。核验从数据库确定路径。受管目录内的清单、确认标记或错误记录损坏时，按当前生效安装和核验结果重建。超限文件只有在属于服务账号、权限私有、是普通文件且仅有一个硬链接时才按损坏处理，跳过读取内容。符号链接和多重硬链接均受保护。相同进度目录内的读写按顺序执行。路径或文件不安全时拒绝读取或覆盖。

- 根目录的 `refresh.json` 在受管克隆刷新失败时保存重试状态，系统、所有用户及项目共用，跨重启保留。启动或安装操作触发的后台刷新失败也会登记，覆盖卸载已确认后才完成清理的情况。核验按 30、60、120、240、300 秒退避，即使清单已空也会在到期的授权回合重试。没有插件和变更标记的授权用户也能触发到期重试。等待重试或刷新失败时，如已发现某个范围的文件核验失败，复核权限和标记后撤销该范围的旧成功确认。并发刷新合并，成功后清除记录。
- `users/<安全用户 ID>/.refresh-token` 记录为该所有者的变更标记完成的分支刷新。相同用户的其他项目可复用该次刷新，仍需分别核验各自的引用。
- 各范围的 `installed.json` 保存通过核验的固定引用，卸载后从清单移除，Git 文件清理由安装任务负责。
- `errors.json` 按引用摘要记录失败次数和下次重试时间。刷新和修复按 30、60、120、240、300 秒退避，最长 5 分钟。克隆仍不可用时，在进程内记住重试时间。
- `.change-token` 最后写入。保存异常时移除该范围的旧确认，避免把部分成功视为全部通过。进度文件不进入 Git、模型输入或用户工作目录。

[实现与测试](#实现证据) · [聊天触发条件](../../conversation-execution/README.md#聊天触发的插件仓库核验) · [存量插件回填与排查](../../../development/本地开发.md#已安装插件目录回填)

## 技能变更与本地确认

**个人和项目的写入规则（已实现）**　只有技能安装或卸载实际生效，才为所有者写入新的变更标记。个人作品和市场技能遵循同一规则，安装位置可以是个人或项目。切换版本、替换来源和外部市场的 `refresh` 都归入安装，移除项目时删除其技能安装记录归入卸载。

`user_resource_changes` 按 `(user_id, resource_type)` 唯一，技能写入 `skill`，插件写入 `plugin`，`expert` 仅预留。一个用户的个人安装和所有项目安装共用一条技能变更记录。标记只用于相等比较，不包含项目或技能明细。

| 时机 | 代码行为 |
| --- | --- |
| 安装生效（新增安装记录或选定的技能引用改变） | 在同一事务中为个人账号或项目所有者写入新的 UUID。首次写入创建记录，后续替换 `change_token` |
| 卸载生效（删除已有安装记录） | 与删除记录在同一事务中写标记，移除项目时批量卸载只写一次。无需等待 Git 目录清理。卸载最后一项也保留标记 |
| 仅登记意图、重复安装相同引用、撤销未生效操作、修复 Git 文件、市场发布或事务回滚 | 数据库标记保持不变 |

**系统变更独立记录。** 系统技能安装、升级、替换和卸载每次生效都在同一事务更新 `(_system, skill)` 的 `change_token`，包括卸载最后一项。该行的 `owner_user_id` 为空，`_system` 是保留标识，无登录账号。普通行的 `owner_user_id` 与 `user_id` 相同，外键指向真实用户。系统操作不改各用户的行，清理 Git 目录和失败重试也不会重复写标记。

**分别核对。** 本机 Codex 新回合分别读取系统和用户的标记。系统标记供同机各账号与项目共享，新账号即使没有个人标记也能使用。用户标记只与当前项目的本机进度比较。两个 UUID 独立确认，安装记录中的 `revision` 用于核对管理员所见版本。

**第一阶段 · 核对当前环境（已实现）。** 新回合授权后，执行器按作业所有者与聊天项目准备技能，适配器提供实际安装环境。已派发回合恢复跳过检查。系统进度保存在本机[长期克隆](../repositories/README.md#官方安装分支快照)的 Git 内部目录，项目进度只保存在各项目的工作目录。

| 执行环境 | 本地记录 |
| --- | --- |
| 本机 Codex 共享技能 | `<skill_repo_dir>/.git/agent-server-system/` 保存系统标记 `.change-token` 和清单 `installed.json`。仅代表本机的同步进度，不写入 Git 工作树或远端 |
| 本机 Codex 个人及项目技能 | 以服务端核验的项目实体目录为根，在 `<canonical>/.agents/skills/` 读取纯文本 `.change-token` 和受管清单 `.agent-server-skills.json`。异常项另记于同目录的 `.agent-server-skill-errors.json`。个人聊天也保留实际的个人项目目录 |
| 每回合新建的 Codex 容器、模拟执行 | 按新环境处理，用户标记非空时与空清单比对。无标记时直接跳过。实例之间不共享确认进度 |

`SkillChangeMarker.check(location, changeToken)` 比较目录标记与当前用户的变更标记。本机项目已核验、标记和仓库根目录均未变、项目目录状态与 Codex 发现缓存有效且无故障到期或被点名时，可复用当前快照。长期克隆的其他内容更新不要求重新安装相同快照。冷启动、项目链接变动、发现结果失效或上次安装中断时仍需核对。两端都无标记且本地无受管清单时，标记检查视为一致。若两端均无标记却有受管清单，仍要核对是否存在待移除项。单侧缺失、值不同、标记为空或超过 512 字节也会触发核对。进程按实际目录缓存至多 256 份标记，文件标识、状态变更时间或大小变化后重新读取。目录和标记文件不允许通过符号链接重定向。确认时只覆盖或移除服务账号持有、权限私有且内容为合法 UUID v4 或 64 位小写十六进制摘要的标记文件。同名文件不符合这些条件时保留原文件并报告检查失败。

**第二阶段 · 比对受管清单（已实现）。** 本机按固定版本维护共享技能，旧的纯展示记录没有 `revision`，不参与加载。项目清单由 `effectiveChatSkills` 按代号选当前普通项目的版本，其次选个人版本。个人聊天只取个人版本。插件、待生效安装和其他项目均不参与。共享技能不会复制到每个项目，也不因项目存在同名安装而移除。[同名技能交给 Codex 原生处理](../../conversation-execution/README.md#公共技能和项目技能)。

项目受管清单是本目录已安装版本的引用数组，记录链接目标字符串的 SHA-256 摘要 `linkHash`。清单须为服务账号持有的私有普通文件，大小不超过 8 MiB。软链接名称取安全技能代号。未登记的目录保留原状，与待安装技能同名时不自动覆盖。安装器核验链接的实际目标，不能只凭同名清单接管用户已有目录。

每项包含 `skillCode`、`source`、`version`、`sourceCommit`。托管项另有 `skillId`，外部项另有 `repositoryItemId`，并在安装快照中存在有效摘要时带上 `contentHash`。`compareSkills` 将目标引用与本地受管清单直接比较，输出 `SkillChangePlan`。本机 Codex 保留完整生效清单用于授权和故障跟踪，实际链接计划只包含通过核验的目标，排除待重试项。计划保留本次比对的 `changeToken`，新增项给出目标引用，移除项给出本地引用，更新和替换项同时保留 `current` 与 `target`。任一清单出现重复代号时检查失败。

| 比对结果 | 待处理操作 |
| --- | --- |
| 只在生效清单中 | `add` 新增 |
| 来源及作品或卡片相同，但本地条目损坏、版本或固定提交变化，或目标给出的摘要与本地不符 | `update` 更新 |
| 同代号更换来源渠道、托管作品或外部市场卡片 | `replace` 替换 |
| 只在本地受管清单中 | `remove` 移除 |
| 固定引用相同，文件检查通过，即使从项目回退到个人 | 无操作 |

**确认仅对当前目录生效。** 本机 Codex 完成项目技能准备后，即使少数条目已被安全隔离，仍可在可用清单和异常状态成功保存后确认。`SkillChangeMarker.acknowledge` 复核用户身份和用户标记。用户不存在或标记已过期时不确认。复核通过后，非空值通过原子重命名写入当前目录，用户标记为空时移除旧标记。

项目的 `.change-token` 仅代表本地准备进度，未恢复的故障继续单独重试。仅凭标记无法证明 Codex 已发现、模型已读取或实际使用了某项技能。

例如，用户在项目 A 升级技能，项目 B 下次检查也会看到用户标记变化。B 的受管清单若未受影响，可单独确认，A 仍需按自己的目录核对。

## 本机项目技能安装

**第三阶段 · 安装和核验（本机 Codex 已实现）。** 系统技能在服务进程使用的 `$CODEX_HOME/skills/` 中维护共享软链接，默认目录为 `~/.codex/skills/`。同机共用该 Codex 主目录的用户共享这些技能。部署多台机器时，每台独立核验自己的链接与进度。个人聊天与普通项目均使用各自实体目录下的 `.agents/skills/`。新聊和续聊在派发前准备，已派发的回合恢复仅核对上游状态。

| 目录 | 保存内容 |
| --- | --- |
| `<skill_repo_dir>/<登录用户名>/<来源>/<安全技能代号>/v<版本号>/` | 远端 `installed/shared` 的长期完整克隆中的[安装分支目录](#已安装技能目录)，随分支快进而变化 |
| `<skill_repo_dir>/_system/<来源编码>/<安全技能代号>/v<版本号>/` | 系统安装的版本目录，由服务端按有效安装定位 |
| `<skill_repo_dir>/.git/agent-server-skills/<SHA-256>/` | 为聊天按需发布的固定版本快照。目录键由安装相对路径、文件树中的名称、模式和 Git 对象 ID 共同计算 |
| `$CODEX_HOME/skills/agent-server-<安全技能代号>` | 系统受管软链接指向已核验的固定快照。保留其他宿主技能，仅管理本服务登记的链接 |
| `<canonical>/.agents/skills/<安全技能代号>` | 项目受管软链接指向固定快照，仅对应当前项目获准使用的项目或个人版本 |

1. **定位来源。** `createSkillSource` 复核用户、项目和生效安装引用，检查长期克隆的归属、官方远端、`installed/shared` 分支和跟踪引用。用户或项目授权问题、数据库异常、取消信号不得作为单项故障跳过。
2. **固定版本。** `verifySkillTrees` 每批核对至多 64 个目录。新快照优先复制与提交一致的工作树文件，支持写时复制，不用硬链接。工作树文件缺失、损坏或被修改时，可用已核验的本地 Git 对象重建到独立暂存目录，保留原工作树。`skillSnapshot` 校验暂存内容后用重命名发布。相同路径和内容复用通过校验的目录，路径相同但内容不同会得到新快照。快照文件只读，目录限服务账号访问。若主快照受损，保留原件并尝试一个固定的备用摘要目录。两者均不安全时隔离该项。
3. **核验内容。** 对照安装分支提交逐文件核对内容及可执行位，拒绝包内软链接、缺失或额外文件。外部技能及通过 Git 新生效的托管技能另核对安装记录的 `contentHash`。旧托管记录无摘要时仍校验安装分支文件树和源码。安装记录的 `sourceCommit` 标识源码提交，安装分支有自己的提交。
4. **维护共享链接。** `syncSystemLinks` 核验共享目录的真实路径和文件系统身份。修改前在 `installed.json` 保存新旧目标摘要与待处理状态，完成后复查链接并更新清单。遇到中断按清单重新核对。已有文件或无法确认归属的链接不能接管。复核系统标记后确认本机进度。卸载最后一项仍要移除旧链接并更新标记。若此时新机器尚无克隆及本机系统状态目录，则空清单无需建目录。
5. **维护项目链接。** `stageAvailableSkills` 更新受管链接。清单保存固定引用及链接目标摘要，清空所有受管项后移除清单。中断时按 `.agent-server-skills.pending.json` 中的新旧目标摘要核对本地状态，下次按重新授权的计划恢复。项目自有文件保留。
6. **确认发现结果。** 按实际工作目录核对 Codex 发现的条目。发现故障时按下述规则隔离并复查。无法安全完成时停止派发，不凭旧清单继续执行。

**并发范围。** 仓库读锁只用于读取、核验和准备快照。发布后的快照不随工作树变化，其他项目可在当前回合运行期间刷新仓库。切换共享链接须等待本机使用该版本的回合释放，切换项目链接须等待该项目的在用回合释放。进程内保护以单一服务进程独占维护克隆、版本快照和受管链接为前提，无法阻止其他进程或节点改写。历史版本快照尚未自动回收，需评估本机磁盘使用量。

## 异常技能隔离与恢复

**先核对原生发现。** 共享目录和项目目录分别使用 Codex 返回的 `user`、`repo` 作用域。若同名时 `skills/list` 只返回一个版本，按实际返回的作用域和路径核验。若两个版本均启用，保留用户原文，平台不追加该名称的 `type: "skill"` 输入，也不通过只读工具授权该名称。共享技能未发现且无同名条目、路径异常或作用域不符时，重新发现后仍无法核验则阻止派发。下表说明项目技能的隔离规则。

| 失败阶段 | 处理规则 |
| --- | --- |
| 来源与版本 | `acquireAvailable` 分开返回可用快照和失败项。可刷新时至多尝试一次安全刷新。仍无法取得或校验来源的条目标记为 `SKILL_SOURCE_UNAVAILABLE` 或 `SKILL_SOURCE_INVALID`，不改用市场最新版本。 |
| 项目链接 | 已登记的受管链接缺失时重建。正式受管清单有 `linkHash` 且服务账号持有的链接发生偏移时，仅在实际目标与本次观察到的偏移一致时修复，不跟随链接读取目标。只有中断记录时须匹配记录中的目标摘要。未登记的同名目录、普通文件或链接保留，记录 `SKILL_NAME_CONFLICT`。创建或替换链接重试一次仍失败时记录 `SKILL_INSTALL_FAILED`。 |
| 原生发现 | 受管项被禁用或内容无效时记录 `SKILL_INVALID`，强制刷新后仍缺失时记录 `SKILL_NOT_FOUND`，名称冲突时记录 `SKILL_NAME_CONFLICT`。无关的原生诊断仅记日志。 |
| 整份清单不可用 | 请求超时、被拒绝或响应超限时重试一次。连接仍可用但重试仍失败时，暂时撤下本次无法核验的受管链接，按未发现记录。只有随后取得可核验的发现结果并确认无残留、无同名回退，普通聊天才可继续。 |

**继续执行的条件。** 单项失败后仅撤下该项受管链接，保留数据库中的安装和其他正常技能。重新检查剩余目标。若仍能发现应排除的受管项、可能回退到同名原生技能，或无法确认链接归属，则本轮停止。明确点名仍不可用的受管项时也不派发。[聊天提示与事件](../../conversation-execution/README.md#技能异常与重试)

**重试与通知。** 项目私有文件 `.agent-server-skill-errors.json` 按技能记录固定引用、错误码、重试次数、首次和最近失败时间、下次重试时间与通知标记，不授予访问权限。同一引用与故障首次失败后下轮可重试，后续间隔为 1 分钟、5 分钟、30 分钟，之后每次 30 分钟。在后续回合检查到期，显式点名、选版变化或发现缓存失效可提前复查。对同一故障避免重复提示，恢复后移除该项并提示已恢复。无故障时移除异常文件。

局部重试前先按上次发现时保存的文件指纹复核其他正常入口。文件有变动时重新核验来源，避免把改动后的内容直接当作原版本。显式点名时也会先检查对应缓存文件，必要时进入修复流程。

[版本校验与链接证据](#实现证据) · [原生发现、点名和只读工具](../../conversation-execution/README.md#本机-codex-如何加载)

## 已安装技能目录

`installed/shared` 分支根目录下，个人和项目安装按登录用户名分目录，如 `alice.chen/`。个人安装按 `user_id` 查询 `users.username`。项目安装核对项目的 `directory_owner_id` 和 `owner_user_id` 一致后，使用项目所有者的登录用户名。保留用户名中的点号。权限、安装归属和任务关联仍按用户或项目 ID 校验。

完整路径为 `<登录用户名>/<来源>/<安全技能代号>/v<版本号>/SKILL.md`。代号不超过 128 个字符且匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$` 时原样使用，否则用 `~` 加代号的 SHA-256 小写十六进制摘要。内部市场分支和安装分支使用同一代号编码。技能安装匹配仍使用 `package_code`，任务仍按 `package_key` 识别作品或卡片。

| 安装入口 | 登录用户 `alice.chen` 的文件路径 |
| --- | --- |
| 我的技能 | `alice.chen/mine/meeting-notes/v2/SKILL.md` |
| 官方市场，来源代号 `official-skill` | `alice.chen/official-skill/meeting-notes/v2/SKILL.md` |
| 外部市场，来源代号 `openai` | `alice.chen/openai/meeting-notes/v2/SKILL.md` |

[系统安装](#系统安装技能)使用独立的 `_system/` 目录。个人或项目的外部技能写入官方分支后，`finishGitOperation` 在安装任务中记录 `payload.installedRepository = "official"`。当前外部安装的旧完成记录缺少该标记时，启动会按固定版本补写，成功后正常重启跳过。保留本地旧安装副本和来源历史。仅凭旧本地记录不能删除官方同路径目录。登录用户名、来源、代号及版本相同的个人和项目安装共用目录。回填生效安装和恢复待处理安装时重算目标路径，保留请求顺序。新目录就绪后，清理前复核旧目录的归属、有效安装和待处理安装引用。详见[回填与核对](../../../development/本地开发.md#已安装技能目录回填)和[实现证据](#实现证据)。

托管作品的发布和安装共用部分接口，详见[托管发布和安装](../packages/README.md#能力目录)。

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 插件安装、更新和卸载 | `GET /plugins/installations` 查询个人安装，可按 `scope=project`、`scope=system` 和 `scope=effective` 分别查项目、系统和生效记录。指定项目可传 `projectId`。托管安装使用 `PUT` 或 `DELETE /plugins/{id}/installation`，外部安装通过 `GET /market/plugin-installations` 查询，按下述市场卡片接口操作。 | `PluginInstallation`、`PluginInstallGitOperation`、`ChangeManagedPackageInstallation`、`ChangeRepositorySkillInstallation`、`ReconcileSkillInstallOperation` | [EPluginInstallGit、EInstallProjection](#实现证据) |
| 系统安装清单及候选 | 平台管理员通过 `GET /admin/skills/system` 或 `GET /admin/plugins/system` 查询对应类型的 `view=installed`（默认）或 `market`。支持 `keyword`、`sourceCode`、`status`、`page`、`pageSize`，每页默认 10、最多 100 条。市场视图中 `available` 含可替换来源，`installed` 含可升级项，`upgrade` 只含同卡片更高版本，默认 `all`。单独传逗号分隔的 `itemIds` 可批量查询最多 100 张市场卡片的系统安装状态。 | `ReadSystemSkillDirectory`、`ManageSourceAccessByApi` | [ESystemSkillDirectory、ESystemPluginInstallation](#实现证据) |
| 系统技能及插件源码 | `GET /admin/skills/system/files` 或 `GET /admin/plugins/system/files` 传已安装的 `revision`，或候选的 `itemId` 和 `commit`。读取后复核管理员和固定引用。官方版本另核对官方来源仍启用且仓库绑定未变。外部已安装版本从本地裸仓读取，卡片下架后仍可按固定引用查看。 | `ReadSystemSkillFiles` | [ESystemSkillWrites、ESystemPluginInstallation](#实现证据) |
| 系统安装、升级和替换 | `PUT /admin/skills/system` 提交 `skillCode`、完整的 `candidate` 和 `expectedRevision`。 | `InstallSystemSkill`、`GuardSystemSkillInstallation` | [ESystemSkillWrites](#实现证据) |
| 系统卸载 | `DELETE /admin/skills/system` 提交 `skillCode` 和 `expectedRevision`，仅撤销对应系统安装。 | `RemoveSystemSkill`、`GuardSystemSkillInstallation` | [ESystemSkillWrites](#实现证据) |
| [系统插件安装、升级和替换](#系统安装插件) | `PUT /admin/plugins/system` 复用 `skillCode` 表示插件代号，提交完整的 `candidate` 和 `expectedRevision`。候选中包含清单版本、整包摘要和内置技能。 | `InstallSystemPlugin`、`GuardSystemSkillInstallation` | [ESystemPluginInstallation](#实现证据) |
| 系统插件卸载 | `DELETE /admin/plugins/system` 提交 `skillCode` 和 `expectedRevision`，仅撤销对应系统插件。 | `RemoveSystemPlugin`、`GuardSystemSkillInstallation` | [ESystemPluginInstallation](#实现证据) |
| 后台查询用户安装插件 | 平台管理员用 `GET /admin/plugins/installations` 按用户、插件代号、安装名称或项目名搜索，按位置、来源筛选，分页与用户安装技能一致。只读返回个人与项目安装，按版本或安装快照提供清单版本 `packageVersion` 和内置技能数 `skillCount`，不返回源码。 | `ReadAdminSkillInstallations`、`PluginInstallation`、`ManageSourceAccessByApi` | [EAdminSkillInstallations](#实现证据) |
| 后台查询用户安装技能 | `GET /admin/skills/installations` 仅供平台管理员查询。按个人账号或未移除的普通项目所有者逐条列出当前安装，排除系统预装和插件。可用 `keyword` 搜索用户名、显示名、技能代号、安装时的名称或项目名，按 `scope`（user、project）和 `source`（mine、market、repository）筛选。`page` 从 1 开始，`pageSize` 默认 10，最大 100。返回 `items` 和 `total`，安装时间和主键均按降序排列。 | `ReadAdminSkillInstallations`、`SkillInstallation`、`ManageSourceAccessByApi` | [EAdminSkillInstallations](#实现证据) |
| [插件变更与仓库核验](#插件变更与仓库核验) | 内部调用。系统、个人和项目的安装变更按归属写入标记。授权回合按所有者、项目、项目类型与两个标记核验插件，并按范围保存进度。 | `UserResourceChange`、`MarkPluginChange`、`VerifyPluginCheckout`、`AcknowledgePluginChange` | [EUserResourceChange、EPluginCheckout](#实现证据) |
| [插件目录回填及修复](../../../development/本地开发.md#已安装插件目录回填) | 启动时按生效记录补写旧的外部插件安装。核验失败时只修复当前授权范围内的固定版本。 | `ReconcileSkillInstallOperation`、`RepairPluginProjection`、`PluginInstallGitOperation` | [EPluginRepair、EPluginInstallGit](#实现证据) |
| [技能变更与本地确认](#技能变更与本地确认) | 内部调用。系统变更更新 `_system` 标记，个人或项目变更更新所有者标记。按共享目录与项目目录分别核验和确认。 | `UserResourceChange`、`UserHasResourceChanges`、`MarkSkillChange`、`ReadSkillChangeTokens`、`AcknowledgeSkillChange` | [EUserResourceChange、ESystemSkillChanges、ESkillChangeMarker](#实现证据) |
| [聊天技能选版及差异计算](#技能变更与本地确认) | 内部调用。以作业所有者和可选普通项目 ID 查询固定引用，按技能代号与当前目录受管清单比较，返回待处理项。 | `SkillInstallation`、`PlanChatSkillChanges` | [EChatSkillPlan](#实现证据) |
| [本机项目技能安装](#本机项目技能安装) | 本机 Codex 以授权的用户、项目、固定版本引用和实体目录为输入，核验长期克隆，发布固定快照并分别维护共享与项目软链接、受管清单和标记。 | `SkillInstallation`、`PrepareLocalProjectSkills`、`AcknowledgeSkillChange` | [EChatSkillFiles、EChatSkillSnapshot、EChatSkillLinks](#实现证据) |
| [异常技能隔离与恢复](#异常技能隔离与恢复) | 按当前选版、项目故障记录和本轮点名决定复查范围。安全隔离后保存可用清单与重试状态，按需发送状态提示。 | `PrepareLocalProjectSkills`、`IsolateProjectSkillFailures` | [EChatSkillIsolation](#实现证据) |
| [项目详情 · 已装技能](../../product-interaction/README.md)及有效安装查询 | `GET /skills/installations?scope=effective`，可附加 `&projectId=<本人项目ID>`。同一 `skillCode` 优先选指定项目、个人、系统，未指定项目时排除项目安装。`items` 每项含 `skillCode`、`scope`、`source`，仅项目项含 `projectId`。托管项另含 `version`、`commit`，外部项另含 `itemId`、`version`、`commit`，系统项无额外字段。项目页按清单匹配独立技能，排除插件内置技能及浏览器本地记录。 | `ReadManagedPackageDirectory`、`SkillInstallation` | [EEffectiveInstallations](#实现证据) |
| 同代号技能或插件替换 | `PUT /skills/{id}/installation`、`PUT /plugins/{id}/installation` 和 `PUT /market/items/{id}/installation`。个人或指定项目内更换来源时返回 HTTP 409（`SKILL_INSTALL_REPLACEMENT_REQUIRED`），`error.details.skillReplacement` 给出[位置、代号、双方来源和版本](#安装位置与代号)。确认后在原请求体带回 `replacementToken`。托管技能卸载可带 `expectedSource` 和 `expectedCommit`，不匹配时返回 `MARKET_INSTALLATION_CHANGED`。官方来源不可用时仍可卸载托管技能和插件，清理任务保留到可重试时处理。 | `ChangeManagedPackageInstallation`、`ChangeRepositorySkillInstallation`、`ConfirmSkillReplacement`、`OneSkillPerScopeAndCode` | [ESkillReplacement、EInstallProjection](#实现证据) |
| 外部安装清单 | `GET /market/skill-installations` 和 `GET /market/plugin-installations` 分别返回 `skillCode` 和 `pluginCode`，安装及更新响应也按作品类型返回代号。两个字段在协议中可选。`scope=project` 的记录关联项目，带 `projectId` 和 `projectName`。详情与操作使用 `itemId` 和安装位置定位。 | `ReadRepositorySkillInstallation` | [ERepositoryInstall](#实现证据) |
| 外部技能安装、更新和卸载 | `GET /market/skill-installations`、`GET /market/items/{id}/installation/sources` 查询所选位置及其固定源码，`GET /market/items/{id}/installation/download` 下载已安装 ZIP。项目位置加 `projectId`。`PUT` 或 `DELETE /market/items/{id}/installation` 安装或卸载，`POST /market/items/{id}/installation/refresh` 主动更新。首次安装选最新已同步版本，重复安装保留原版本。安装、更新、已安装源码读取和下载均[核验固定提交及内容摘要](#仓库选择与来源停用)，安装与更新写入官方技能仓库后生效。外部技能和插件安装、更新时可提交页面所见的 `expectedVersion`。若当前卡片版本或实际安装版本与之不符，返回 `409 MARKET_ITEM_CHANGED`，包括复用待处理安装任务的情况。 | `ReadRepositorySkillInstallation`、`ChangeRepositorySkillInstallation`、`ReadInternalMarketVersion` | [EMarketApi](../market/README.md#实现证据) · [ERepositoryInstall、EInstallProjection](#实现证据) |
| [系统写入与失败恢复](#系统安装写入与失败恢复) | 系统安装、升级、替换、系统插件回填或修复时，记录目标目录和推送信息，失败或过期时复核并清理。 | `InstallSystemSkill`、`InstallSystemPlugin`、`ReconcileSkillInstallOperation`、`JournalSystemInstallation` | [ESystemInstallJournal](#实现证据) |
| 技能和插件安装投影与恢复 | `SkillInstallSync.run`、`SkillInstallSync.backfill`、`SkillInstallSync.recover`。按位置、代号与来源核对安装意图，写入官方技能仓库 `installed/shared` 或官方插件仓库 `installed/plugins` 的 `<登录用户名>/<来源>/<安全技能代号>/v<版本号>/` 后激活安装。启动时回填生效版本，按原顺序恢复待处理安装，核实归属和引用后清理旧路径。 | `ReconcileSkillInstallOperation`、`ResolveSkillInstallationPath`、`GuardSkillGitProjection` | [EInstallProjection、EInstallPath、EInstallConcurrency](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| ESystemSkillDirectory | 平台管理员访问、候选与已安装版本、来源状态、跨来源替换和按卡片统计系统安装。 | [后台路由](../../../../apps/agent-server/src/transport/http/api.ts) · [接口校验](../../../../apps/agent-server/src/transport/http/system-skills.ts) · [目录与候选](../../../../apps/agent-server/src/adapters/persistence/system-skill-directory.ts) · [卡片限制](../../../../apps/agent-server/src/adapters/persistence/market-card-references.ts) · [目录与删除保护用例](../../../../apps/agent-server/test/system-skill-directory.test.ts) |
| ESystemInstallJournal | 系统推送前登记写入意图。生效时完成意图，失败或中断时按仓库、树对象和安装引用复核，排除无修订的展示记录和未写入官方仓库的旧副本。 | [任务模型](../../../../apps/agent-server/schema/model/package-install-git-operations.json) · [系统写入记录](../../../../apps/agent-server/src/modules/managed-skills/system-install-journal.ts) · [租约、崩溃恢复和仓库变更测试](../../../../apps/agent-server/test/system-install-journal.test.ts) · [系统清理](../../../../apps/agent-server/src/modules/managed-skills/system-install-cleanup.ts) · [系统安装](../../../../apps/agent-server/src/adapters/persistence/system-skills.ts) · [系统插件修复与回填](../../../../apps/agent-server/src/modules/managed-plugins/plugin-repair.ts) · [安装恢复](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [系统插件安装测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts) |
| ESystemSkillWrites | 读取固定源码，安装生效前复核管理员、当前安装修订、市场版本和仓库，旧目录由 Git 清理任务回收。 | [系统清理任务](../../../../apps/agent-server/src/modules/managed-skills/system-install-cleanup.ts) · [旧路径清理与恢复用例](../../../../apps/agent-server/test/system-install-cleanup.test.ts) · [协议](../../../../packages/protocol/src/system-skills.ts) · [系统安装与源码](../../../../apps/agent-server/src/adapters/persistence/system-skills.ts) · [安装分支路径](../../../../apps/agent-server/src/modules/managed-skills/install-paths.ts) · [Git 校验](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [目录复用测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) · [新旧路径加载测试](../../../../apps/agent-server/test/skill-source.test.ts) · [仓库与刷新](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [安装、升级、替换与卸载用例](../../../../apps/agent-server/test/system-skill-management.test.ts) |
| ESystemPluginInstallation | 系统插件按发布版本或同步明细选择候选，固定整包，在官方插件仓库清理旧目录。 | [接口](../../../../apps/agent-server/src/transport/http/api.ts) · [协议](../../../../packages/protocol/src/system-skills.ts) · [目录查询](../../../../apps/agent-server/src/adapters/persistence/system-skill-directory.ts) · [整包核验与安装](../../../../apps/agent-server/src/adapters/persistence/system-skills.ts) · [仓库选择](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [清理任务](../../../../apps/agent-server/src/modules/managed-skills/system-install-cleanup.ts) · [队列约束](../../../../apps/agent-server/schema/model/package-install-git-operations.json) · [外部同步及系统安装](../../../../apps/agent-server/test/plugin-source-sync.test.ts) · [官方安装及目录隔离](../../../../apps/agent-server/test/plugin-install-projection.test.ts) · [成员系统清单和生效修订](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) |
| ESystemSkillChanges | 系统与用户标记独立维护。核验共享目录链接及固定快照，由 Codex 处理同名技能。 | [系统同步](../../../../apps/agent-server/src/modules/managed-skills/system-skill-sync.ts) · [共享链接](../../../../apps/agent-server/src/adapters/providers/codex/system-skill-links.ts) · [共享链接用例](../../../../apps/agent-server/test/system-skill-links.test.ts) · [目录配置](../../../../apps/agent-server/src/modules/managed-skills/runtime.ts) · [标记生成](../../../../apps/agent-server/src/modules/managed-skills/resource-changes.ts) · [领取作业](../../../../apps/agent-server/src/adapters/persistence/executions.ts) · [版本和标记用例](../../../../apps/agent-server/test/system-chat-skills.test.ts) · [系统路径、发现与移除用例](../../../../apps/agent-server/test/skill-source.test.ts) |
| EPluginCheckout | 新回合授权后异步核验系统与当前项目的固定版本，按范围保存确认和异常。 | [回合触发](../../conversation-execution/sources.md) · [服务装配](../../../../apps/agent-server/src/market-runtime.ts) · [选版与授权](../../../../apps/agent-server/src/modules/managed-plugins/plugin-selection.ts) · [本地目录核验](../../../../apps/agent-server/src/modules/managed-plugins/plugin-checkout.ts) · [刷新与重试](../../../../apps/agent-server/src/modules/managed-plugins/plugin-change-resolver.ts) · [本地进度](../../../../apps/agent-server/src/modules/managed-plugins/plugin-progress.ts) · [仓库测试](../../../../apps/agent-server/test/plugin-checkout.test.ts) · [核验测试](../../../../apps/agent-server/test/plugin-change-resolver.test.ts) · [聊天测试](../../../../apps/agent-server/test/plugin-chat-trigger.test.ts) |
| EPluginRepair | 系统插件按修订恢复，个人和项目插件沿用安装任务。回填和修复保留有效安装及其变更标记。 | [启动入口](../../../../apps/agent-server/src/server.ts) · [启动回填](../../../../apps/agent-server/src/installed-skill-recovery.ts) · [系统插件回填及定向修复](../../../../apps/agent-server/src/modules/managed-plugins/plugin-repair.ts) · [个人与项目安装恢复](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [修复测试](../../../../apps/agent-server/test/plugin-repair.test.ts) · [旧目录保护测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts) |
| EUserResourceChange | 标识和资源类型唯一。安装或卸载生效时，安装记录和系统或所有者标记在同一事务提交。外部市场的 `install` 和 `refresh` 共用 `installPublished`。 | [共享模型](../../../../apps/agent-server/schema/model/user-resource-changes.json) · [标记写入](../../../../apps/agent-server/src/modules/managed-skills/resource-changes.ts) · [外部市场安装入口](../../../../apps/agent-server/src/adapters/persistence/repository-skill-installations.ts) · [安装生效](../../../../apps/agent-server/src/modules/managed-skills/install-state.ts) · [卸载与恢复](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [直接卸载](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [项目移除](../../../../apps/agent-server/src/adapters/persistence/projects.ts) · [变更与回滚用例](../../../../apps/agent-server/test/skill-change-writes.test.ts) |
| ESkillChangeMarker | 按隔离安装目录核对处理进度，复核标记防止过期确认。 | [受管清单及文件核对](../../../../apps/agent-server/src/adapters/providers/codex/skill-location.ts) · [目录与标记](../../../../apps/agent-server/src/modules/managed-skills/skill-change-marker.ts) · [比对与确认用例](../../../../apps/agent-server/test/skill-change-marker.test.ts) · [环境判断](../../../../apps/agent-server/src/modules/managed-skills/skill-change-resolver.ts) · [处理流程用例](../../../../apps/agent-server/test/skill-change-resolver.test.ts) |
| EChatSkillPlan | 个人与项目按代号选版，直接对照项目受管清单，输出四类差异。 | [聊天选版](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [查询及权限用例](../../../../apps/agent-server/test/effective-chat-skills.test.ts) · [差异计算](../../../../apps/agent-server/src/modules/managed-skills/skill-change-plan.ts) · [差异用例](../../../../apps/agent-server/test/skill-change-plan.test.ts) |
| EChatSkillFiles | 按生效引用定位安装分支中的用户或系统版本目录，对照已提交文件树核验实际内容，仓库读写在进程内协调。 | [授权与来源](../../../../apps/agent-server/src/modules/managed-skills/skill-source.ts) · [安装摘要](../../../../apps/agent-server/src/modules/managed-skills/skill-source-digest.ts) · [文件核验](../../../../apps/agent-server/src/modules/managed-skills/skill-source-tree.ts) · [批量核验测试](../../../../apps/agent-server/test/skill-source-tree.test.ts) · [长期克隆](../../../../apps/agent-server/src/modules/managed-skills/installed-checkout.ts) · [来源与并发测试](../../../../apps/agent-server/test/skill-source.test.ts) |
| EChatSkillSnapshot | 按路径和文件树发布快照，复用前校验。工作树缺失或不安全时可从已提交对象恢复，仓库刷新不改写在用快照。 | [快照发布](../../../../apps/agent-server/src/modules/managed-skills/skill-source-snapshot.ts) · [本地 Git 对象读取](../../../../apps/agent-server/src/modules/managed-skills/installed-checkout.ts) · [选择与释放读锁](../../../../apps/agent-server/src/modules/managed-skills/skill-change-resolver.ts) · [并发、文件损坏与快照复用测试](../../../../apps/agent-server/test/skill-source.test.ts) |
| EChatSkillIsolation | 逐项辨别故障，保存项目重试状态并复查隔离结果，剩余项可用后确认进度。 | [项目准备](../../../../apps/agent-server/src/adapters/providers/codex/project-skills.ts) · [发现与复核](../../../../apps/agent-server/src/adapters/providers/codex/skill-loader.ts) · [重试状态](../../../../apps/agent-server/src/modules/managed-skills/skill-failure-state.ts) · [状态文件用例](../../../../apps/agent-server/test/skill-failure-state.test.ts) · [原生诊断及同名冲突用例](../../../../apps/agent-server/test/codex-skill-loader.test.ts) · [隔离与恢复用例](../../../../apps/agent-server/test/codex-project-skills.test.ts) |
| EChatSkillLinks | 仅改动受管链接，保护项目自有文件。按归属修复链接，等待活跃回合释放后才切换版本。 | [项目准备](../../../../apps/agent-server/src/adapters/providers/codex/project-skills.ts) · [软链接操作](../../../../apps/agent-server/src/adapters/providers/codex/skill-installer.ts) · [安装和恢复用例](../../../../apps/agent-server/test/codex-skill-installer.test.ts) · [回合保护测试](../../../../apps/agent-server/test/codex-project-skills.test.ts) |
| EAdminSkillInstallations | 请求和返回前复核平台管理员，按技能或插件类型限定查询，项目按所有者归属，托管名称取固定版本，外部名称与来源取安装快照。列表只读，不返回源码或完整元数据。 | [后台鉴权](../../../../apps/agent-server/src/transport/http/api.ts) · [查询参数与复核](../../../../apps/agent-server/src/transport/http/admin-skill-installations.ts) · [安装查询](../../../../apps/agent-server/src/adapters/persistence/admin-skill-installations.ts) · [协议](../../../../packages/protocol/src/managed-skills.ts) · [接口用例](../../../../apps/agent-server/test/admin-skill-installations.test.ts) |
| EPluginInstallGit | 插件安装位置、固定版本、仅预览包的终止处理、Git 队列、仓库停用时卸载与清理重试。 | [仅预览包、同路径回填和安装身份核验](../../../../apps/agent-server/test/public-install-routing.test.ts) · [失败与重试](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [作品共享模型](../../../../apps/agent-server/schema/model/managed-packages.json) · [共享安装队列](../../../../apps/agent-server/schema/model/package-install-git-operations.json) · [同代号任务与路径租约隔离测试](../../../../apps/agent-server/test/skill-install-git-operations.test.ts) · [按类型限定记录](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [托管接口](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [外部接口](../../../../apps/agent-server/src/transport/http/market.ts) · [安装源码校验](../../../../apps/agent-server/src/modules/managed-skills/install-source.ts) · [服务启动](../../../../apps/agent-server/src/main.ts) · [恢复](../../../../apps/agent-server/src/server.ts) · [插件安装测试](../../../../apps/agent-server/test/managed-plugin-http.test.ts) · [同仓库安装隔离测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts) · [插件镜像及安装目录测试](../../../../apps/agent-server/test/plugin-source-sync.test.ts) |
| ERepositoryInstall | 外部安装保留本地提交和安装元数据，主动更新仅影响所选位置，事务提交后的清理失败不改变卸载结果。 | [源码、下载与安装接口](../../../../apps/agent-server/src/transport/http/market.ts) · [卸载与重试测试](../../../../apps/agent-server/test/public-install-routing.test.ts) · [本地裸仓与安装](../../../../apps/agent-server/test/public-market-runtime.test.ts) · [固定文件读取](../../../../apps/agent-server/src/modules/managed-skills/install-source.ts) · [列表响应协议](../../../../packages/protocol/src/market.ts) · [外部技能与插件安装仓储](../../../../apps/agent-server/src/adapters/persistence/repository-skill-installations.ts) · [仓库技能读取](../../../../apps/agent-server/src/modules/marketplace/repository-skill-files.ts) · [版本请求协议](../../../../packages/protocol/src/managed-skills.ts) · [版本冲突、代号、项目名及文件摘要测试](../../../../apps/agent-server/test/market-http.test.ts) · [安装摘要及待处理任务测试](../../../../apps/agent-server/test/repository-skill-install-git.test.ts) · [摘要算法](../../../../apps/agent-server/src/modules/managed-skills/skill-source-digest.ts) |
| EEffectiveInstallations | 系统技能默认空列表，排除无元数据的系统占位记录。按技能代号合并指定项目、个人及系统预装，校验项目权限，返回各来源固定引用 | [建库](../../../../apps/agent-server/schema/index.mjs) · [启动校验](../../../../apps/agent-server/src/adapters/persistence/initialize.ts) · [重启和同名安装用例](../../../../apps/agent-server/test/system-skill-installations.test.ts) · [createManagedSkillApi](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [ManagedPackageRepository.effectiveInstallations](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [effectiveSkillInstallationsSchema](../../../../packages/protocol/src/managed-skills.ts) · [权限、选择优先级和卸载用例](../../../../apps/agent-server/test/managed-skill-http.test.ts) |
| ESkillReplacement | 安装代号规范化、同一位置的唯一约束、跨来源确认、更新原记录及并发保护 | [代号提取](../../../../apps/agent-server/src/modules/managed-skills/validate-source.ts) · [目标与确认校验](../../../../apps/agent-server/src/modules/managed-skills/install-target.ts) · [生效记录](../../../../apps/agent-server/src/modules/managed-skills/install-state.ts) · [安装协议](../../../../packages/protocol/src/managed-skills.ts) · [错误明细](../../../../packages/protocol/src/index.ts) · [协议用例](../../../../packages/protocol/test/skill-replacement.test.ts) · [数据约束用例](../../../../apps/agent-server/schema/skill-installations.test.mjs) · [插件跨来源确认](../../../../apps/agent-server/test/managed-plugin-storage.test.ts) · [跨来源与时序用例](../../../../apps/agent-server/test/skill-install-replacement.test.ts) |
| EInstallPath | 按登录用户名、来源、代号和版本区分安装目录，回填并核验旧路径归属及引用 | [项目所有者](../../../../apps/agent-server/src/adapters/persistence/project-skill-owner.ts) · [目录解析与旧路径归属](../../../../apps/agent-server/src/modules/managed-skills/install-paths.ts) · [路径格式](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [引用检查](../../../../apps/agent-server/src/modules/managed-skills/install-state.ts) · [启动入口](../../../../apps/agent-server/src/server.ts) · [启动回填](../../../../apps/agent-server/src/installed-skill-recovery.ts) · [路径隔离和代号测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) · [回填、恢复和同名保护测试](../../../../apps/agent-server/test/skill-install-sync.test.ts) · [项目清理测试](../../../../apps/agent-server/test/project-skill-git-cleanup.test.ts) · [外部技能安装测试](../../../../apps/agent-server/test/repository-skill-install-git.test.ts) |
| EInstallConcurrency | 安装时草稿校验、Git 源码读取和安装目录写入或清理在事务外执行。按路径租约复核写入资格，撤销已生效时不再激活旧请求。 | [草稿与安装事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [固定来源读取](../../../../apps/agent-server/src/modules/managed-skills/install-source.ts) · [本地裸仓延迟初始化](../../../../apps/agent-server/src/modules/marketplace/public-git.ts) · [单次读取、插件清单及待生效引用清理用例](../../../../apps/agent-server/test/public-install-routing.test.ts) · [路径引用](../../../../apps/agent-server/src/modules/managed-skills/install-state.ts) · [路径租约](../../../../apps/agent-server/src/adapters/persistence/skill-install-git-operations.ts) · [领取、复核与补偿](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [推送前校验](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [慢速 Git、续租与撤销用例](../../../../apps/agent-server/test/skill-install-sync.test.ts) |
| EInstallProjection | 技能统一写入官方安装分支，外部快照仍从本地读取，插件写入官方插件分支，支持安装回填与清理重试 | [仓库装配](../../../../apps/agent-server/src/market-runtime.ts) · [技能运行配置](../../../../apps/agent-server/src/modules/managed-skills/runtime.ts) · [安装与清理行锁](../../../../apps/agent-server/src/adapters/persistence/skill-install-git-operations.ts) · [安装操作模型](../../../../apps/agent-server/schema/model/package-install-git-operations.json) · [同步服务](../../../../apps/agent-server/src/modules/managed-skills/install-sync.ts) · [跨来源安装和清理测试](../../../../apps/agent-server/test/public-install-routing.test.ts) · [托管技能卸载与延迟清理](../../../../apps/agent-server/test/skill-install-sync.test.ts) · [卸载接口测试](../../../../apps/agent-server/test/managed-skill-http.test.ts) |

**相关主题**　[外部技能和插件同步与版本](../sync/README.md) · [删除、归档与恢复](../lifecycle/README.md) · [专家与回合](../experts/README.md)
