# 技能与插件开发

[专题首页](../README.md) · [本页定义](ontology.yaml) · [能力目录](#能力目录) · [实现证据](#实现证据)

| 场景 | 首查对象 | 判断依据 |
| --- | --- | --- |
| 定位作者的托管作品草稿 | `ManagedPackageDraft` | 技能和插件在各自仓库共用固定分支 `draft/shared`，按作者登录用户名和作品代号定位。[目录规则与切换说明](#托管作品草稿) |
| 确认并分发托管技能或插件 | `ManagedSkill`、`SkillVersion`、`SkillPublication`、`ManagedPlugin`、`PluginVersion`、`PluginPublication`、`MarketItem` | 草稿提交、确认版本、当前上架版本和实际安装版本是独立状态。 |

## 托管作品草稿

同一仓库内所有作者共用 `draft/shared`，分支名独立于数据库 Schema 版本。技能按创建人写入 `skills/<username>/<skill-code>/`，插件按创建人写入 `plugins/<username>/<plugin-code>/`。`username` 取自固定的登录用户名，修改显示名不影响路径。服务端校验作品归属并确定目标目录。

空仓首次保存时创建分支。技能和插件发布写入各自的 `market/shared` 分支。个人和项目安装同步至对应官方仓库的安装分支，技能用 `installed/shared`，插件用 `installed/plugins`，按[登录用户名和固定版本](../installations/README.md#已安装技能目录)存放。已有数据须保留提交历史，详见[托管仓库配置与切换](../../../development/本地开发.md#托管仓库配置与切换)。[实现和验证证据](#实现证据)

插件版本和安装见 [PluginVersion 和 PluginInstallation](ontology.yaml)，发布引用见[市场卡片](../market/ontology.yaml)。另见[个人与项目安装](../installations/README.md)。

## 插件结构与安装

清单位于 `.codex-plugin/plugin.json`。导入按完整目录保留资源，识别应用、MCP、命令、钩子、脚本和界面等组件。结构有效且符合容量限制的复杂包可静态预览。清单内联的钩子对象只展示，外部仓库中的 .gitkeep 文件不能作为组件引用。[清单结构和路径测试](../../../../packages/protocol/test/plugin-structure.test.ts)覆盖这些情况。版本确认、安装和专家执行只接受运行时支持的纯技能包，清单版本与平台版本分别记录。参见[解析与校验](../../../../apps/agent-server/src/modules/managed-plugins/validate-source.ts)。

## 能力目录

HTTP 路径以 `/api/v1` 为前缀。 `{skills|plugins}` 代表技能或插件路由。

| 能力 | 入口及范围 | 本体条目 | 证据 |
| --- | --- | --- | --- |
| 托管作品元数据 | `GET /{skills\|plugins}/mine`，`POST /{skills\|plugins}`，`PATCH /{skills\|plugins}/{id}`。两类作品在各自作者名下按代号判重，归档保留代号。写入已有作品需提交所见主键。 | `ReadManagedPackageDirectory`、`CreateManagedPackage`、`EditManagedPackageMetadata`、`ArchiveManagedPackage` | [EPackageApi、EPackageFlow、EPackageDraftPath](#实现证据) · [页面证据](../../product-interaction/sources.md) |
| 草稿、版本确认和试跑包下载 | `GET /{skills\|plugins}/{id}/detail`，`GET` 或 `PUT /{skills\|plugins}/{id}/sources`，`GET /{skills\|plugins}/{id}/trial-package`、`POST /{skills\|plugins}/{id}/versions`。确认版本只需在请求体中提交 `commit`，试跑包可按需下载。草稿和试跑包从各自仓库的 `draft/shared` 分支按作者登录用户名和作品代号定位，安装源码按有效安装读取。 | `ReadManagedPackageDirectory`、`ReadManagedPackageSources`、`SavePackageDraft`、`ConfirmPackageVersion` | [EPackageApi、EPackageFlow、EPackageDraftPath](#实现证据) |
| 托管发布和安装 | `GET /{skills\|plugins}/market`、`GET /{skills\|plugins}/market/categories`、`GET /{skills\|plugins}/installations`，`PUT` 或 `DELETE /{skills\|plugins}/{id}/publication`、`/installation`。两类作品上架写入各自的 `market/shared`。均支持个人和项目安装及系统预装查询。作者可用 `version` 安装已有版本，或以 `source: mine` 和 `approval.commit` 在安装时确认草稿。发布使用已成功安装过的最新确认版本和已启用的分类。 | `ReadManagedPackageDirectory`、`PublishManagedPackage`、`UnlistManagedPackage`、`ChangeManagedPackageInstallation` | [EPackageApi、EPackageFlow](#实现证据) · [EInstallProjection](../installations/README.md#实现证据) |

## 实现证据

| 证据 ID | 支持的事实 | 来源 |
| --- | --- | --- |
| ESkillModel | 托管技能、版本、发布、安装、分类及各安装归属的持久化约束 | [技能模型](../../../../apps/agent-server/schema/model/managed-skills.json) · [按作者、市场和安装记录定位作品](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [不同作者同代号与安装目录隔离](../../../../apps/agent-server/test/managed-skill-http.test.ts) · [市场分类模型](../../../../apps/agent-server/schema/model/skill-market-categories.json) · [当前共享模型入口](../../../../apps/agent-server/schema/index.mjs) |
| EPluginModel | 托管插件及其固定包版本、发布、卡片和安装 | [安装与专家测试](../../../../apps/agent-server/test/managed-plugin-http.test.ts) · [生命周期测试](../../../../apps/agent-server/test/managed-plugin-storage.test.ts) · [安装目录测试](../../../../apps/agent-server/test/plugin-install-projection.test.ts) · [插件共享模型](../../../../apps/agent-server/schema/model/managed-plugins.json) · [作品表映射](../../../../apps/agent-server/src/modules/managed-skills/records.ts) |
| EPackageApi | 读写草稿、确认版本、上架、下架和安装入口 | [技能与插件 HTTP 路由](../../../../apps/agent-server/src/transport/http/managed-skills.ts) · [共享协议](../../../../packages/protocol/src/managed-skills.ts) · [草稿安装参数校验](../../../../packages/protocol/test/skill-replacement.test.ts) |
| EPackageFlow | 所有者写入草稿、确认版本和发布的边界，发布资格、Git 镜像、当前上架和安装状态 | [托管作品服务](../../../../apps/agent-server/src/modules/managed-skills/service.ts) · [发布与安装事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [共享草稿分支](../../../../apps/agent-server/src/modules/managed-skills/draft-branch.ts) · [按目录读写与提交校验](../../../../apps/agent-server/src/modules/managed-skills/git-repository.ts) · [共享分支并发与历史版本测试](../../../../apps/agent-server/test/managed-skill-git.test.ts) |
| EPackageDraftPath | 技能按创建人、插件按创建人解析草稿目录，使用作者的登录用户名 `users.username` 构建路径。 | [作品创建事务](../../../../apps/agent-server/src/modules/managed-skills/repository.ts) · [作品草稿定位](../../../../apps/agent-server/src/modules/managed-skills/records.ts) · [目录生成](../../../../apps/agent-server/src/modules/managed-skills/package-paths.ts) |

**相关主题**　[删除、归档与恢复](../lifecycle/README.md) · [市场卡片与技能代号](../market/README.md) · [市场来源与 Git 凭据](../repositories/README.md)
