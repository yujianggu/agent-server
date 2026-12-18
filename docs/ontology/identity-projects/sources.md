# 身份与项目证据

[主题](README.md) · [本体定义](ontology.yaml)

| ID | 证据 | 支持结论 |
| --- | --- | --- |
| E1 | [核心模型](../../../apps/agent-server/schema/model/core.json) · [身份来源模型](../../../apps/agent-server/schema/model/auth-identity-providers.json) · [Schema 组合入口](../../../apps/agent-server/schema/index.mjs) | 账号和项目的标识、所有权、唯一约束、组合外键及审计字段，登录会话和第三方账号绑定。 |
| E2 | [托管认证路由](../../../apps/agent-server/src/transport/http/auth.ts) · [HTTP 服务装配](../../../apps/agent-server/src/server.ts) | 账号有效性、请求上下文、会话复核和身份来源路线。 |
| E3 | [登录会话持久化](../../../apps/agent-server/src/adapters/persistence/auth-sessions.ts) | 会话签发、凭据摘要、有效期与撤销。 |
| E4 | [账号持久化](../../../apps/agent-server/src/adapters/persistence/auth-accounts.ts) · [OIDC 用例](../../../apps/agent-server/src/modules/auth/oidc.ts) | 账号角色与启停，第三方来源及主体绑定、查找和解绑校验。 |
| E5 | [成员端项目接口](../../../apps/agent-server/src/transport/http/projects.ts) · [项目持久化](../../../apps/agent-server/src/adapters/persistence/projects.ts) · [个人项目](../../../apps/agent-server/src/adapters/persistence/personal-project.ts) · [访问断言](../../../apps/agent-server/src/adapters/persistence/model.ts) | 普通项目归属、创建与置顶、个人项目唯一范围、移除和会话迁移。删除项目生效技能或插件时按类型同步更新所有者的[技能变更标记](../expertise-capabilities/installations/README.md#技能变更与本地确认)或[插件变更标记](../expertise-capabilities/installations/README.md#插件变更与仓库核验)。[事务写入测试](../../../apps/agent-server/test/skill-change-writes.test.ts) |
| E6 | [后台通用授权](../../../apps/agent-server/src/transport/http/api.ts) · [后台项目接口](../../../apps/agent-server/src/transport/http/admin-projects.ts) · [后台项目查询](../../../apps/agent-server/src/adapters/persistence/admin-projects.ts) | 后台项目清单和详情只读，平台级范围、过滤条件、状态投影和后台响应前的管理员复核。 |
| E7 | [项目约束](../../../AGENTS.md) · [审计身份上下文](../../../apps/agent-server/src/audit-actor.ts) · [审计事务](../../../apps/agent-server/src/adapters/persistence/audit-transaction.ts) · [项目工作目录解析](../../../apps/agent-server/src/adapters/providers/codex/working-directory.ts) | 通用审计约定和持久业务身份与运行目录的联系。 |
| E8 | [请求回执与幂等校验](../../../apps/agent-server/src/adapters/persistence/idempotency.ts) | 创建请求作用域、回执复用和不同输入的幂等键冲突。 |
| E9 | [后台账号变更接口](../../../apps/agent-server/src/transport/http/admin-users.ts) · [后台通用授权](../../../apps/agent-server/src/transport/http/api.ts) · [账号变更事务](../../../apps/agent-server/src/adapters/persistence/auth-accounts.ts) | 账号角色和启停入口、后台管理员复核、事务内保护最后一名有效管理员，以及启停引起的会话版本失效和待用授权作废。 |
| E10 | [账号运维命令](../../../apps/agent-server/src/auth-admin.ts) · [脚本入口](../../../package.json) | 平台用户清单、邀请与重置签发、账号状态与角色、会话撤销和外部身份运维的命令边界。 |
| E11 | [OIDC 流程适配器](../../../apps/agent-server/src/adapters/auth/oidc-client.ts) · [托管认证路由](../../../apps/agent-server/src/transport/http/auth.ts) | 认证或绑定的发起、过期流程清理、单次领取、第三方身份验证以及绑定会话匹配。 |
| E12 | [现行目录和置顶模型](../../../apps/agent-server/schema/model/catalog.json) · [项目协议](../../../packages/protocol/src/index.ts) | 项目置顶记录的数据库主键和组合唯一约束，以及项目创建、置顶和呈现的共享输入协议。 |
| E14 | [托管模式启动](../../../apps/agent-server/src/main.ts) · [身份来源配置](../../../apps/agent-server/src/auth-config.ts) · [注册表事务](../../../apps/agent-server/src/adapters/persistence/auth-identity-providers.ts) | 配置来源同步、编码与签发者不变量、已移除来源的批量停用和保留替代登录方式的约束。 |
| E15 | [本地账号规则](../../../apps/agent-server/src/modules/auth/accounts.ts) · [认证限流](../../../apps/agent-server/src/transport/http/auth-boundary.ts) · [登录接口测试](../../../apps/agent-server/test/auth-http.test.ts) | 用户名和邮箱规范化、邮箱请求兼容、两种标识指向同一账号及共用限流额度。 |
| E16 | [服务启动](../../../apps/agent-server/src/main.ts) · [环境判断](../../../apps/agent-server/src/auth-config.ts) · [私有邀请文件](../../../apps/agent-server/src/local-admin-setup.ts) · [账号事务](../../../apps/agent-server/src/adapters/persistence/auth-accounts.ts) · [双数据库初始化测试](../../../apps/agent-server/test/local-admin.test.ts) | 本机托管模式的默认管理员、绑定账号的一次性邀请、私有文件交付，以及已有用户保留原角色和密码。 |
