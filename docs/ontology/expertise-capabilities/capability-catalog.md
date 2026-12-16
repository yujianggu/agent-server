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
| [技能与插件开发](packages/README.md#能力目录) | 托管作品元数据、草稿、确认版本和试跑、托管发布和安装 | [定义](packages/ontology.yaml) |
| [删除、归档与恢复](lifecycle/README.md#能力目录) | 作者作品与使用情况、校验作者写入对象、永久删除或重试、归档和恢复技能 | [定义](lifecycle/ontology.yaml) |
| [市场卡片与技能代号](market/README.md#能力目录) | 统一市场目录、市场来源和卡片后台、删除外部技能卡片、市场技能代号校验、批量导入 OpenAI Skills | [定义](market/ontology.yaml) |
| [市场来源与 Git 凭据](repositories/README.md#能力目录) | 系统配置 · 市场来源配置、官方来源删除保护、仓库来源删除条件、来源凭据维护、仓库连接测试、写入前检查、公开市场仓库定位、托管仓库定位 | [定义](repositories/ontology.yaml) |
| [外部技能和插件同步与版本](sync/README.md#能力目录) | 来源同步与重试、同步执行与版本、同步记录、来源排除名单、管理员预览、外部市场源码和下载 | [定义](sync/ontology.yaml) |
| [个人与项目安装](installations/README.md#能力目录) | 有效版本、同名替换、安装与更新、卸载、Git 恢复 | [定义](installations/ontology.yaml) |

## 证据与核验范围

条目以当前源码为证据。托管仓库、部署目录、市场管理员名单及 Git 队列在运行环境中的启用状态和有效权限需按部署核验。系统预装初始化属于运维路径，本目录记录业务与常态恢复入口。 [结构化本体](ontology.yaml) · [部署和同步证据](sources.md#托管作品与市场)
