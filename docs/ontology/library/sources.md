# 资料空间证据

[主题](README.md) · [本体定义](ontology.yaml)

| ID | 证据 | 支持结论 |
| --- | --- | --- |
| E1 | [核心模型](../../../apps/agent-server/schema/model/core.json) · [目录模型](../../../apps/agent-server/schema/model/catalog.json) · [Schema 组合入口](../../../apps/agent-server/schema/index.mjs) | 来源、空间、成员、条目、版本、放置、项目引用、个人保存和最近使用的身份与关系。 |
| E2 | [资料接口](../../../apps/agent-server/src/transport/http/library.ts) · [资料共享协议](../../../packages/protocol/src/library.ts) | 可调用接口、入参、资料类型以及 ID、来源和视图契约。 |
| E3 | [来源与空间实现](../../../apps/agent-server/src/adapters/persistence/library-spaces.ts) | 来源初始化、空间归属、所有者管理、修订冲突和归档。 |
| E4 | [空间权限](../../../apps/agent-server/src/adapters/persistence/library-access.ts) · [目录权限、归类和版本](../../../apps/agent-server/src/adapters/persistence/library-catalog.ts) · [历史标识解析](../../../apps/agent-server/src/adapters/persistence/library-identity.ts) | 用户状态及资料空间成员约束、目录读权限与空间放置、精确版本访问、旧链接兼容、个人最近使用。 |
| E5 | [资料服务](../../../apps/agent-server/src/modules/library/service.ts) · [条目及版本写入](../../../apps/agent-server/src/adapters/persistence/library-items.ts) | 源端查询和授权、原文存取、幂等登记、外部版本校验、预览、下载和回合输入。 |
| E6 | [项目资料接口](../../../apps/agent-server/src/transport/http/projects.ts) · [项目关系持久化](../../../apps/agent-server/src/adapters/persistence/projects.ts) | 项目关联以条目而非版本为引用目标，项目详情读取按资料可见性过滤。 |
| E7 | [飞书授权](../../../apps/agent-server/src/adapters/library-auth/service.ts) · [飞书连接器](../../../apps/agent-server/src/adapters/library/feishu.ts) · [BOS 连接器](../../../apps/agent-server/src/adapters/library/bos.ts) · [存储装配](../../../apps/agent-server/src/library-runtime.ts) | 连接器配置、飞书用户权限、BOS 定位和版本校验以及实际存储可用性。 |
| E8 | [执行授权与提交校验](../../../apps/agent-server/src/transport/http/api.ts) · [服务启动装配](../../../apps/agent-server/src/main.ts) · [执行上下文](../../../apps/agent-server/src/modules/turns/application/context.ts) | 资料执行开关、版本预校验和执行时对确定版本的读取。 |
| E9 | [请求回执与幂等校验](../../../apps/agent-server/src/adapters/persistence/idempotency.ts) | 幂等作用域、回执复用和不同输入的幂等键冲突。 |
| E10 | [授权接口](../../../apps/agent-server/src/transport/http/library-feishu-auth.ts) · [接口注册](../../../apps/agent-server/src/transport/http/api.ts) · [回调入口](../../../apps/agent-server/src/server.ts) · [流程与授权持久化](../../../apps/agent-server/src/adapters/library-auth/service.ts) | 用户授权发起、限时回调、主体绑定、更晚流程优先、状态查询和租约续期。 |
| E11 | [目录与兼容文件库路由](../../../apps/agent-server/src/transport/http/api.ts) · [兼容文件库](../../../apps/agent-server/src/adapters/attachments/text-files.ts) · [启动装配](../../../apps/agent-server/src/main.ts) | 旧列表分支仅向配置的本地开发账号开放。项目兼容资料查询按已关联的文件名和版本读取。 |
