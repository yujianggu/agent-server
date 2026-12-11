# 资料空间能力目录

[主题](README.md) · [对象、关系、行动与逻辑](ontology.yaml) · [实现证据](sources.md)

已从源码确认的能力按业务入口列出。读取入口如会更新业务对象或关系，也可从此表查到相应行动。

| 能力 | 入口与适用范围 | 本体行动或逻辑 | 实现证据 |
| --- | --- | --- | --- |
| 来源目录和空间详情 | `GET /library/sources`、`GET /library/sources/:id`、`GET /library/spaces/:id`。来源目录初次访问时补齐预置来源，空间按成员资格可见。 | `InitializeLibrarySources`、`ReadVisibleLibrarySpace` | E1–E4 |
| 空间维护 | `POST /library/spaces`、`PATCH` 或 `DELETE /library/spaces/:id`、`PATCH /library/spaces/:id/overview`。空间所有者管理已有空间。 | `CreateLibrarySpace`、`RenameLibrarySpace`、`UpdateLibraryOverview`、`ArchiveLibrarySpace` | E1–E4、E9 |
| 成员管理 | `GET /library/members?sourceId=…` 列出有资格的有效平台用户。空间所有者通过 `POST` 或 `DELETE /library/spaces/:id/members` 管理成员。 | `ListLibraryInviteCandidates`、`ChangeLibrarySpaceMembership` | E1–E4 |
| 目录检索与个人视图 | `GET /library/files` 按全部、我的、最近以及空间等条件检索。配置可用且未传目录范围参数时可进入兼容文件库。 | `BrowseAuthorizedLibraryCatalog`、`BrowseLegacyLibraryFiles` | E2、E4、E5、E11 |
| 浏览 BOS 来源对象 | `GET /library/sources/:id/objects`，可传前缀及分页游标。 | `BrowseLibraryBosObjects` | E2、E5、E7 |
| 上传和外部登记 | `POST /library/files`，按来源区分模型存储上传、飞书链接登记和 BOS 对象登记。为登记者建立保存关系。 | `AddLibraryItem` | E1、E2、E4、E5、E7、E9 |
| 空间归类 | `PATCH /library/files/:id/space`。指定原空间且目标与原空间不同，须由原空间所有者执行。 | `MoveLibraryItem` | E1、E2、E4、E5 |
| 条目详情和预览 | `GET /library/files/:id`、`GET /library/files/:id/preview`，以及目录条目的项目资料详情。可按当前来源元数据刷新外部版本，成功预览会记录最近使用。 | `RefreshExternalLibraryItem`、`PreviewLibraryItem` | E2、E4–E6 |
| 打开或下载条目 | `POST /library/files/:id/open` 和 `GET /library/files/:id/download`。操作通过访问校验后记录最近使用，下载另要求当前版本和连接器支持。 | `RecordLibraryItemOpen`、`DownloadLibraryItem` | E2、E4、E5、E7 |
| 项目资料关联、列表与详情 | `POST` 或 `GET /projects/:id/files`、`GET /projects/:id/files/:fileId`。项目所有者可关联可访问的目录条目，符合条件时保留兼容文件库分支。 | `LinkLibraryItemToProject`、`LinkLegacyLibraryFileToProject`、`ReadVisibleProjectLibraryFiles` | E1、E4–E6、E11 |
| 回合获取资料正文 | 回合输入校验和执行时版本读取。读取精确版本时复核权限，全部读取成功后记录最近使用。 | `UseLibraryVersionsInTurn`、`ResolveLibraryVersions` | E4、E5、E8 |
| 飞书授权与续期 | `POST /library/feishu/authorize`、`GET /library/feishu/callback`、`GET /library/feishu/status` 和连接器内部续期。受托管身份和部署配置约束。 | `BeginLibraryFeishuAuthorization`、`CompleteLibraryFeishuAuthorization`、`ResolveScopedFeishuGrant`、`RefreshLibraryFeishuGrant` | E1、E7、E10 |

实际可用的飞书、BOS 和上传存储连接依赖部署。用户单独收藏或取消收藏、单条解除资料的项目关联、主动解除飞书授权目前没有独立接口。登记自动保存关系，空间移出有独立的归类语义，飞书续期失败时的授权清理属于内部生命周期。 [实现证据](sources.md)
