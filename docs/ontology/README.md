# Agent Server 平台本体知识库

本体描述平台里有哪些业务对象、它们怎样关联、谁能进行哪些操作，以及操作会产生什么结果。领域专题覆盖身份与项目、会话与执行、专家与能力、资料空间、工作台和后台配置。产品交互专题按页面或操作提供查阅入口。

本体保存可复用的建议方案和有证据的系统事实。实现前的详细设计从本体获取业务上下文、建议和约束。交付后，根据源码、协议或测试核对实际行为，再回填系统事实。

## 核心元素

采用 Palantir Foundry 将数据、逻辑、动作和安全关联起来的原则。可以从一个业务动作出发，查到它操作哪些对象、影响哪些关系、调用什么逻辑、受哪些规则约束，再沿证据定位实现。 [Palantir 本体系统架构](https://www.palantir.com/docs/foundry/architecture-center/ontology-system) · [Palantir 核心概念](https://www.palantir.com/docs/foundry/ontology/core-concepts)

| 元素 | 在本库中的表达 | 以「继续或重试会话」为例 |
| --- | --- | --- |
| **对象与属性** | `objectTypes` 和 `properties`，记录对象身份、状态及数据来源。 | `Conversation` 会话、`Message` 用户消息、`Turn` 执行回合、`ExecutionJob` 执行作业。 |
| **关系** | `linkTypes`，用 `from`、`to` 和基数描述对象如何关联。 | 会话包含回合，用户消息发起回合，回合生成执行作业。重试回合指向上一次执行尝试。 |
| **逻辑** | `functions`，记录作用对象、计算或判断以及实现入口。 | `CommitTurnSubmission` 把新回合、作业和事件写入同一事务。重试分支调用 `ResolveRetrySource`，核验失败回合并定位原消息。 |
| **动作** | `actionTypes`，记录入口、参数、前置条件、目标对象、逻辑、适用规则和变更。 | `SubmitOrRetryTurn` 通过 `POST /api/v1/conversations/{conversationId}/turns` 提交。续聊写入新消息，重试沿用原消息并创建新回合。 |
| **权限与规则** | `governance`，由动作引用实际适用的授权和不变量。 | `ProtectConversationScope` 核验会话归属，`GuardSubmissionAndRecovery` 约束幂等和活动回合，`RecheckLibraryAccess` 约束关联资料访问。 |

在 YAML 中沿 `SubmitOrRetryTurn` 的 `parameters` 和 `changes` 查阅入参与条件变更，再沿 `targets`、`logic`、`policies` 和 `linkEffects` 定位对象、函数、规则与关系。 [会话本体定义](conversation-execution/ontology.yaml) · [动作与函数](conversation-execution/actions-and-functions.md)

## 主题索引

| 主题 | 核心对象 | 能力核对入口 |
| --- | --- | --- |
| [身份与项目](identity-projects/README.md) | 平台用户、登录会话、私有项目 | [账号管理、身份与项目](identity-projects/capability-catalog.md) |
| [会话与执行](conversation-execution/README.md) | 会话、消息、回合、执行任务、Provider 线程 | [对话、附件、执行与恢复](conversation-execution/capability-catalog.md) |
| [专家、技能与插件](expertise-capabilities/README.md) | 专家、技能、插件、版本、发布任务、发布记录、安装、市场条目与来源同步 | [专家目录、能力开发、市场与安装](expertise-capabilities/capability-catalog.md) |
| [资料空间](library/README.md) | 资料来源、空间、条目、版本、空间成员 | [空间与条目、查询、项目和飞书](library/capability-catalog.md) |
| [工作台与后台配置](workplace-operations/README.md) | 工作项、定时任务、业务系统、看板、数据字典、服务端工作目录 | [工作台、计划执行与后台配置](workplace-operations/capability-catalog.md) |

## 数据实体索引

按表名查找对应的本体对象、关系、支撑记录及实现证据。 [数据实体索引](data-entities.md)

## 产品交互索引

成员端和后台新建或调整单选下拉框时，默认采用[单选下拉框通用方案](product-interaction/README.md#单选下拉框通用方案)，以「安装技能」的安装位置为样例。

**新建或调整列表页时，设计、开发和验收默认采用[列表页通用方案](product-interaction/list-pages.md)**，统一多选、删除和查看详情的交互。先核对所属领域的操作权限、对象状态和删除影响。

[产品交互专题](product-interaction/README.md)按具体页面和操作记录工作台、会话、项目、专家、资料等成员端行为，以及后台入口、列表、详情、编辑和可复用建议。可沿关联领域核对业务权限、状态和数据来源。

```mermaid
flowchart LR
    User[平台用户] -->|拥有| Project[项目]
    Project -->|归组| Conversation[会话]
    Conversation -->|包含| Turn[回合]
    Expert[专家] -->|为回合提供配置| Turn
    Task[定时任务] -->|关联| Conversation
    Space[资料空间] -->|提供资料范围| Conversation
    User -->|通过成员关系访问| Space
    Item[资料条目] -->|拥有| Version[资料版本]
    Version -->|被选为输入| Turn
```

## 建模原则

1. **从用例选对象。** 先写清要回答的问题，例如「谁能继续这个会话」「这次回合读取的是哪个版本」。给有身份或生命周期的实体建对象类型。多对多关联能表达归类时就用链接。关系自身带角色、有效期等业务属性时，可以建成对象，例如资料空间成员关系。
2. **把身份和关系落到实现。** 对象定义列出主键、业务标识和关键属性，关系声明方向、基数、可选性及用户、项目或平台等适用范围。显示名称、旧链接别名、上游线程 ID 与平台主键分别解释。数据库结构以共享模型经 `schema/index.mjs` 组合后的现行定义为准，API 字段及其表示以共享协议为准。 [现行 Schema 入口](../../apps/agent-server/schema/index.mjs) · [共享协议](../../packages/protocol/src/index.ts)
3. **从动作追到对象、逻辑和结果。** 记录入口、前置校验、对象或关系变化、事务、幂等或异步副作用。动作引用参与的业务对象、实际执行的函数和适用规则。用于查询、权限判断、解析标识或组装执行上下文的逻辑在 `functions` 中定位。 [Palantir 动作类型](https://www.palantir.com/docs/foundry/action-types/overview)
4. **把授权写成可追溯的规则。** 记录谁在什么条件下能查、能改或能把资料交给模型。区分所有者、平台管理员、资料空间成员和源端授权等实际适用条件，引用服务端执行点。实际授权由服务端按当前身份和对象状态判定。 [Palantir 对象权限](https://www.palantir.com/docs/foundry/object-permissioning/overview)
5. **按具体页面或功能记录系统事实。** 写明发生在哪个页面或功能、什么操作触发、当前系统怎样响应，并链接能验证该行为的源码、协议或测试。各页面是否采用某个方案，以该页面的实现和证据为准。
6. **提炼可复用的建议方案。** 记录建议的适用范围、使用理由和依据。已有默认方案时优先沿用，因领域规则或页面任务需要例外时记录原因和替代交互。已确认的业务决策可提炼进本体，实际执行情况在实现验证后记录。

## 文件约定与维护

参考 factory-pqcp `knowledge/system` 在 `865bfc4d3` 的组织方式。领域主题维护能力目录，复杂流程可补充对象、动作或生命周期说明，由当前主题的 `README.md` 统一导航。

| 文件 | 内容 |
| --- | --- |
| `README.md` | 主题边界、关键关系、业务流程和相邻主题入口。 |
| `ontology.yaml` | 可解析的领域模型，包含对象、关系、动作、函数、治理和待核验项。页面或功能事实与建议方案按需写在 `systemFacts` 和 `recommendations`。 |
| `sources.md` | 主题内证据 ID、源码、协议或测试所支持的结论，以及建议方案的确认依据和环境待核验项。 |
| `capability-catalog.md` | 把业务入口、动作或查询、适用范围和证据串起来。部署依赖、兼容路径或待核验范围随对应能力记录。 |
| `data-entities.md` | 从现行数据库表反查领域对象、业务关系及支撑记录。 |

每个专题的 `ontology.yaml` 声明 `schemaVersion: agent-server.ontology/v1`，`id` 与主题目录同名。对象 ID 在全库唯一，跨主题使用对象时在 `imports` 里声明其定义主题和对象 ID。链接的 `from`、`to` 引用对象 ID。其他条目的 ID 在各自主题和集合内唯一。

较长的专题可以[按业务问题拆分](expertise-capabilities/README.md)。在 `ontology.yaml` 的 `parts` 列出分册名，例如 `sync`。每个分册使用独立子目录。[sync/README.md](expertise-capabilities/sync/README.md) 集中记录规则、能力目录和实现证据，[sync/ontology.yaml](expertise-capabilities/sync/ontology.yaml) 只写本分册负责的定义。专题内共用对象 ID、证据 ID 和导入，跨专题引用仍沿用原专题 ID。[分册校验规则](validation.md#分册校验)

`primaryKey` 引用 `properties` 中的字段名。对象或关系通过 `tables` 关联当前共享数据模型。数据库属性采用列名，投影属性用 `derivedFrom` 标注来源。有稳定取值集合的领域概念可以在 `valueTypes` 定义，通过属性或参数的 `valueType` 引用。跨主题复用值类型时，在 `imports` 声明来源，并使用 `主题ID.值类型ID`。有协议或源码证明多种对象遵循共同契约时，使用 `interfaces` 声明共同属性及实现对象。

- **入口与参数**由 `entryPoint` 记录一个或多个真实入口，`parameters` 记录名称、来源、类型和必填标记。对象型请求体可使用共享协议的 Schema 名称。条件参数用 `when` 说明何时适用。
- **对象变更**由 `changes` 记录目标对象、创建、更新、删除或写入操作，以及可确定的字段和触发条件。字段引用必须来自该对象的 `properties`。
- **关系和副作用**由 `linkEffects` 引用受影响的关系，方向与条件写在 `effects`。外部调用、会话 Cookie、异步同步等副作用可用 `sideEffects` 记录。
- **逻辑和授权**由 `logic`、`policies` 引用同主题的函数和规则。函数通过 `objects` 声明其处理的对象。各条目的 `evidence` 指向证据页，入口和实现字段使用可定位的路由或符号名。

`source_verified` 表示有当前仓库证据。部署开关、第三方联调、数据实例与环境验收记在 `knownGaps` 或证据页。现行兼容行为可标记 `legacy_compatibility`，并链接实际实现。

`systemFacts` 逐条使用 `page` 或 `feature` 定位范围。`description` 记录当前可观察的行为，`evidence` 引用主题证据页。涉及页面内的具体操作时，可同时填写 `page` 和 `feature`。

`recommendations` 使用 `scope` 指明适用范围、`description` 记录建议、`rationale` 说明使用理由、`evidence` 引用建议的确认依据或参考实现。

变更对象、关系、动作、权限或页面行为时，先从索引找主题，核对可复用定义和受影响的链接，再同步 YAML 与证据页。系统事实引用现行源码、协议、模型或测试。实现前的详细设计是当次交付的过渡材料。新增主题或跨主题链接时检查对象 ID、证据 ID 和相对路径能否解析。这里维护的是研发知识，资料空间内的业务资料仍由资料目录和存储来源管理。

知识库变更后运行 `npm run test:ontology`，检查模型、证据和导航链接。具体检查范围见 [本体校验](validation.md)。
