import { z } from 'zod'

export const idSchema = z.uuid()
export const bigintIdSchema = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(id => id.length < 19 || id <= '9223372036854775807')
export const projectIdSchema = bigintIdSchema
export const expertIdSchema = bigintIdSchema
export const conversationIdSchema = bigintIdSchema
export const conversationReferenceSchema = conversationIdSchema.or(idSchema)
export const libraryIdSchema = bigintIdSchema
export const libraryReferenceSchema = libraryIdSchema.or(idSchema)
export const dashboardIdSchema = bigintIdSchema
export const dashboardReferenceSchema = dashboardIdSchema.or(idSchema)
export const taskIdSchema = bigintIdSchema
export const taskReferenceSchema = taskIdSchema.or(idSchema)
export const timestamp = z.iso.datetime({ offset: true })
export const turnStatusSchema = z.enum(['queued', 'running', 'stopping', 'completed', 'stopped', 'failed'])

export const reservedDirectoryName = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)/iu
