import { z } from 'zod'
import { conversationIdSchema, expertIdSchema, idSchema, libraryIdSchema, libraryReferenceSchema, projectIdSchema, reservedDirectoryName, timestamp, turnStatusSchema } from './primitives.js'
import { modelCatalogSchema, modelIdSchema } from './models.js'
import { directoryIcons as projectIcons } from './directory-icons.js'
import { expertSourceSchema } from './experts.js'
import { marketSkillCodeSchema } from './market.js'
import { managedSkillIdSchema, skillReplacementSchema } from './managed-skills.js'

export { conversationIdSchema, expertIdSchema, idSchema, libraryIdSchema, libraryReferenceSchema, projectIdSchema, turnStatusSchema } from './primitives.js'
export * from './tasks.js'

export * from './library.js'
export * from './market.js'
export * from './market-sync.js'
export * from './managed-skills.js'
export * from './system-skills.js'
export * from './plugin-structure.js'
export * from './experts.js'
export * from './business-systems.js'
export * from './business-dashboards.js'
export * from './data-dictionaries.js'
export * from './work-directories.js'
export * from './models.js'
export * from './directory-icons.js'
export { projectIcons }

export function conversationIdFromPath(path: string): string | undefined {
  const pathname = path.split('?', 1)[0] ?? ''
  const id = /^\/c\/([^/]+)\/?$/.exec(pathname)?.[1]
  return id && conversationIdSchema.safeParse(id).success ? id : undefined
}

export const minimumPasswordLength = 8

const positiveSequence = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const cursor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const providerId = z.literal('codex')
const messageText = z.string().max(40_000)
  .refine((text) => text.trim().length > 0, '请输入消息')
  .refine((text) => !text.includes('\u0000'), '消息含有无效字符')
const localFileRef = z.strictObject({ kind: z.enum(['attachment', 'library']), id: idSchema })
const libraryVersionRef = z.strictObject({ kind: z.literal('library-version'), id: libraryIdSchema })
export const fileRefSchema = z.discriminatedUnion('kind', [localFileRef, libraryVersionRef])
const fileRefs = z.array(fileRefSchema).max(4).optional()
const inputFileRefs = z.array(z.discriminatedUnion('kind', [
  localFileRef, libraryVersionRef.extend({ id: libraryReferenceSchema }),
])).max(4).optional()
export const attachmentSizeLimit = 32 * 1024
export const attachmentExtensions = ['.txt', '.md', '.csv', '.json', '.log'] as const
export const uploadAttachmentSchema = z.strictObject({
  name: z.string().min(1).max(180),
  contentBase64: z.string().max(Math.ceil(attachmentSizeLimit / 3) * 4),
})
export const libraryFileSchema = z.object({ id: idSchema, name: z.string() })
export const attachmentSchema = libraryFileSchema.extend({ status: z.literal('ready') })

export const newConversationSchema = z.strictObject({
  text: messageText,
  providerId,
  projectId: projectIdSchema.optional(),
  librarySpaceId: libraryReferenceSchema.optional(),
  defaultExpertId: expertIdSchema.optional(),
  modelId: modelIdSchema.optional(),
  pluginIds: z.array(idSchema).max(20).optional(),
  fileRefs: inputFileRefs,
})
export const continueSchema = z.union([
  z.strictObject({ text: messageText, expertOverrideId: expertIdSchema.nullable().optional(), modelId: modelIdSchema.optional(), fileRefs: inputFileRefs }),
  z.strictObject({ retryOfTurnId: idSchema }),
])
export const viewStateSchema = z.strictObject({ pinned: z.boolean().optional(), archived: z.boolean().optional() }).refine(
  (input) => input.pinned !== undefined || input.archived !== undefined,
)
export const conversationTitleLimit = 80
export const renameConversationSchema = z.strictObject({
  title: z.string().trim().min(1, '请输入聊天标题')
    .refine((title) => [...title].length <= conversationTitleLimit, `聊天标题最多 ${conversationTitleLimit} 个字符`)
    .refine((title) => !/[\p{Cc}\p{Cs}]/u.test(title), '聊天标题不能包含控制字符或无效的 Unicode 字符'),
})

export const projectSchema = z.object({ id: projectIdSchema, name: z.string(), icon: z.string().optional() })
export const projectNameSchema = z.string()
  .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value), '项目名称不能包含控制字符或无效的 Unicode 字符')
  .trim().normalize('NFC').min(1, '请输入项目名称').max(80, '项目名称最多 80 个字符')
  .refine((value) => !/[<>:"/\\|?*]/u.test(value), '项目名称不能包含以下字符：< > : " / \\ | ? *')
  .refine((value) => value !== '.' && value !== '..', '项目名称不能是 . 或 ..')
  .refine((value) => !value.endsWith('.'), '项目名称不能以英文句点结尾')
  .refine((value) => !reservedDirectoryName.test(value), '该名称为系统保留的目录名，请更换项目名称')
export const createProjectSchema = z.strictObject({
  name: projectNameSchema,
  description: z.string().trim().min(1).max(1000).refine((value) => !value.includes('\u0000')),
  icon: z.enum(projectIcons),
})
export const projectPinSchema = z.strictObject({ pinned: z.boolean() })
export const linkProjectFileSchema = z.strictObject({ fileId: libraryReferenceSchema })
const projectRoleSchema = z.enum(['owner', 'member'])
export const projectSummarySchema = projectSchema.extend({
  description: z.string(),
  pinned: z.boolean(),
  role: projectRoleSchema,
})
export const projectsSchema = z.array(projectSummarySchema)
export const projectDetailSchema = projectSummarySchema.extend({
  latestDiscussion: z.object({ id: conversationIdSchema, title: z.string(), question: z.string() }).nullable(),
})
export const adminProjectStatusSchema = z.enum(['active', 'removed', 'all'])
export const adminProjectSchema = z.object({
  id: projectIdSchema,
  name: z.string(),
  owner: z.object({ displayName: z.string(), username: z.string() }).nullable(),
  createdAt: timestamp.nullable(),
  removedAt: timestamp.nullable(),
})
export const adminProjectsSchema = z.object({ items: z.array(adminProjectSchema), total: z.number().int().nonnegative() })
export type AdminProject = z.infer<typeof adminProjectSchema>
export type AdminProjectStatus = z.infer<typeof adminProjectStatusSchema>
const projectFileDetailsSchema = z.object({
  name: z.string(),
  canPreview: z.boolean().optional(),
  canUseInChat: z.boolean().optional(),
  sourceUrl: z.url({ protocol: /^https$/ }).optional(),
})
const legacyProjectFile = projectFileDetailsSchema.extend({ id: idSchema, kind: z.undefined().optional(), versionId: z.undefined().optional() })
const catalogProjectFile = projectFileDetailsSchema.extend({ id: libraryIdSchema, kind: z.literal('catalog'), versionId: libraryIdSchema.optional() })
export const projectFileSchema = z.union([catalogProjectFile, legacyProjectFile])
export const projectFilesSchema = z.object({
  items: z.array(projectFileSchema), available: z.boolean(), catalogAvailable: z.boolean().optional(), legacyAvailable: z.boolean().optional(),
})
export const projectFilePreviewSchema = z.union([catalogProjectFile.extend({ text: z.string() }), legacyProjectFile.extend({ text: z.string() })])
const namedOption = z.object({ id: idSchema, name: z.string() })
export const homeOptionsSchema = z.object({
  ...modelCatalogSchema.partial().shape,
  simulatedExecution: z.boolean().optional(),
  providerId,
  available: z.boolean(),
  personalProject: projectSchema,
  projects: z.array(projectSchema),
  experts: z.array(namedOption.extend({ id: expertIdSchema })),
  plugins: z.array(namedOption),
  capabilities: z.object({ files: z.boolean(), library: z.boolean(), libraryVersions: z.boolean().optional(), plugins: z.boolean() }),
})
export const conversationSchema = z.object({
  id: conversationIdSchema,
  title: z.string(),
  projectId: projectIdSchema,
  projectName: z.string(),
  projectKind: z.enum(['personal', 'project']),
  executionReadOnly: z.literal(true).optional(),
  librarySpaceId: libraryIdSchema.optional(),
  providerId,
  defaultExpertId: expertIdSchema.nullable(),
  modelId: modelIdSchema.optional(),
  pinned: z.boolean(),
  archived: z.boolean(),
  updatedAt: timestamp,
})
export const homeSchema = z.object({
  personalProject: projectSchema,
  projects: z.array(projectSchema),
  pinned: z.array(conversationSchema),
  personal: pageSchema(conversationSchema),
  recent: z.array(conversationSchema),
})
export const messageSchema = z.object({
  id: idSchema,
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  turnId: idSchema.nullable(),
  sequence: positiveSequence,
  createdAt: timestamp,
  fileRefs,
})
const turnFeedbackSchema = z.enum(['helpful', 'unhelpful'])
export const turnFeedbackUpdateSchema = z.strictObject({ feedback: turnFeedbackSchema.nullable() })
export const turnSkillNoticeSchema = z.object({
  skillCode: marketSkillCodeSchema,
  version: z.int().positive(),
  state: z.enum(['unavailable', 'recovered']),
  reason: z.enum(['source', 'install', 'discovery', 'format', 'conflict']).optional(),
})
export type TurnSkillNotice = z.infer<typeof turnSkillNoticeSchema>
export const turnSkillNoticesSchema = z.object({ notices: z.array(turnSkillNoticeSchema).min(1) })
export const turnPluginNoticeSchema = z.strictObject({ state: z.enum(['unavailable', 'recovered']) })
export type TurnPluginNotice = z.infer<typeof turnPluginNoticeSchema>
export const turnSchema = z.object({
  pluginNotice: turnPluginNoticeSchema.optional(),
  skillNotices: z.array(turnSkillNoticeSchema).optional(),
  id: idSchema,
  userMessageId: idSchema,
  modelId: modelIdSchema.optional(),
  expert: z.object({
    id: expertIdSchema, name: z.string(), version: z.number().int().positive(),
    // Preserve the original source on historical turns made before workspace-wide access was removed.
    source: expertSourceSchema.or(z.literal('workspace')).optional(),
  }).optional(),
  status: turnStatusSchema,
  errorCode: z.string().nullable(),
  outcome: z.enum(['known', 'unknown']).nullable(),
  feedback: turnFeedbackSchema.nullable().optional(),
})
export const conversationDetailSchema = z.object({
  conversation: conversationSchema,
  messages: z.array(messageSchema),
  turns: z.array(turnSchema),
  activeTurn: turnSchema.nullable(),
  cursor,
  nextCursor: z.string().nullable(),
})
export const submissionSchema = z.object({ conversationId: conversationIdSchema, messageId: idSchema, turnId: idSchema })
const eventFields = { conversationId: conversationIdSchema, turnId: idSchema, seq: positiveSequence, occurredAt: timestamp }
const turnPayload = z.object({ turn: turnSchema })
export const conversationEventSchema = z.discriminatedUnion('type', [
  z.object({ ...eventFields, type: z.literal('turn.queued'), data: turnPayload.extend({ conversationModelId: modelIdSchema.optional() }) }),
  z.object({ ...eventFields, type: z.literal('turn.started'), data: turnPayload }),
  z.object({ ...eventFields, type: z.literal('turn.stopping'), data: turnPayload }),
  z.object({ ...eventFields, type: z.literal('turn.finished'), data: turnPayload }),
  z.object({ ...eventFields, type: z.literal('turn.plugin_notice'), data: turnPluginNoticeSchema }),
  z.object({ ...eventFields, type: z.literal('turn.skill_notice'), data: turnSkillNoticesSchema }),
  z.object({ ...eventFields, type: z.literal('turn.feedback'), data: turnFeedbackUpdateSchema }),
  z.object({ ...eventFields, type: z.literal('message.delta'), data: z.object({ messageId: idSchema, text: z.string(), sequence: positiveSequence, createdAt: timestamp }) }),
  z.object({ ...eventFields, type: z.literal('message.updated'), data: z.object({ message: messageSchema }) }),
])

export const errorSchema = z.object({
  code: z.string(), message: z.string(), requestId: z.string(), activeTurnId: idSchema.optional(),
  details: z.object({
    importedSkillName: managedSkillIdSchema.optional(),
    skillReplacement: skillReplacementSchema.optional(),
    workDirectory: z.object({
      code: z.string(), reason: z.enum(['missing', 'absolute', 'unavailable', 'overlap']),
    }).optional(),
  }).optional(),
})
export const responseSchema = <T extends z.ZodType>(data: T) => z.discriminatedUnion('success', [
  z.object({ success: z.literal(true), data }),
  z.object({ success: z.literal(false), error: errorSchema }),
])
export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() })
}
export const conversationMessagesPageSchema = pageSchema(messageSchema).extend({ turns: z.array(turnSchema), cursor })

export type FileRef = z.infer<typeof fileRefSchema>
export type UploadAttachmentInput = z.infer<typeof uploadAttachmentSchema>
export type Attachment = z.infer<typeof attachmentSchema>
export type LibraryFile = z.infer<typeof libraryFileSchema>
export type NewConversationInput = z.infer<typeof newConversationSchema>
export type ContinueInput = z.infer<typeof continueSchema>
export type ViewStateInput = z.infer<typeof viewStateSchema>
export type Project = z.infer<typeof projectSchema>
export type ProjectIcon = typeof projectIcons[number]
export type CreateProjectInput = z.infer<typeof createProjectSchema>
export type ProjectSummary = z.infer<typeof projectSummarySchema>
export type ProjectDetail = z.infer<typeof projectDetailSchema>
export type ProjectFile = z.infer<typeof projectFileSchema>
export type ProjectFilePreview = z.infer<typeof projectFilePreviewSchema>
export type Home = z.infer<typeof homeSchema>
export type HomeOptions = z.infer<typeof homeOptionsSchema>
export type Conversation = z.infer<typeof conversationSchema>
export type ConversationDetail = z.infer<typeof conversationDetailSchema>
export type ConversationMessagesPage = z.infer<typeof conversationMessagesPageSchema>
export type Message = z.infer<typeof messageSchema>
export type Turn = z.infer<typeof turnSchema>
export type TurnFeedback = z.infer<typeof turnFeedbackSchema>
export type TurnStatus = z.infer<typeof turnStatusSchema>
export type Submission = z.infer<typeof submissionSchema>
export type ConversationEvent = z.infer<typeof conversationEventSchema>
export type ErrorResponse = z.infer<typeof errorSchema>
export type Page<T> = { items: T[]; nextCursor: string | null }
export * from './home-work-items.js'
