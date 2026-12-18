# 会话与执行能力目录

从 HTTP 入口或后台触发点定位本体模型。表中能力基于当前源码，部署条件见本页末尾。模型定义记录动作参数、对对象的变更、所用函数和规则。 [结构化定义](ontology.yaml) · [证据索引](sources.md)

| 功能 | 入口或触发 | 对应动作或查询 | 证据 |
| --- | --- | --- | --- |
| 打开会话首页及获取输入选项 | `GET /api/v1/home`、`GET /api/v1/home/options` | `ReadConversationHome`、`ResolveConversationOptions`。个人项目缺失时由身份与项目主题的 `EnsurePersonalProject` 保证存在。 | E-EXEC-03、04、13 |
| 搜索及浏览会话 | `GET /api/v1/conversations`、`GET /api/v1/conversations/search` | `ListVisibleConversations` | E-EXEC-03、04 |
| 读取详情及历史消息 | `GET /api/v1/conversations/{conversationId}`、`GET /api/v1/conversations/{conversationId}/messages` | `ResolveVisibleConversation`、`ReadConversationHistory` | E-EXEC-02、03、04 |
| 续收回合和消息事件 | `GET /api/v1/conversations/{conversationId}/events` | `OpenConversationEventStream` | E-EXEC-03、07、12 |
| 开启新会话、续聊或重试 | `POST /api/v1/conversations`、`POST /api/v1/conversations/{conversationId}/turns` | `CreateConversationWithTurn`、`SubmitOrRetryTurn` | E-EXEC-03、05、11 |
| 修改、删除普通会话 | `PATCH` 或 `DELETE /api/v1/conversations/{conversationId}` | `RenameConversation`、`DeleteConversation` | E-EXEC-03、04 |
| 置顶与归档 | `PATCH /api/v1/conversations/{conversationId}/view-state` | `SetConversationViewState` | E-EXEC-03、04 |
| 停止活动回合或评价历史回复 | `POST /api/v1/conversations/{conversationId}/turns/{turnId}/stop`、`PATCH /api/v1/conversations/{conversationId}/turns/{turnId}/feedback` | `StopTurn`、`SetTurnFeedback` | E-EXEC-02、03、04、06 |
| 上传会话文本附件 | `POST /api/v1/attachments` | `UploadTextAttachment`、`PersistActorAttachment` | E-EXEC-03、08 |
| 领取回合和回收过期的未派发作业 | 执行器主循环，`ExecutionJobs.claim` 与 `ExecutionJobs.recover` | `ClaimExecutionJob`、`RequeueExpiredClaim` | E-EXEC-06、11 |
| [异步核验插件仓库](README.md#聊天触发的插件仓库核验) | 新回合授权后核验系统和当前项目，恢复已派发回合时跳过。与技能加载独立 | `ClaimExecutionJob`、`LeaseAvailableExecution`、`DispatchTurn`、`CheckPluginRepository` | E-EXEC-23 |
| [检测独立技能变更](../expertise-capabilities/installations/README.md#技能变更与本地确认) | 领取作业时分别读取用户与系统技能标记，新回合授权后核对安装环境，按需比对受管清单。恢复路径跳过比对 | `ClaimExecutionJob`、`LeaseAvailableExecution`、`DispatchTurn`、`CheckUserSkillChange` | E-EXEC-17 |
| [本机 Codex 原生技能加载](README.md#本机-codex-如何加载) | 以项目实际工作目录核验原生发现结果，为已授权的 `$name` 追加原生技能输入，绑定当前回合的只读工具 | `DispatchTurn`、`LoadCodexProjectSkills`、`ReadCodexProjectSkill` | E-EXEC-18、19、20 |
| [技能异常与恢复提示](README.md#技能异常与重试) | 核验隔离结果，点名仍不可用的受管项时停止本轮派发。通过会话事件和历史回合提供状态提示 | `DispatchTurn`、`LoadCodexProjectSkills`、`RecordSkillNotice` | E-EXEC-18、21 |
| [派发专家绑定的技能指引](README.md#聊天中的技能使用) | `createRunner` 解析和复核专家能力，保存引用后由 Codex 发送本轮指引 | `DispatchTurn`、`PersistDispatch`、`RunTurnProvider` | E-EXEC-14、15 |
| 启动上游回合、接管已派发作业、提交终态 | `createRunner` 的执行分支和恢复分支，`ExecutionJobs.finish`。Codex 按页核对近期回合，限制单条响应大小 | `DispatchTurn`、`RecoverDispatchedTurn`、`FinalizeTurn` | E-EXEC-06、08、10、13、22 |

资料目录、资料空间权限、预览和版本的能力记录在 [资料空间](../library/README.md)。本地目录扫描兼容入口 `GET /api/v1/library/files` 在具备本地附件适配能力且未传目录筛选参数时读取旧式本地资料。上传附件、旧式本地资料和版本化资料的引用范围由协议与适配器区分。 [证据索引](sources.md)

真实环境中的可选模型、附件与资料执行开关、跨主机上游路由仍需按环境核验，现有边界见 [本体定义](ontology.yaml) 的 `knownGaps` 和 [生命周期与不变量](lifecycle-and-invariants.md)。应用内事件游标及失效处理以当前源码为准。
