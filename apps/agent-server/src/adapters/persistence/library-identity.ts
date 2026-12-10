import { idSchema, libraryIdSchema } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import type { Transaction } from './database.js'

type ResourceType = 'source' | 'space' | 'item' | 'version'

export async function resolveLibraryReference(
  tx: Transaction, workspaceId: string, type: ResourceType, reference: string,
): Promise<string> {
  if (libraryIdSchema.safeParse(reference).success) return reference
  if (idSchema.safeParse(reference).success) {
    const [alias] = await tx.rows<{ resource_id: string | number }>(`
      SELECT resource_id FROM library_legacy_ids WHERE workspace_id = $1 AND resource_type = $2 AND legacy_id = $3
    `, [workspaceId, type, reference.toLowerCase()])
    if (alias) return String(alias.resource_id)
  }
  throw new ServiceError('NOT_FOUND', 404)
}
