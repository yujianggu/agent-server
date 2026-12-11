import { createHash } from 'node:crypto'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Transaction } from './database.js'
import { StoreError } from './model.js'

export function requestKey(actor: Actor, scopeId: string, operation: string, key: string) {
  return [actor.userId, scopeId, operation, key]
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
  const claim = await tx.run(`
    INSERT INTO idempotency_requests (user_id, scope_id, operation, "key", payload_hash)
    VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
  `, [...key, hash])
  if (claim) return undefined

  const [previous] = await tx.rows<{ payload_hash: string; result: T | null }>(`
    SELECT payload_hash, result FROM idempotency_requests
    WHERE (user_id, scope_id, operation, "key") = ($1, $2, $3, $4)
  `, key)
  if (!previous || previous.payload_hash !== hash) throw new StoreError('IDEMPOTENCY_CONFLICT', 409)
  if (previous.result === null) throw new Error('Expected committed idempotency result')
  return previous.result
}

export async function recordRequest(tx: Transaction, key: string[], result: object) {
  await tx.rows(`
    UPDATE idempotency_requests SET result = $5
    WHERE (user_id, scope_id, operation, "key") = ($1, $2, $3, $4)
  `, [...key, JSON.stringify(result)])
}
