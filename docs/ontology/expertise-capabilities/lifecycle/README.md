# 我的技能如何退出使用或恢复

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 查发布历史 | [作品、版本与发布](../packages/ontology.yaml) | 先确认该作品是否曾经上架。 |
| 查当前使用情况 | [安装与待处理任务](../installations/ontology.yaml) | 核对个人、项目安装及待处理 Git 任务。 |

## 删除、归档和恢复技能

「我的技能」以是否发布过来区分永久删除和归档。作者详情的 `usage.users` 和 `usage.projects` 分别统计个人和项目安装数，`usage.pending` 表示是否有待处理的 Git 任务。统计以主键（id） 为准，包括关联旧路径的待清理任务。同代号的其他作品不参与计算。

| 操作 | 适用条件 | 结果 |
| --- | --- | --- |
| 永久删除 | 从未发布，当前无安装且无待处理安装任务。可以有确认版本或曾经安装过。 | 标记删除中，清理当前草稿目录，再删除版本和作品，释放作者名下的技能代号。平台无法恢复，Git 历史保留。 |
| 归档 | 曾发布，当前已下架，且无待处理安装任务。允许保留安装。 | 退出开发列表，保留本人的代号、市场卡片及代号、版本、发布、Git 文件和已有安装。 |
| 恢复 | 作者自己的已归档作品 | 回到开发列表，保留原作品主键，仍处于下架状态。 |

**发布任务与安装任务分开处理。** 作者详情页在发布中提示先取消发布或等待结束。若另一窗口同时归档或进入删除流程，服务在成功归档或标记删除的事务中取消该作品尚未完成的[官方发布任务](../packages/README.md#官方发布任务)。下架也会取消活动发布。已推送的提交保留，旧任务不能重新上架。待处理安装任务仍按原有条件限制归档和删除。[服务端检查](../../../../apps/agent-server/src/modules/managed-skills/repository.ts)

首次尝试写入草稿前，在独立事务记录 `draft_started_at`，保存成功后记录 `draft_commit`。只要尝试过写入，删除时就要核对 Git，即使未收到提交结果。若目录存在且没有已确认提交，或该目录的最近变更提交不同，服务端退出删除中状态。作者需刷新页面、核对草稿并重新保存。

已进入删除中的作品遇到临时故障时保留 `deleting_at` 和代号，列表标记 `deleting=true`，可按原作品重试。归档期间不能新增安装，已有安装仍可按固定提交读取、卸载或替换。

作者对已有技能写入时，用 `X-Skill-Id` 请求头传入 `workId`，对应主键（id）。代号重新使用后，旧请求不能更改新作品。作者创建、市场安装和成员卸载不要求该请求头。插件通过 `X-Plugin-Id` 提交主键（id），归档、恢复和永久删除分别使用 `POST /plugins/{id}/archive`、`POST /plugins/{id}/restore` 和 `DELETE /plugins/{id}`，规则与技能一致。[接口与参数](#能力目录) · [实现与测试](#实现证据)

## 能力目录

下表中的技能接口均有对应的插件接口，路径中的 `skills` 换为 `plugins`。见[插件生命周期验证](../../../../apps/agent-server/test/managed-plugin-storage.test.ts)。

HTTP 路径以 `/api/v1` 为前缀。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 作者作品与使用情况 | `GET /skills/mine` 可查 `workId`、删除中的 `deleting=true`，`GET /skills/mine?archived=true` 查询已归档作品。`GET /skills/{id}/detail` 的 `usage` 提供个人安装数 `users`、项目安装数 `projects` 及待处理标记 `pending`。 | `ReadManagedPackageDirectory`、`ReadSkillUsage` | [ESkillLifecycle](#实现证据) |
| 校验作者写入对象 | 以 `/skills/{id}` 为基础路径的 `PATCH`、`DELETE`，以及 `PUT /sources`、`POST /versions`、`PUT` 或 `DELETE /publication`、`POST /archive`、`POST /restore`、`PUT /installation`（仅 `source=mine`），要求 `X-Skill-Id` 传入 `workId`。路径中的 `id` 仍为代号。 | `MatchSkillWorkId`、`OwnedPackageWrites` | [EPackageApi](../packages/README.md#实现证据) · [ESkillLifecycle](#实现证据) |
| 永久删除或重试 | `DELETE /skills/{id}`。未曾发布、当前无安装及待处理任务的作品，尝试过写入的草稿须核对远端目录。提交冲突时返回 HTTP 409（`SKILL_DELETE_CONFLICT`），退出删除中，核对后重新保存。清理成功后删除版本和作品记录，释放个人代号。 | `DeleteUnpublishedSkill`、`RemoveOwnedSkill`、`RemoveSkillDraft` | [ESkillLifecycle、ESkillDraftDeletion](#实现证据) |
| 归档和恢复技能 | `POST /skills/{id}/archive`、`POST /skills/{id}/restore`。仅曾发布且已下架、无待处理安装任务的技能可归档。保留已有安装，恢复后仍须手动上架。 | `ArchiveManagedPackage`、`RestoreArchivedSkill`、`PackageArchiveEligibility` | [ESkillLifecycle](#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| ESkillLifecycle | 作品永久 ID、作者写入校验、安装统计、删除中重试、归档与恢复、已安装版本的读取 | [HTTP 入口](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [协议](../../../../packages/protocol/src/managed-skills.ts) · [校验与状态转换](../../../../apps/agent-server/src/modules/managed-skills/lifecycle.ts) · [仓储事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [SQLite 主键](../../../../apps/agent-server/schema/sqlite.mjs) · [生命周期测试](../../../../apps/agent-server/test/managed-skill-lifecycle.test.ts) · [接口测试](../../../../apps/agent-server/test/managed-skill-http.test.ts) |
| ESkillDraftDeletion | 独立记录草稿写入尝试，保存确认的提交，删除时按作者目录及最近提交清理，保留共享分支的其他作品与历史 | [草稿保存与清理服务](../../../../apps/agent-server/src/modules/managed-skills/service.ts) · [Git 操作](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [目录校验与并发测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) · [删除冲突提示](../../../../apps/agent-server/src/transport/http/boundary.ts) |

**相关主题**　[技能与插件开发](../packages/README.md) · [市场卡片与技能代号](../market/README.md) · [个人与项目安装](../installations/README.md)
