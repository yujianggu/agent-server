import { z } from 'zod'
import { bigintIdSchema, timestamp } from './primitives.js'

export const marketSyncStatusSchema = z.enum(['pending', 'running', 'success', 'partial_success', 'failed'])
export const marketSyncStartSchema = z.strictObject({ force: z.boolean().optional() })
const count = z.int().nonnegative()
const optionalText = z.string().nullable()
export const marketSyncTaskSchema = z.object({
  id: bigintIdSchema,
  sourceCode: z.string(),
  sourceName: z.string(),
  repoUrl: z.string(),
  repoRef: z.string(),
  skillsRoot: z.string(),
  internalBranch: z.string(),
  triggerType: z.enum(['manual', 'retry', 'scheduled']),
  force: z.boolean().optional(),
  noChanges: z.boolean().optional(),
  parentTaskId: bigintIdSchema.nullable(),
  operatorUsername: z.string(),
  upstreamCommit: optionalText,
  beforeCommit: optionalText,
  afterCommit: optionalText,
  status: marketSyncStatusSchema,
  phase: z.enum(['preparing', 'scanning', 'validating', 'comparing', 'writing_git', 'publishing', 'finished']),
  totalCount: count,
  createdCount: count,
  updatedCount: count,
  unchangedCount: count,
  unlistedCount: count,
  relistedCount: count,
  skippedCount: count,
  failedCount: count,
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  errorMessage: optionalText,
})
const metadata = z.record(z.string(), z.unknown()).nullable()
export const marketSyncDetailSchema = z.object({
  id: bigintIdSchema,
  marketItemId: bigintIdSchema.nullable(),
  skillCode: optionalText,
  skillName: optionalText,
  repoPath: optionalText,
  action: z.enum(['create', 'update', 'unchanged', 'unlist', 'relist', 'skip']),
  status: z.enum(['success', 'failed', 'skipped']),
  beforeVersion: count.nullable(),
  afterVersion: count.nullable(),
  beforeStatus: optionalText,
  afterStatus: optionalText,
  beforeContentHash: optionalText,
  afterContentHash: optionalText,
  beforeCommit: optionalText,
  afterCommit: optionalText,
  beforeMetadata: metadata,
  afterMetadata: metadata,
  errorCode: optionalText,
  message: optionalText,
})
export const marketSyncTasksSchema = z.object({ items: z.array(marketSyncTaskSchema), total: count })
export const marketSyncRecordSchema = z.object({ task: marketSyncTaskSchema, details: z.array(marketSyncDetailSchema) })
export const marketExclusionsSchema = z.object({ items: z.array(z.object({ skillCode: z.string(), reason: optionalText })) })
export type MarketSyncTask = z.infer<typeof marketSyncTaskSchema>
export type MarketSyncDetail = z.infer<typeof marketSyncDetailSchema>
export type MarketSyncRecord = z.infer<typeof marketSyncRecordSchema>
export type MarketExclusions = z.infer<typeof marketExclusionsSchema>
