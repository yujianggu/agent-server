# 身份与项目能力目录

[专题入口](README.md) · [对象、关系与行动](ontology.yaml) · [实现证据编号](sources.md)

下表按业务入口记录仓库源码已实现的能力。修改持久业务状态或浏览器工作区选择的能力使用本体行动。普通查询与访问判断使用逻辑函数。运维命令均以 `auth:admin` 为入口。

| 能力 | 运行入口 | 本体行动或逻辑 | 适用范围与证据编号 |
| --- | --- | --- | --- |
| 读取会话和访问工作区 | `GET /api/v1/auth/session`、托管请求鉴权、`POST /api/v1/auth/workspace` | `ReadManagedSession`、`ResolveAuthenticatedActor`、`SelectWorkspace` | 当前托管登录及有效工作区资格，E2–E4 |
| 登录、退出 | `POST /api/v1/auth/login`、`POST /api/v1/auth/logout` | `LoginWithPassword`、`Logout` | 启用账号的本地登录及当前会话，E2–E4 |
| 第三方登录 | `GET /api/v1/auth/sso/:providerCode/start` 和 `callback`，含已配置兼容入口 | `LoginWithExternalIdentity` | 仅已启用来源的已绑定有效账号，E2–E4、E11 |
| 当前账号资料 | `PUT /api/v1/auth/profile` | `UpdateAccountProfile` | 当前会话用户，E1、E2、E4 |
| 自助绑定和解绑 | `POST /api/v1/auth/sso/:providerCode/link`、`GET …/callback`、`POST /api/v1/auth/sso/unlink` | `BindExternalIdentity`、`UnbindExternalIdentity` | 当前用户、绑定会话与替代登录渠道保护，E2、E4、E11 |
| 邀请和重置签发 | `invite`、`password-reset` | `IssueAccountInvitation`、`IssuePasswordReset` | 由运维签发。邀请绑定工作区，重置绑定现有本地账号，E4、E10 |
| 邀请接受与重置完成 | `POST /api/v1/auth/invitations/accept`、`POST /api/v1/auth/password/reset` | `AcceptAccountInvitation`、`ResetAccountPassword` | 凭授权类型、有效期和一次性消费处理，E2、E4、E5 |
| 平台角色和账号状态 | `PUT /api/v1/admin/users/:userId/role`、`PUT …/active`、`user-set-role`、`user-enable`、`user-disable` | `ChangePlatformUserRole`、`SetPlatformUserActive` | HTTP 复核当前管理员，业务事务保护最后一名有效管理员，E4、E9、E10 |
| 工作区与成员 | `workspace-create`、`members`、`member-add`、`member-remove` | `CreateWorkspace`、`ListWorkspaceMembersForAdministration`、`AddWorkspaceMember`、`RemoveWorkspaceMember` | 运维管理工作区，创建时初始化官方市场来源，添加成员时确保个人项目，E5、E10、E13 |
| 外部身份运维与注册表同步 | `sso-allow`、`sso-bind`、托管服务启动 | `ProvisionExternalAccount`、`AdministrativelyBindExternalIdentity`、`SyncIdentityProviderRegistry` | 取当前配置的身份来源。所配置来源按环境核验，E4、E10、E14 |
| 账号会话撤销 | `sessions-revoke` | `RevokeUserSessions` | 作用于目标用户的所有未撤销托管会话，E3、E10 |
| 成员端项目读取 | `GET /api/v1/projects`、`GET /api/v1/projects/:id` | `ReadOwnedProjects` | 当前工作区本人持有且未移除的普通项目，E5 |
| 普通项目写入 | `POST /api/v1/projects`、`PATCH /api/v1/projects/:id/pin`、`DELETE /api/v1/projects/:id` | `CreateProject`、`SetProjectPin`、`RemoveProject` | 当前工作区的有效成员和项目所有者，移除保留会话历史，E5、E8、E12 |
| 后台项目查询 | `GET /api/v1/admin/projects`、`GET /api/v1/admin/projects/:id` | `ReadAdministrativeProjects` | 当前工作区管理员的普通项目只读视图，清单支持搜索、状态与分页，E6 |
| 项目文件关系与访问 | `GET` 和 `POST /api/v1/projects/:id/files`、`GET …/files/:fileId` | [资料空间能力目录](../library/README.md)中的 `LinkLibraryItemToProject` 和访问逻辑 | 项目归属与资料源权限分别求值，目录关联和兼容接入沿资料主题详查，E5 |

## 核验范围

入口覆盖托管认证、身份运维、启动时来源同步、成员端与后台项目接口。单用户本地开发模式的身份为运行时配置，相关行为见 [HTTP 服务装配](../../../apps/agent-server/src/server.ts)。第三方来源可用性与真实账号、工作区成员数据由环境核验，见 [本体待核验项](ontology.yaml)。
