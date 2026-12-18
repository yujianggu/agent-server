# 身份与项目

[平台本体知识库](../README.md) · [本体定义](ontology.yaml) · [能力目录](capability-catalog.md) · [证据](sources.md)

平台用户以 `users.user_id` 在业务中标识。第三方账号绑定通过签发者与主体标识找到同一平台用户。托管请求由服务端检查会话、账号状态、认证版本和会话上下文后取得操作身份。`users.platform_role` 决定平台管理员资格，具体资源操作按所有权或资源的授权规则执行。

本地密码登录可使用用户名或邮箱。两种标识关联同一账号的本地凭据，并共用按 `user_id` 计算的账号限流额度。本机回环 HTTP 托管服务启动时，若使用 PGlite 或 SQLite 且用户表为空，服务会创建管理员 `admin` 并为 `admin@example.test` 签发绑定该用户 ID 的邀请。用户通过邀请设置密码后即可登录。其他开户邀请和密码重置由运维按邮箱签发。 [登录行动](ontology.yaml) · [实现证据](sources.md)

项目直接归一个平台用户。普通项目的成员端入口只向所有者开放。系统「个人聊天」项目使用同一对象类型，每个用户至多有一个。创建项目时返回数据库分配的十进制字符串 ID，移除后用原名新建会分配新 ID。后台项目管理通过专用只读查询展示平台普通项目及移除状态。

移除普通项目时，系统保留其记录，把所有者的会话移到个人项目，并保存原项目引用。项目原有生效技能或插件时，移除项目的事务按类型更新所有者的[技能变更标记](../expertise-capabilities/installations/README.md#技能变更与本地确认)或[插件变更标记](../expertise-capabilities/installations/README.md#插件变更与仓库核验)。安装目录清理由持久队列处理。需要沿项目查会话历史时，读取 [会话与执行](../conversation-execution/README.md)。项目关联的资料和源端权限见 [资料空间](../library/README.md)。

## 后台项目管理页面

后台项目列表和详情为平台管理员提供整套部署的普通项目只读视图。 [后台管理页面事实](../product-interaction/admin-pages.md#页面事实) · [服务端证据](sources.md)

## 后台账号管理行动

`ChangePlatformUserRole` 修改账号的 `platform_role`。`SetPlatformUserActive` 在状态改变时更新 `active` 和 `auth_version`，停用还会作废未使用的邀请和重置授权。两项 HTTP 操作都检查当前管理员资格，账号事务内还会保护最后一名有效管理员。 [行动与规则](ontology.yaml) · [后台账号实现证据](sources.md)

## 创建项目的本体关联

`CreateProject` 作用于 `Project`，由 `CreateOwnedProject` 验证账号状态并创建记录。`ProjectCreationIdempotency` 决定是否复用已创建的项目。`UserOwnsProject` 通过项目的 `owner_user_id` 关联所有者。 [动作与关系定义](ontology.yaml) · [项目创建证据](sources.md)
