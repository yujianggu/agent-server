# 专家与技能插件能力目录

[专题首页](README.md) · [证据索引](sources.md) · [本体清单](ontology.yaml)

点击业务入口可直达对应的接口、权限、动作和实现证据。需要逐项核对参数与变更字段时，打开同一行的定义。

## 专家

| 业务入口 | 操作与查询 | 本体 |
| --- | --- | --- |
| [专家与回合](experts/README.md#能力目录) | 目录与分类、编辑与置顶、能力选择、分享与上架、个人安装、启停影响 | [定义](experts/ontology.yaml) |

## 托管作品与仓库市场

| 业务入口 | 操作与查询 | 本体 |
| --- | --- | --- |
| [技能与插件开发](packages/README.md#能力目录) | 托管作品元数据、草稿、版本确认和试跑包下载、[官方发布任务提交、查询、取消和恢复](packages/README.md#官方发布任务)、下架和安装 | [定义](packages/ontology.yaml) |
| [删除、归档与恢复](lifecycle/README.md#能力目录) | 作者作品与使用情况、校验作者写入对象、永久删除或重试、归档和恢复技能 | [定义](lifecycle/ontology.yaml) |
| [市场卡片与技能代号](market/README.md#能力目录) | 统一市场目录、市场来源和卡片后台、批量下架及删除外部技能和插件卡片、修订、作品代号和目录冲突校验、批量导入 OpenAI Skills 或本地插件目录快照 | [定义](market/ontology.yaml) |
| [市场来源与 Git 凭据](repositories/README.md#能力目录) | 系统配置 · 市场来源配置、官方来源删除保护、仓库来源删除条件、来源凭据维护、仓库连接测试、写入前检查、公开市场仓库定位、托管仓库定位 | [定义](repositories/ontology.yaml) |
| [外部技能和插件同步与版本](sync/README.md#能力目录) | 来源同步、强制同步与重试、同步预检查与版本、同步记录、来源排除名单、管理员预览、外部市场源码和下载 | [定义](sync/ontology.yaml) |
| [系统安装技能](installations/README.md#系统安装技能) | 后台系统清单、市场候选、固定源码、安装与升级、同代号替换、卸载、系统变更标记和 Git 旧目录清理 | [定义](installations/ontology.yaml) |
| [系统安装插件](installations/README.md#系统安装插件) | 系统清单与版本详情、整包安装、升级、替换和卸载，在官方插件仓库清理旧目录 | [定义](installations/ontology.yaml) |
| [个人与项目安装](installations/README.md#能力目录) | 后台用户安装技能和用户安装插件列表、外部安装代号与项目、项目有效技能和插件、同代号跨来源替换确认、[固定文件摘要校验及官方来源停用时的卸载](installations/README.md#仓库选择与来源停用)、安装与更新、[安装意图复核与 Git 恢复](installations/README.md#安装任务与并发控制)、存量回填 | [定义](installations/ontology.yaml) |
| [插件变更与仓库核验](installations/README.md#插件变更与仓库核验) | 系统与所有者标记、授权回合异步核验、卸载后刷新、失败退避与修复 | [定义](installations/ontology.yaml) |
| [本机 Codex 项目技能准备](installations/README.md#本机项目技能安装) | 用户和系统标记独立核对、共享链接与原生发现、项目选版、受管清单比对、版本快照发布、项目软链接、异常技能隔离和目录确认 | [定义](installations/ontology.yaml) |

## 证据与核验范围

条目以当前源码为证据。托管仓库、部署目录、市场管理员名单及 Git 队列在运行环境中的启用状态和有效权限需按部署核验。系统技能默认空白，建库和重启均不补装。[系统清单与有效安装](installations/README.md#安装位置与代号)共用系统技能的筛选条件。 [结构化本体](ontology.yaml) · [部署和同步证据](sources.md#托管作品与市场)
