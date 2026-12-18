# 身份与项目能力目录

[专题入口](README.md) · [对象、关系与行动](ontology.yaml) · [实现证据编号](sources.md)

下表按业务入口记录已实现的能力。业务变更使用本体行动，普通查询与访问判断使用逻辑函数。运维命令以 `auth:admin` 为入口。

| 能力 | 运行入口 | 本体行动或逻辑 | 适用范围与证据编号 |
| --- | --- | --- | --- |
| 读取会话和请求鉴权 | `GET /api/v1/auth/session`、托管请求鉴权 | `ReadManagedSession`、`ResolveAuthenticatedActor` | 会话、账号状态、认证版本和请求上下文，E2–E4 |
| 登录、退出 | `POST /api/v1/auth/login`、`POST /api/v1/auth/logout` | `LoginWithPassword`、`Logout` | 启用账号使用 `identifier`（用户名或邮箱）和 `password` 登录。兼容 `email` 和 `password` 的原请求格式。两种登录标识共用账号限流额度，E2–E4、E15 |
| 第三方登录 | `GET /api/v1/auth/sso/:providerCode/start` 和 `callback`，含已配置兼容入口 | `LoginWithExternalIdentity` | 仅已启用来源的已绑定有效账号，E2–E4、E11 |
| 当前账号资料 | `PUT /api/v1/auth/profile` | `UpdateAccountProfile` | 当前会话用户，E1、E2、E4 |
| 自助绑定和解绑 | `POST /api/v1/auth/sso/:providerCode/link`、`GET …/callback`、`POST /api/v1/auth/sso/unlink` | `BindExternalIdentity`、`UnbindExternalIdentity` | 当前用户、绑定会话与替代登录渠道保护，E2、E4、E11 |
| 初始化本机管理员 | 本机回环 HTTP 托管服务启动 | `BootstrapLocalAdministrator` | PGlite 或 SQLite 的用户表为空时创建管理员，通过宿主机私有文件交付设置密码邀请，E16 |
| 邀请和重置签发 | `invite EMAIL [DISPLAY_NAME] [EXISTING_USER_ID]`、`password-reset EMAIL` | `IssueAccountInvitation`、`IssuePasswordReset` | 由运维签发。邀请绑定邮箱，可指定已有账号。重置绑定现有本地账号，E4、E10 |
| 邀请接受与重置完成 | `POST /api/v1/auth/invitations/accept`、`POST /api/v1/auth/password/reset` | `AcceptAccountInvitation`、`ResetAccountPassword` | 凭授权类型、有效期和一次性消费处理，E2、E4、E5 |
| 平台角色和账号状态 | `PUT /api/v1/admin/users/:userId/role`、`PUT …/active`、`user-set-role`、`user-enable`、`user-disable` | `ChangePlatformUserRole`、`SetPlatformUserActive` | HTTP 复核当前管理员，业务事务保护最后一名有效管理员，E4、E9、E10 |
| 查询平台用户 | `users` | `ListPlatformUsersForAdministration` | 运维查询账户、角色、本地邮箱、启用状态及最近登录时间，E10 |
| 外部身份运维与注册表同步 | `sso-allow`、`sso-bind`、托管服务启动 | `ProvisionExternalAccount`、`AdministrativelyBindExternalIdentity`、`SyncIdentityProviderRegistry` | 取当前配置的身份来源。所配置来源按环境核验，E4、E10、E14 |
| 账号会话撤销 | `sessions-revoke` | `RevokeUserSessions` | 作用于目标用户的所有未撤销托管会话，E3、E10 |
| 成员端项目读取 | `GET /api/v1/projects`、`GET /api/v1/projects/:id` | `ReadOwnedProjects` | 当前用户持有且尚未移除的普通项目，E5 |
| 普通项目写入 | `POST /api/v1/projects`、`PATCH /api/v1/projects/:id/pin`、`DELETE /api/v1/projects/:id` | `CreateProject`、`SetProjectPin`、`RemoveProject` | 启用账号与项目所有权，移除保留会话历史，删除生效技能或插件时按类型更新所有者的变更标记，E5、E8、E12 |
| 后台项目查询 | 后台「项目管理 → 项目列表」、`GET /api/v1/admin/projects`、`GET /api/v1/admin/projects/:id` | `ReadAdministrativeProjects` | 平台管理员的普通项目只读视图，清单支持搜索、状态与分页，E6。 [页面入口](../product-interaction/admin-pages.md#页面事实) |
| 项目文件关系与访问 | `GET` 和 `POST /api/v1/projects/:id/files`、`GET …/files/:fileId` | [资料空间能力目录](../library/README.md)中的 `LinkLibraryItemToProject` 和访问逻辑 | 项目归属与资料源权限分别求值，目录关联和兼容接入沿资料主题详查，E5 |

## 核验范围

入口覆盖托管认证、身份运维、启动时来源同步、成员端与后台项目接口。单用户本地开发模式的身份由运行时配置提供。第三方登录来源和账号启用状态按部署核验。 [HTTP 服务装配](../../../apps/agent-server/src/server.ts) · [本体待核验项](ontology.yaml)
