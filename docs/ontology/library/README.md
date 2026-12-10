# 资料空间

[平台本体知识库](../README.md) · [本体定义](ontology.yaml) · [能力目录](capability-catalog.md) · [证据](sources.md)

工作区的资料来源分为模型存储、飞书和百度智能云 BOS。每个资料空间和资料条目直接归属一个来源。资料可以放入同来源的多个空间，也可以关联私有项目。空间成员关系记录角色及启用状态，空间所有者管理成员、名称、概览和归档。概览更新用修订号检测并发修改。

资料条目有稳定 ID，正文按版本读取。上传正文由配置的私有存储管理，外部条目通过原始来源和版本标识读取。目录视图使用本人保存记录或可访问空间的放置记录作为入口，随后复核外部来源的当前权限。「最近使用」按本人访问记录排序，并继续受当前可见性约束。

项目关联保存条目 ID，关联本身不会产生正文访问权限。对话使用精确版本 ID，提交时校验资料范围，执行前按当前权限重新读取。本仓库的默认装配仅在 mock Provider 模式启用受保护资料执行。连接器是否可用还取决于部署配置。 [身份与项目](../identity-projects/README.md) · [会话与执行](../conversation-execution/README.md)

飞书来源的用户授权先产生绑定当前平台会话的限时流程。回调成功后，授权记录限定工作区成员、客户端和租户。连接器在临近有效期时可自动续期，并以授权版本和数据库租约协调更新。 [飞书授权与续期](capability-catalog.md) · [授权接口与持久化证据](sources.md)

## 将资料关联到项目的本体关联

`LinkLibraryItemToProject` 作用于 `Project` 和 `LibraryItem`。`ReadAuthorizedLibraryItemSummary` 依目录和源端权限返回可关联的条目，`PersistProjectLibraryLink` 再核验有效项目的所有权并写入 `ProjectReferencesLibraryItem`。后续读取仍按 `ProjectLinkDoesNotGrantLibraryAccess` 要求核验资料的当前可见性。 [动作与关系定义](ontology.yaml) · [项目资料证据](sources.md)
