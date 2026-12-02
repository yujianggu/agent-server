import { z } from 'zod'

export const idSchema = z.uuid()
const timestamp = z.iso.datetime({ offset: true })
const positiveSequence = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const cursor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const providerId = z.literal('codex')
const messageText = z.string().max(40_000)
  .refine((text) => text.trim().length > 0, '请输入消息')
  .refine((text) => !text.includes('\u0000'), '消息含有无效字符')
export const fileRefSchema = z.strictObject({ kind: z.enum(['attachment', 'library']), id: idSchema })
const fileRefs = z.array(fileRefSchema).max(4).optional()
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
  projectId: idSchema.optional(),
  defaultExpertId: idSchema.optional(),
  pluginIds: z.array(idSchema).max(20).optional(),
  fileRefs,
})
export const continueSchema = z.union([
  z.strictObject({ text: messageText, expertOverrideId: idSchema.optional(), fileRefs }),
  z.strictObject({ retryOfTurnId: idSchema }),
])
export const viewStateSchema = z.strictObject({ pinned: z.boolean().optional(), archived: z.boolean().optional() }).refine(
  (input) => input.pinned !== undefined || input.archived !== undefined,
)

export const projectSchema = z.object({ id: idSchema, name: z.string(), icon: z.string().optional() })
const namedOption = projectSchema.pick({ id: true, name: true })
export const homeOptionsSchema = z.object({
  providerId,
  available: z.boolean(),
  projects: z.array(projectSchema),
  experts: z.array(namedOption),
  plugins: z.array(namedOption),
  capabilities: z.object({ files: z.boolean(), library: z.boolean(), plugins: z.boolean() }),
})
export const conversationSchema = z.object({
  id: idSchema,
  title: z.string(),
  projectId: idSchema.nullable(),
  providerId,
  defaultExpertId: idSchema.nullable(),
  pinned: z.boolean(),
  archived: z.boolean(),
  updatedAt: timestamp,
})
export const homeSchema = z.object({
  projects: z.array(projectSchema),
  pinned: z.array(conversationSchema),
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
export const turnStatusSchema = z.enum(['queued', 'running', 'stopping', 'completed', 'stopped', 'failed'])
export const turnSchema = z.object({
  id: idSchema,
  userMessageId: idSchema,
  status: turnStatusSchema,
  errorCode: z.string().nullable(),
  outcome: z.enum(['known', 'unknown']).nullable(),
})
export const conversationDetailSchema = z.object({
  conversation: conversationSchema,
  messages: z.array(messageSchema),
  turns: z.array(turnSchema),
  activeTurn: turnSchema.nullable(),
  cursor,
  nextCursor: z.string().nullable(),
})
export const submissionSchema = z.object({ conversationId: idSchema, messageId: idSchema, turnId: idSchema })
const eventFields = { conversationId: idSchema, turnId: idSchema, seq: positiveSequence, occurredAt: timestamp }
const turnPayload = z.object({ turn: turnSchema })
export const conversationEventSchema = z.discriminatedUnion('type', [
  z.object({ ...eventFields, type: z.literal('turn.queued'), data: turnPayload }),
  z.object({ ...eventFields, type: z.literal('turn.started'), data: turnPayload }),
  z.object({ ...eventFields, type: z.literal('turn.stopping'), data: turnPayload }),
  z.object({ ...eventFields, type: z.literal('turn.finished'), data: turnPayload }),
  z.object({ ...eventFields, type: z.literal('message.delta'), data: z.object({ messageId: idSchema, text: z.string(), sequence: positiveSequence, createdAt: timestamp }) }),
  z.object({ ...eventFields, type: z.literal('message.updated'), data: z.object({ message: messageSchema }) }),
])

export const errorSchema = z.object({ code: z.string(), message: z.string(), requestId: z.string(), activeTurnId: idSchema.optional() })
export const responseSchema = <T extends z.ZodType>(data: T) => z.discriminatedUnion('success', [
  z.object({ success: z.literal(true), data }),
  z.object({ success: z.literal(false), error: errorSchema }),
])
export const pageSchema = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() })

export type FileRef = z.infer<typeof fileRefSchema>
export type UploadAttachmentInput = z.infer<typeof uploadAttachmentSchema>
export type Attachment = z.infer<typeof attachmentSchema>
export type LibraryFile = z.infer<typeof libraryFileSchema>
export type NewConversationInput = z.infer<typeof newConversationSchema>
export type ContinueInput = z.infer<typeof continueSchema>
export type ViewStateInput = z.infer<typeof viewStateSchema>
export type Project = z.infer<typeof projectSchema>
export type Home = z.infer<typeof homeSchema>
export type HomeOptions = z.infer<typeof homeOptionsSchema>
export type Conversation = z.infer<typeof conversationSchema>
export type ConversationDetail = z.infer<typeof conversationDetailSchema>
export type Message = z.infer<typeof messageSchema>
export type Turn = z.infer<typeof turnSchema>
export type TurnStatus = z.infer<typeof turnStatusSchema>
export type Submission = z.infer<typeof submissionSchema>
export type ConversationEvent = z.infer<typeof conversationEventSchema>
export type ErrorResponse = z.infer<typeof errorSchema>
export type Page<T> = { items: T[]; nextCursor: string | null }
