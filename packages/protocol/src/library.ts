import { z } from 'zod'
import { idSchema, libraryIdSchema, libraryReferenceSchema } from './primitives.js'

export function isLibraryPagePath(pathname: string): boolean {
  const match = /^\/library(?:\/(?:sources|spaces|items)\/([^/]+))?\/?$/.exec(pathname)
  return !!match && (!match[1] || libraryReferenceSchema.safeParse(match[1]).success)
}

const cleanText = (maximum: number) => z.string().trim().min(1).max(maximum)
  .refine((value) => !value.includes('\u0000'))
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const timestamp = z.iso.datetime({ offset: true })
const httpsUrl = z.url({ protocol: /^https$/ }).max(2_048)

export const libraryUploadSizeLimit = 32 * 1024
export const libraryFileSizeLimit = 5 * 1024 * 1024
export const libraryUploadBase64Limit = Math.ceil(libraryFileSizeLimit / 3) * 4
export const librarySourceKindSchema = z.enum(['model', 'feishu', 'bos'])
export const libraryItemTypeSchema = z.enum([
  'markdown', 'text', 'document', 'spreadsheet', 'base', 'image', 'slides', 'site', 'file',
])
const libraryUploadFormats = {
  '.md': { type: 'markdown', canRead: true },
  '.txt': { type: 'text', canRead: true },
  '.json': { type: 'text', canRead: true },
  '.log': { type: 'text', canRead: true },
  '.docx': { type: 'document', canRead: false },
  '.pdf': { type: 'document', canRead: false },
  '.pptx': { type: 'slides', canRead: false },
  '.csv': { type: 'spreadsheet', canRead: false },
  '.xlsx': { type: 'spreadsheet', canRead: false },
  '.png': { type: 'image', canRead: false },
  '.jpg': { type: 'image', canRead: false },
  '.jpeg': { type: 'image', canRead: false },
  '.webp': { type: 'image', canRead: false },
} as const satisfies Record<string, { type: LibraryItemType; canRead: boolean }>

type LibraryUploadExtension = keyof typeof libraryUploadFormats
export const libraryUploadExtensions = Object.keys(libraryUploadFormats) as readonly LibraryUploadExtension[]

export function libraryUploadExtensionsFor(types: readonly LibraryItemType[]) {
  return libraryUploadExtensions.filter((extension) => types.includes(libraryUploadFormats[extension].type))
}

export function libraryUploadFormat(name: string) {
  const normalized = name.trim().toLowerCase()
  const dot = normalized.lastIndexOf('.')
  const extension = normalized.slice(dot) as LibraryUploadExtension
  if (dot < 0 || !Object.hasOwn(libraryUploadFormats, extension)) return undefined
  const format = libraryUploadFormats[extension]
  return { extension, ...format, maxBytes: format.canRead ? libraryUploadSizeLimit : libraryFileSizeLimit }
}

export const libraryViewSchema = z.enum(['all', 'mine', 'recent'])
export const librarySpaceSummarySchema = z.object({
  id: libraryIdSchema,
  sourceId: libraryIdSchema,
  name: z.string(),
  role: z.enum(['owner', 'member']),
})
export const librarySpaceSchema = librarySpaceSummarySchema.extend({
  overview: z.object({ markdown: z.string(), revision }),
})
export const librarySourceSchema = z.object({
  id: libraryIdSchema,
  kind: librarySourceKindSchema,
  name: z.string(),
  spaces: z.array(librarySpaceSummarySchema),
})
export const librarySourcesSchema = z.array(librarySourceSchema)
export const libraryItemSchema = z.object({
  id: libraryIdSchema,
  sourceId: libraryIdSchema,
  name: z.string(),
  type: libraryItemTypeSchema,
  updatedAt: timestamp,
  versionId: libraryIdSchema.nullable(),
  spaceIds: z.array(libraryIdSchema),
  canPreview: z.boolean(),
  canUseInChat: z.boolean(),
  sourceUrl: httpsUrl.optional(),
}).refine((item) => !item.canUseInChat || item.versionId !== null)
export const libraryItemsSchema = z.object({ items: z.array(libraryItemSchema), nextCursor: z.string().nullable() })
export const libraryPreviewSchema = z.object({ name: z.string(), text: z.string() })
export const libraryMembersSchema = z.array(z.object({ id: idSchema, displayName: z.string() }))
export const libraryObjectsSchema = z.object({
  items: z.array(z.object({ key: z.string(), name: z.string(), type: libraryItemTypeSchema })),
  nextCursor: z.string().nullable(),
})

export const createLibrarySpaceSchema = z.strictObject({
  sourceId: libraryReferenceSchema,
  name: cleanText(80),
  memberIds: z.array(idSchema).max(50).optional(),
})
export const updateLibraryOverviewSchema = z.strictObject({
  markdown: z.string().max(16_000).refine((value) => !value.includes('\u0000')),
  revision,
})
const placement = { sourceId: libraryReferenceSchema, spaceId: libraryReferenceSchema.optional() }
export const addLibraryItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('upload'), ...placement, name: cleanText(180),
    contentBase64: z.base64().min(1).max(libraryUploadBase64Limit),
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
