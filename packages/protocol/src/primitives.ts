import { z } from 'zod'

export const idSchema = z.uuid()
export const timestamp = z.iso.datetime({ offset: true })
export const turnStatusSchema = z.enum(['queued', 'running', 'stopping', 'completed', 'stopped', 'failed'])
