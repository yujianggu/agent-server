# 市场来源与 Git 凭据

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

## 市场来源配置

平台管理员在「系统配置 → 市场来源配置」维护官方来源和仓库来源。新增时通过「官方类型」选择是或否，并从 `market_kinds` 字典选择所属市场。新库初始化时建立此字典，并预置 `skill`（skill市场）和 `plugin`（plugin市场）。已有库若缺少该字典，管理员可在「系统配置 → 数据字典」新建编码为 `market_kinds` 的平铺字典，添加以上两个值并启用字典和值。管理员可修改显示名称或停用某项，已有来源保留原编码。服务端在新增来源或变更所属市场时校验所选项有效。 [后台能力与入口](#能力目录)

### 来源删除条件

**官方来源不支持删除。** 该规则同时适用于技能和插件，不受启停状态、凭据配置或是否已有卡片、作品和安装的影响。平台管理员直接调用 `DELETE /admin/market/sources/{code}` 删除官方来源时，服务端返回 `409 MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN`，保留来源及其凭据。

平台管理员只能在[市场来源配置](../../product-interaction/admin-pages.md)中勾选仓库来源。统一来源查询返回两类来源的卡片总数 `skillCount`、已上架数 `publishedCount` 和当前的删除限制 `deletionBlocker`。这些字段由服务端按来源类型、当前关联和状态计算，普通市场不返回删除限制。多项限制同时存在时，只返回下表中最先命中的一项。

| `deletionBlocker` | 当前情况 | 处理方式 |
| --- | --- | --- |
| `official` | 来源类型为官方，始终返回此值 | 保留来源，可查看详情和修改配置 |
| `sync` | 仓库来源有排队或执行中的同步任务 | 等任务结束后刷新列表，重新核对 |
| `cards` | 来源下仍有关联卡片，包括草稿和已下架卡片 | 保留来源，核对关联卡片。仅下架卡片不会解除关联 |
| `history` | 仓库来源已写入本地 Git | 保留来源及对应分支。需要停止分发时可停用来源 |
| `null` | 本次查询未发现限制 | 可提交删除，服务端在删除事务内重新校验 |

仓库来源按编码单独提交，已知受限项不发送删除请求。删除成功后清除仓库来源配置及对应的排除名单。同步记录和远端仓库保留。若仅需暂停市场展示，可选择停用。

## 官方市场来源

新库建表后，`market_sources` 为空。平台管理员可在市场来源配置中新增官方来源，部署方也可导入。系统以 `source_type = 'official'` 和 `kind` 识别官方来源，每个市场最多一条。

首次接入时，先核对部署环境和仓库归属。本地开发可在 PostgreSQL 或 PGlite 空库建表后手动执行 `.agent-server/init-dev-data.sql`。脚本按下表创建缺失的官方来源，默认分支留空。脚本不包含 Git 凭据，导入后须在后台配置。已有同种类官方来源时，脚本保留其编码和名称，只在 Git 平台或仓库地址变化时更新记录。

| 本地脚本使用的来源编码 | 名称 | `kind` | 本地脚本配置的仓库地址（`git_provider = 'gitlab'`） |
| --- | --- | --- | --- |
| `official-skill` | 官方技能 | `skill` | `https://gitlab.chehejia.com/yuwujian/ai-coding-skills` |
| `official-plugin` | 官方插件 | `plugin` | `https://gitlab.chehejia.com/yuwujian/ai-coding-plugins` |

- **仓库选择。** 服务端每次执行托管 Git 操作，按 `kind` 从已启用的官方来源取 Git 平台和 HTTPS 仓库地址。托管源码只读写对应的私有远端。官方来源的默认分支可留空，填写后也不改变业务分支。
- **配置检查。** 新增、修改官方来源时必须提供 Git 平台和 HTTPS 仓库根地址。允许补齐历史空字段或修正无法用作仓库根地址的旧链接。缺少有效配置时，依赖该仓库的操作返回 `MARKET_OFFICIAL_SOURCE_UNCONFIGURED`，停用时返回 `MARKET_OFFICIAL_SOURCE_DISABLED`。两种情况均不回退到本地仓库。
- **绑定保护。** 官方技能和插件来源分别关联各自的市场卡片。存在市场卡片或对应市场的托管作品（含已归档作品）时，禁止变更所属市场或来源类型、替换已绑定的 Git 平台和仓库地址。托管安装及涉及官方仓库的待处理安装和清理任务也保护官方绑定。公开来源的同步、版本及纯本地安装与清理不占用官方仓库。外部来源一旦写入本地 Git，即使已删除全部卡片也不能删除该来源。保留来源代号可防止新来源接管已有的 `external/<来源代号>` 分支。 [市场来源与托管运行证据](#实现证据)

## 公开仓库来源

所有管理入口新增仓库来源时「在市场启用」默认关闭。已有来源和初始化脚本各自保留原启停配置。建议先同步并在后台核对卡片和文件，再决定是否启用。也可直接启用空来源。启停开关只控制普通市场分发，独立于任务进度和卡片上架状态。管理员在同步期间仅可单独修改该来源的 `enabled`。参见[公开来源与市场可见性](../sync/README.md#公开来源与市场可见性)。

公开来源仅读取上游，版本和安装目录存放在服务端本地 Git 裸仓。无需配置官方仓库或访问令牌。

## OpenAI 外部来源

本机开发脚本 `.agent-server/init-dev-data.sql` 补齐以下 GitHub 仓库来源，默认启用，分支为 `main`。两者均使用 `source_type = 'repository'`，匿名读取，保留原有官方私有仓库。脚本只登记来源，不执行同步或上架。

| 来源编码 | 名称 | 扫描目录 | 配置方式 |
| --- | --- | --- | --- |
| `openai-plugins` | OpenAI Plugins | [plugins/](https://github.com/openai/plugins/tree/main/plugins) | 仓库地址为 `https://github.com/openai/plugins`，插件根目录填 `plugins`。 |
| `openai-skills` | OpenAI Skills | [skills/](https://github.com/openai/skills/tree/main/skills) | 沿用[技能快照导入工具](../../../../apps/agent-server/src/adapters/persistence/seed-openai-skills.ts)的 `https://github.com/openai/skills/tree/main/skills`，根目录留空，避免重复拼接。 |

同一市场已有相应仓库地址或上述目录地址时，脚本保留其配置。编码或名称被其他来源占用时回滚整批。登记后可直接在「系统配置 → 市场来源配置」分别发起同步。

## 官方仓库凭据与连接测试

平台管理员新增官方 GitLab 或 GitHub 私有仓库时，须提交 Git 用户名和访问令牌（Access Token）。服务端以 AES-256-GCM 加密，密文与来源编码、来源类型、所属市场、Git 平台和规范仓库地址绑定。接口仅用 `credentialConfigured` 表示凭据配置状态。已配置且绑定未变时，编辑留空保留原凭据。更换绑定不得复用旧凭据，转为外部来源时清除密文。

- **官方来源。** 读写仓库使用对应来源的凭据。测试可提交本次输入，也可按来源编码复用匹配当前绑定的已保存凭据。读取测试使用凭据检查远程引用。写入测试先确认匿名读取被拒绝，再使用凭据通过 HTTPS GET 探测 `git-receive-pack` 服务。成功不保证具体分支允许推送。
- **写入保护。** 写入测试和每次推送前，服务端都在隔离环境中以无凭据的 `git ls-remote` 检查匿名访问。匿名可读时返回 `MARKET_GIT_PUBLIC_REPOSITORY`，无法确认远端拒绝匿名访问时也会阻止写入。管理员仍需检查仓库私有设置和组织内部成员权限。
- **外部来源。** 仅允许匿名读取。连接测试不保存配置，也不改变远端数据。
- **部署条件。** 当前 Schema 使用专用新库，不自动迁移旧库。缺少加密密钥时官方凭据不可用（`MARKET_GIT_KEY_UNAVAILABLE`）。缺少凭据时返回 `MARKET_GIT_CREDENTIAL_REQUIRED`。已有凭据无法解密时返回 `MARKET_GIT_CREDENTIAL_INVALID`。密钥与数据库分开备份。服务端不向 Codex 子进程传递主密钥。见[服务端加密密钥](../../../development/本地开发.md#服务端加密密钥)及[实现证据](#实现证据)。

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 系统配置 · 市场来源配置 | 平台管理员通过 `GET /admin/market/sources` 查询技能与插件来源，通过 `POST /admin/market/sources` 新增官方来源或仓库来源，通过 `PATCH /admin/market/sources/{code}` 修改。官方来源禁止删除。仓库来源按[删除条件](#来源删除条件)筛选确认范围，按编码逐条调用 `DELETE /admin/market/sources/{code}`。每条来源独立校验并提交。各入口新建仓库来源时 `enabled` 默认为 `false`，新建官方来源时默认为 `true`。「所属市场」选项读取 `GET /dictionaries/market_kinds`，保存所选编码。外部技能来源可填 `skillsRoot`，外部插件来源可填 `pluginsRoot`，切换所属市场时清除原类型的扫描根目录。官方来源须填写 Git 平台和 HTTPS 仓库地址，默认分支可留空。仅官方来源可提交 `credential`（`username`、`token`），返回凭据状态 `credentialConfigured`。 | `ReadMarketDirectory`、`ManageMarketSource`、`MarketSourceUsesKindValue` | [EMarketApi](../market/README.md#实现证据) · [EMarketQuery](../market/README.md#实现证据) · [EMarketKindDictionary](#实现证据) · [来源列表交互](../../product-interaction/sources.md) |
| 来源凭据维护 | 新增官方来源必须提交 Git 用户名和访问令牌，修改时可替换凭据。相同绑定下省略凭据可保留，切换为外部来源时清除。 | `ManageMarketSource`、`ProtectMarketCredential`、`StoreMarketCredential` | [EMarketCredential](#实现证据) · [EMarketQuery](../market/README.md#实现证据) |
| 仓库连接测试 | 平台管理员通过 `POST /admin/market/sources/test-connection` 提交 `sourceType`、`kind`、`gitProvider`、`repoUrl`、`check`。官方来源可传 `credential`，也可按 `sourceCode` 复用同一绑定的凭据。外部来源仅支持匿名 `read`，可传 `defaultBranch` 解析仓库子目录。成功返回 `data.reachable = true`，官方 `write` 成功时另返回 `data.writable = true`。不会推送提交或保存来源。 | `TestMarketSourceConnection`、`ProbeMarketRepository` | [EMarketApi](../market/README.md#实现证据) · [EMarketCredential、EPackageRuntime](#实现证据) |
| 写入前检查 | 官方来源写入测试及每次实际推送前均无凭据检查远端。仅确认远端拒绝匿名读取后才能继续。管理员另行核对内部可见性和分支权限。 | `CheckAnonymousRepositoryAccess`、`RequirePrivateRepositoryForWrites` | [EPrivateRepository](#实现证据) |
| 公开市场仓库定位 | 服务端按市场选择本地裸仓，供同步、固定版本读取和外部安装使用。 | `ResolvePublicRepository` | [EMarketSyncGit](../sync/README.md#实现证据) |
| 托管仓库定位 | 托管读写从对应市场启用的官方来源取得仓库地址，操作后清理临时工作目录。已被作品、托管安装或相关待处理任务引用的官方来源受绑定保护。 | `ResolveManagedRepository`、`ProtectMarketRepositoryOrigin` | [EPackageRuntime](#实现证据) · [EMarketQuery](../market/README.md#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| EOfficialMarketSources | 平台管理员可维护官方来源，部署方也可导入。每个市场最多一条官方来源。官方来源决定各自市场的托管仓库。官方技能和插件分别使用对应来源关联官方市场卡片。 | [市场来源管理路由](../../../../apps/agent-server/src/transport/http/market.ts) · [本地开发数据导入说明](../../../development/本地开发.md) · [来源唯一约束](../../../../apps/agent-server/schema/model/market.json) · [来源默认值测试](../../../../packages/protocol/test/market.test.ts) · [上架事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [市场目录页面](../../../../apps/web/src/features/plugins/MarketCatalog.tsx) |
| EMarketKindDictionary | 新库预置的所属市场字典值编码为 `skill` 和 `plugin`。新增来源或更换所属市场时，服务端校验所选编码对应的字典值是否有效。 | [字典初始值](../../../../apps/agent-server/schema/index.mjs) · [数据库初始化](../../../../apps/agent-server/src/adapters/persistence/initialize.ts) · [市场仓储](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [市场来源表单](../../../../apps/web/src/features/plugins/AdminMarketSourceForm.tsx) · [数据字典读取](../../../../apps/agent-server/src/transport/http/dictionaries.ts) · [后台来源配置测试](../../../../tests/e2e/admin.spec.ts) |
| EPrivateRepository | 写入测试和每次推送前检查匿名读取，匿名可读或结果不确定时阻断 | [写入前检查](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [隔离 Git 环境和推送服务探测](../../../../apps/agent-server/src/modules/managed-skills/git-auth.ts) · [Git 认证测试](../../../../apps/agent-server/test/managed-git-auth.test.ts) · [部署核验](../../../development/本地开发.md#写入前的匿名访问检查) |
| EMarketCredential | 密钥初始化、来源绑定、凭据加解密和响应脱敏，外部来源匿名读取 | [密钥和凭据](../../../../apps/agent-server/src/adapters/persistence/market-credentials.ts) · [密钥与绑定测试](../../../../apps/agent-server/test/market-credentials.test.ts) · [Git 认证和写入探测](../../../../apps/agent-server/src/modules/managed-skills/git-auth.ts) · [Git 认证测试](../../../../apps/agent-server/test/managed-git-auth.test.ts) · [市场仓储](../../../../apps/agent-server/src/adapters/persistence/market.ts) · [协议](../../../../packages/protocol/src/market.ts) · [授权和连接测试](../../../../apps/agent-server/test/auth-http.test.ts) · [Codex 子进程环境](../../../../apps/agent-server/src/adapters/providers/codex/adapter.ts) · [主密钥隔离测试](../../../../apps/agent-server/test/provider.test.ts) · [本地密钥及备份](../../../development/本地开发.md#服务端加密密钥) |
| EPackageRuntime | 按市场解析启用的官方来源，校验远端，测试读取和写服务可达性，使用临时 Git 仓库 | [启动装配](../../../../apps/agent-server/src/main.ts) · [官方来源解析](../../../../apps/agent-server/src/adapters/persistence/managed-market-source.ts) · [托管仓库运行配置](../../../../apps/agent-server/src/modules/managed-skills/runtime.ts) · [可信主机和地址规范](../../../../apps/agent-server/src/modules/marketplace/links.ts) · [连接探测与临时仓库](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [动态仓库和连接测试](../../../../apps/agent-server/test/official-git-runtime.test.ts) · [接入和存量切换](../../../development/本地开发.md#托管仓库配置与切换) |

**相关主题**　[外部技能和插件同步与版本](../sync/README.md) · [技能与插件开发](../packages/README.md)
