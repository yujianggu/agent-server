import { createHash } from 'node:crypto'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Transaction } from './database.js'
import { StoreError } from './model.js'

export function requestKey(actor: Actor, scopeId: string, operation: string, key: string) {
  return [actor.workspaceId, actor.userId, scopeId, operation, key]
}

export function requestPayloadHash(input: object): string {
  const normalized = JSON.stringify(input, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
  })
  return createHash('sha256').update(normalized).digest('hex')
}

export async function claimRequest<T>(tx: Transaction, key: string[], input: object): Promise<T | undefined> {
  const hash = requestPayloadHash(input)
  const claim = await tx.rows(`
    INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, key, payload_hash)
    VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING key
  `, [...key, hash])
  if (claim.length) return undefined

  const [previous] = await tx.rows<{ payload_hash: string; result: T | null }>(`
    SELECT payload_hash, result FROM idempotency_requests
    WHERE (workspace_id, user_id, scope_id, operation, key) = ($1, $2, $3, $4, $5)
  `, key)
  if (!previous || previous.payload_hash !== hash) throw new StoreError('IDEMPOTENCY_CONFLICT', 409)
  if (previous.result === null) throw new Error('Expected committed idempotency result')
  return previous.result
}

export async function recordRequest(tx: Transaction, key: string[], result: object) {
  await tx.rows(`
    UPDATE idempotency_requests SET result = $6
    WHERE (workspace_id, user_id, scope_id, operation, key) = ($1, $2, $3, $4, $5)
  `, [...key, JSON.stringify(result)])
}
