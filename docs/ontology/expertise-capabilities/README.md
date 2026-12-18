# 专家、技能与插件

[按操作查接口](capability-catalog.md) · [证据索引](sources.md) · [本体清单](ontology.yaml) · [平台本体](../README.md)

## 从需求定位对象

先按问题选一行。每页都能直接查到规则、操作入口和实现证据。需要核对对象字段或动作参数时，打开同一行的 YAML。

| 要查的问题 | 业务规则 | 结构化定义 |
| --- | --- | --- |
| 谁能使用专家？分享、安装和派发分别采用哪个修订？ | [专家与回合](experts/README.md) | [定义](experts/ontology.yaml) |
| 聊天会使用哪些技能？Codex、Claude、DeepSeek 分别实现了什么？ | [聊天中的技能使用](../conversation-execution/README.md#聊天中的技能使用) | [派发与未实现项](../conversation-execution/ontology.yaml) |
| 草稿在哪个分支？怎样保存、下载试跑包、确认版本和发布？ | [技能与插件开发](packages/README.md) | [定义](packages/ontology.yaml) |
| 上架请求已受理后何时切换市场版本？如何查进度和取消？ | [官方发布任务](packages/README.md#官方发布任务) | [定义](packages/ontology.yaml) |
| 作品能否删除？归档后能否复用代号、继续使用已安装版本？ | [删除、归档与恢复](lifecycle/README.md) | [定义](lifecycle/ontology.yaml) |
| 同名技能能否上架？官方卡片怎样关联作者的作品？ | [市场卡片与技能代号](market/README.md) | [定义](market/ontology.yaml) |
| 如何从本地 JSON 补齐插件市场卡片？ | [导入插件目录快照](market/README.md#导入插件目录快照) | [定义](market/ontology.yaml) |
| 怎样配置官方仓库和外部来源？哪些操作需要凭据？ | [市场来源与 Git 凭据](repositories/README.md) | [定义](repositories/ontology.yaml) |
| 何时显示「无变化」？怎样强制同步、预览和重试？如何管理上架与排除名单？ | [外部技能和插件同步与版本](sync/README.md) | [定义](sync/ontology.yaml) |
| 聊天时怎样核验插件仓库，何时修复？ | [插件变更与仓库核验](installations/README.md#插件变更与仓库核验) | [定义](installations/ontology.yaml) |
| 当前聊天环境的技能要改哪些？何时确认该目录已处理？ | [技能变更与本地确认](installations/README.md#技能变更与本地确认) | [定义](installations/ontology.yaml) |
| 本机 Codex 从哪里安装项目技能？如何保护运行中的回合？ | [本机项目技能安装](installations/README.md#本机项目技能安装) | [定义](installations/ontology.yaml) |
| Git 写入期间能否撤销安装？谁能更新有效版本？ | [安装任务与并发控制](installations/README.md#安装任务与并发控制) | [定义](installations/ontology.yaml) |
| 管理员如何安装、升级、替换或卸载全平台的默认技能和插件？ | [系统安装技能](installations/README.md#系统安装技能) · [系统安装插件](installations/README.md#系统安装插件) | [定义](installations/ontology.yaml) |
| 同代号安装如何替换？项目、个人和预装版本哪个生效？文件存在哪里？ | [个人与项目安装](installations/README.md) | [定义](installations/ontology.yaml) |

专家是可用于对话的执行角色。其修订固定指令及能力标识，分享和市场安装决定成员如何取得使用权。托管技能与插件各自维护草稿、可用版本、发布及安装。市场卡片用于发现可分发作品，执行时由具体安装记录、部署能力目录和回合记录确定实际使用的版本。

## 常用入口

### 托管作品草稿

[按作者和代号定位草稿](packages/README.md#托管作品草稿) · [保存、确认版本和上架](packages/README.md#能力目录)

### 删除、归档和恢复技能

[判断作品能否删除或归档](lifecycle/README.md#删除归档和恢复技能) · [删除外部市场卡片](market/README.md#删除外部技能卡片)

### 市场卡片与技能代号

[比较作者、市场来源、安装位置的唯一范围](market/README.md#市场卡片与技能代号)

### 外部技能同步与版本

[启停与同步的关系](sync/README.md#公开来源与市场可见性) · [同步预检查与强制同步](sync/README.md#同步预检查与强制同步) · [插件整包同步](sync/README.md#外部插件同步与版本) · [查看升版、下架与排除规则](sync/README.md#外部技能同步与版本) · [同步任务、明细与重试接口](sync/README.md#能力目录)

### 安装位置与代号

[查询生效顺序、覆盖确认和卸载规则](installations/README.md#安装位置与代号)

### 已安装技能目录

[系统技能入口与固定版本](installations/README.md#系统安装技能) · [查找个人和项目在安装分支中的路径](installations/README.md#已安装技能目录) · [查看本机项目链接和版本快照](installations/README.md#本机项目技能安装)

### 执行与分发边界

[查看回合派发时的权限和能力解析](experts/README.md#执行与分发边界)

### 市场来源配置

[配置官方和外部来源](repositories/README.md#市场来源配置) · [管理后台操作](../product-interaction/admin-pages.md)

### 官方市场来源

[查看来源编码、仓库地址和初始化方式](repositories/README.md#官方市场来源)

### 官方仓库凭据与连接测试

[核对凭据、连接测试和写入条件](repositories/README.md#官方仓库凭据与连接测试)

### 专家上架并被成员安装

[追踪从发布到成员安装的修订](experts/README.md#专家上架并被成员安装)
