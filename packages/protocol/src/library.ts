import { z } from 'zod'

const id = z.uuid()
const cleanText = (maximum: number) => z.string().trim().min(1).max(maximum)
  .refine((value) => !value.includes('\u0000'))
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const timestamp = z.iso.datetime({ offset: true })
const httpsUrl = z.url({ protocol: /^https$/ }).max(2_048)

export const libraryUploadSizeLimit = 32 * 1024
export const libraryUploadExtensions = ['.md', '.txt', '.csv', '.json', '.log'] as const
export const librarySourceKindSchema = z.enum(['model', 'feishu', 'bos'])
export const libraryItemTypeSchema = z.enum([
  'markdown', 'text', 'document', 'spreadsheet', 'base', 'image', 'slides', 'site', 'file',
])
export const libraryViewSchema = z.enum(['all', 'mine', 'recent'])
export const librarySpaceSummarySchema = z.object({
  id,
  sourceId: id,
  name: z.string(),
  role: z.enum(['owner', 'member']),
})
export const librarySpaceSchema = librarySpaceSummarySchema.extend({
  overview: z.object({ markdown: z.string(), revision }),
})
export const librarySourceSchema = z.object({
  id,
  kind: librarySourceKindSchema,
  name: z.string(),
  spaces: z.array(librarySpaceSummarySchema),
})
export const librarySourcesSchema = z.array(librarySourceSchema)
export const libraryItemSchema = z.object({
  id,
  sourceId: id,
  name: z.string(),
  type: libraryItemTypeSchema,
  updatedAt: timestamp,
  versionId: id.nullable(),
  spaceIds: z.array(id),
  canPreview: z.boolean(),
  canUseInChat: z.boolean(),
  sourceUrl: httpsUrl.optional(),
}).refine((item) => !item.canUseInChat || item.versionId !== null)
export const libraryItemsSchema = z.object({ items: z.array(libraryItemSchema), nextCursor: z.string().nullable() })
export const libraryPreviewSchema = z.object({ name: z.string(), text: z.string() })
export const libraryMembersSchema = z.array(z.object({ id, displayName: z.string() }))
export const libraryObjectsSchema = z.object({
  items: z.array(z.object({ key: z.string(), name: z.string(), type: libraryItemTypeSchema })),
  nextCursor: z.string().nullable(),
})

export const createLibrarySpaceSchema = z.strictObject({
  sourceId: id,
  name: cleanText(80),
  memberIds: z.array(id).max(50).optional(),
})
export const updateLibraryOverviewSchema = z.strictObject({
  markdown: z.string().max(16_000).refine((value) => !value.includes('\u0000')),
  revision,
})
const placement = { sourceId: id, spaceId: id.optional() }
export const addLibraryItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('upload'), ...placement, name: cleanText(180),
    contentBase64: z.base64().min(1).max(Math.ceil(libraryUploadSizeLimit / 3) * 4),
  }),
  z.strictObject({ kind: z.literal('link'), ...placement, url: httpsUrl }),
  z.strictObject({ kind: z.literal('external'), ...placement, key: cleanText(2_048) }),
])

export type LibrarySourceKind = z.infer<typeof librarySourceKindSchema>
export type LibraryItemType = z.infer<typeof libraryItemTypeSchema>
export type LibraryView = z.infer<typeof libraryViewSchema>
export type LibrarySource = z.infer<typeof librarySourceSchema>
export type LibrarySpaceSummary = z.infer<typeof librarySpaceSummarySchema>
export type LibrarySpace = z.infer<typeof librarySpaceSchema>
export type LibraryItem = z.infer<typeof libraryItemSchema>
export type LibraryItems = z.infer<typeof libraryItemsSchema>
export type LibraryPreview = z.infer<typeof libraryPreviewSchema>
export type LibraryMember = z.infer<typeof libraryMembersSchema>[number]
export type LibraryObjects = z.infer<typeof libraryObjectsSchema>
export type CreateLibrarySpaceInput = z.infer<typeof createLibrarySpaceSchema>
export type UpdateLibraryOverviewInput = z.infer<typeof updateLibraryOverviewSchema>
export type AddLibraryItemInput = z.infer<typeof addLibraryItemSchema>
