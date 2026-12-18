# 会话与执行的动作与函数

[主题索引](README.md) · [能力目录](capability-catalog.md) · [结构化本体](ontology.yaml) · [生命周期与不变量](lifecycle-and-invariants.md)

## 提交和停止

| 动作 | 入口与前置条件 | 持久化结果 |
| --- | --- | --- |
| `CreateConversationWithTurn` | `POST /api/v1/conversations`。当前用户具有执行资格，目标项目可访问，输入、专家和资料引用有效，HTTP 请求携带幂等键。 | 返回 `201` 及会话、消息和回合 ID。未指定项目时选择个人项目。一次事务完成新会话、首条消息、排队回合、作业、事件和回执。 |
| `SubmitOrRetryTurn` | `POST /api/v1/conversations/{conversationId}/turns`。核验执行资格和现有会话及资料权限，会话可执行且无活动回合。重试目标须是该会话最新的失败回合。 | 返回 `202` 及会话、消息和回合 ID。续聊写入新消息，重试沿用原消息而写入新回合。两种路径都记录作业和事件。 |
| `StopTurn` | `POST /api/v1/conversations/{conversationId}/turns/{turnId}/stop`。可锁定当前用户的会话，回合及作业匹配。 | 返回回合的当前状态。尚未派发时直接结束，已派发时记录停止请求并通知执行器中止。 |
| `ClaimExecutionJob` | 后台 `ExecutionJobs.claim`。候选状态和租约版本仍匹配。 | 领取或接管作业并递增租约版本。排队回合首次领取时进入运行并追加启动事件。 |
| `RequeueExpiredClaim` | 后台 `ExecutionJobs.recover`。仅回收未派发且租约过期的作业。 | 清除旧租约，重新排队原作业。 |
| `DispatchTurn` | 后台 `createRunner`。当前租约有效，二次校验项目及资料、专家权限，确认上游线程绑定。 | `beginDispatch` 保存资料版本及专家能力快照后标记派发。适配器关联上游回合并持久化回复。 |
| `RecoverDispatchedTurn` | 后台 `createRunner` 恢复分支。接管已派发作业后复核会话和资料权限。 | 核对上游历史并写入可确认的映射及回复，随后将核对结果交给终态逻辑。 |
| `FinalizeTurn` | 后台 `ExecutionJobs.finish`。租约仍有效。 | 提交回合终态，关闭作业并追加终态事件。 |

HTTP 幂等记录按用户、目标范围、操作和键定位。首次提交的目标范围是 `conversations`，续聊和重试使用会话主键的十进制字符串。提交类型分别使用 `create`、`continue` 和 `retry`。同键同请求返回已存结果，同键不同请求返回 `IDEMPOTENCY_CONFLICT`。项目与会话访问校验先于幂等回放。首次提交回放还验证原会话仍可访问。 [提交、回执及权限证据](sources.md)

### 从重试动作追到对象、关系和逻辑

| 要查的内容 | 本体元素与实际行为 |
| --- | --- |
| 动作 | `SubmitOrRetryTurn` 接收会话 ID 和 `retryOfTurnId`，触发对已有输入的新尝试。 |
| 对象 | `Conversation` 为访问边界，`Message` 提供原输入，新建 `Turn` 和 `ExecutionJob`，追加 `ConversationEvent`。 |
| 关系 | `UserMessageStartsTurn` 把新回合关联到原消息。`TurnRetriesPreviousTurn` 记录前一回合，`TurnQueuesExecutionJob` 关联新作业。 |
| 逻辑 | `CommitTurnSubmission` 在事务内处理权限和幂等回放。`ResolveRetrySource` 保证指定回合是该会话最后一个失败回合。 |
| 治理 | `ProtectConversationScope` 核验会话及项目所有权。`GuardSubmissionAndRecovery` 限定活动回合数和同键重放。`RecheckLibraryAccess` 约束资料的使用范围。 |

成功后，新回合进入 `queued`，原消息仍可用于追溯输入。新尝试有独立的回合 ID。 [提交事务与回归证据](sources.md)

派发时使用现有上游线程，或在首次执行时建立会话与上游线程绑定。有版本化资料输入时，保存回合与资料版本之间的摘录记录。观察到上游回合后才补齐其引用，收到回复后才建立回合与助手消息的链接。 [作业和上游适配器](sources.md)

## 历史与会话维护

| 功能 | 入口与适用范围 | 输出或副作用 |
| --- | --- | --- |
| 查询会话及历史 | `GET /api/v1/conversations`、`GET /api/v1/conversations/{conversationId}`、`GET /api/v1/conversations/{conversationId}/messages`。服务端按身份与视图过滤，历史读取复核相关资料权限。 | 列表返回当前查询范围。详情返回持久化的消息与回合、活动回合和 SSE 游标。早期消息按 `before` 游标分页。 |
| 订阅事件 | `GET /api/v1/conversations/{conversationId}/events`。按 `after` 或 `Last-Event-ID` 续收，轮询并推送前复核授权。 | 返回游标之后的持久化事件。过期游标触发详情刷新，SSE 连接结束后作业继续由后台执行器处理。 |
| 会话改名及删除 | `PATCH/DELETE /api/v1/conversations/{conversationId}`。须是当前用户有权访问的普通会话。关联定时任务时由任务能力管理。删除时须无活动回合。 | 改名更新标题。删除在事务内清理应用侧会话、消息、事件、作业、映射和续聊/重试回执。 |
| 归档及置顶 | `PATCH /api/v1/conversations/{conversationId}/view-state`。针对当前用户可访问会话。 | 按会话和用户维护时间戳，影响会话列表投影。 |
| 回合反馈 | `PATCH /api/v1/conversations/{conversationId}/turns/{turnId}/feedback`。当前会话历史可访问，目标回合已结束并且存在非空助手回复。 | 设置或清除反馈。实际发生变化时追加 `turn.feedback`。 |
| 上传文本附件 | `POST /api/v1/attachments`。调用者账号有效，附件服务启用，输入通过协议和适配器检查。 | 在用户目录中保存附件，返回可供提交引用的 `ready` 标识。 |

删除会话时，应用侧的上游映射、附件引用及资料版本引用随会话记录清除。附件文本、资料版本及上游线程内容仍由各自来源管理。 [会话删除证据](sources.md)

## 定位实现

| 函数 | 何时使用 |
| --- | --- |
| `visibleConversation` | 按会话主键查询，并核验账号状态、会话与项目归属及关联资料空间访问权。 |
| `submitInTransaction`、`claimRequest` 与 `recordRequest` | 核查消息、回合、作业、事件和回执是否在同一事务完成，以及是否正确区分幂等命中与新提交。 |
| `ExecutionJobs.authorizeExecution`、`ExecutionJobs.beginDispatch` | 区分作业领取与派发。派发前验证租约、权限、上游线程及本机技能标记，并持久化即将用于上游的输入。 |
| `nextCandidate`、`createRunner.checkPlugins`、`PluginChangeResolver.inspect` | 领取作业时分别读取系统与所有者插件标记。新回合授权后异步核验本地插件仓库，跳过已派发回合的恢复。 |
| `ExecutionJobs.pluginNotice`、`turnsWithNotices` | 同一会话的最新回合按核验结果变化追加 `turn.plugin_notice`。历史回放和分页将状态投影到回合的 `pluginNotice`。 |
| `nextCandidate`、`SkillChangeResolver.inspect` | 作业领取时分别读取用户与系统技能标记，新回合授权后核对当前安装环境、固定版本和待处理差异。 |
| `codexSkillLocation`、`prepareProjectSkills`、`discoverAvailableSkills` | 检查项目实体目录、受管链接及原生发现结果，区分可隔离的单项故障和阻止派发的错误。 |
| `ProviderInput.skillNotice`、`skillReporter`、`ExecutionJobs.skillNotices` | 记录内部诊断。在独立短事务内批量写入应展示的状态变化，供 SSE 和历史读取。 |
| `explicitSkillInputs`、`bindSkillReader` | 检查用户显式点名如何转换为原生输入，以及只读工具如何限制当前线程、回合和可用技能。 |
| `executionContext` | 解析附件及指定版本资料。重试可使用已记录的资料摘录长度与摘要进行一致性核验。 |
| `CodexProvider.reconcile` | 上游响应丢失或应用接手已派发回合时，使用上游回合 ID 或精确的客户端关联键确认已结束的回合。 |
| `createEventStream` | 恢复事件游标，执行持续授权检查，并按序从本平台的事件记录推送。 |

先沿 [证据索引](sources.md) 核对入口、事务及执行器，再按 [生命周期与不变量](lifecycle-and-invariants.md#验证范围) 核对已有测试覆盖。
