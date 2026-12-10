import type { Transaction } from './database.js'

export type LibraryIdentityKind = 'source' | 'space' | 'item' | 'version'
type Reference = [workspaceId: string, kind: LibraryIdentityKind, id: string]
type Resolve = (kind: LibraryIdentityKind, value: unknown) => unknown
type ScopedRow = { id: number | string; workspace_id: string }
type EventRow = ScopedRow & { payload: unknown }
type ReplayRow = ScopedRow & { operation: string; scope_id: string; result: unknown }

const batchSize = 100
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu
const referenceKey = (ref: Reference) => JSON.stringify(ref)

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function migrateEvent({ payload }: EventRow, resolve: Resolve) {
  const event = record(payload)
  const message = record(event?.message)
  if (!event || !message || !Array.isArray(message.fileRefs)) return payload
  const fileRefs = message.fileRefs.map((value: unknown) => {
    const file = record(value)
    return file?.kind === 'library-version' ? { ...file, id: resolve('version', file.id) } : value
  })
  return { ...event, message: { ...message, fileRefs } }
}

function migrateReplay(row: ReplayRow, resolve: Resolve) {
  const sourceId = resolve('source', row.scope_id)
  const result = record(row.result)
  if (!result) return { sourceId, result: row.result }
  const space = row.operation === 'library.space.create'
  return { sourceId, result: {
    ...result,
    id: resolve(space ? 'space' : 'item', result.id),
    sourceId: resolve('source', result.sourceId),
    ...(!space ? {
      versionId: resolve('version', result.versionId),
      ...(Array.isArray(result.spaceIds) ? { spaceIds: result.spaceIds.map(id => resolve('space', id)) } : {}),
    } : {}),
  } }
}

async function aliasMap<Row extends ScopedRow>(tx: Transaction, table: string, rows: Row[], visit: (row: Row, resolve: Resolve) => unknown) {
  const requested = new Map<string, Reference>()
  for (const row of rows) visit(row, (kind, value) => {
    if (typeof value === 'string' && uuid.test(value)) {
      const ref: Reference = [row.workspace_id, kind, value.toLowerCase()]
      requested.set(referenceKey(ref), ref)
    }
    return value
  })
  const aliases = new Map<string, string>()
  const references = [...requested.values()]
  for (let i = 0; i < references.length; i += 200) {
    const group = references.slice(i, i + 200)
    const params = group.map((_, index) => `($${index * 3 + 1}, $${index * 3 + 2}, $${index * 3 + 3})`)
    const mapped = await tx.rows<{ workspace_id: string; resource_type: LibraryIdentityKind; legacy_id: string; resource_id: string | number }>(`
      SELECT workspace_id, resource_type, legacy_id, resource_id FROM "${table}"
      WHERE (workspace_id, resource_type, legacy_id) IN (${params.join(', ')})`, group.flat())
    for (const row of mapped) aliases.set(referenceKey([row.workspace_id, row.resource_type, row.legacy_id]), String(row.resource_id))
  }
  return (row: Row, strict: boolean): Resolve => (kind, value) => {
    if (typeof value !== 'string' || !uuid.test(value)) return value
    const found = aliases.get(referenceKey([row.workspace_id, kind, value.toLowerCase()]))
    if (found === undefined && strict) throw new Error(`Cannot migrate unresolved library ${kind} in historical event ${row.id}`)
    return found ?? value
  }
}

async function rewriteEvents(tx: Transaction, table: string, aliases: string) {
  let after = '0'
  for (;;) {
    const rows = await tx.rows<EventRow>(`SELECT id, workspace_id, payload FROM "${table}"
      WHERE id > CAST($1 AS BIGINT) AND type = 'message.updated' ORDER BY id LIMIT ${batchSize}`, [after])
    const resolver = await aliasMap(tx, aliases, rows, migrateEvent)
    for (const row of rows) {
      const payload = JSON.stringify(migrateEvent(row, resolver(row, true)))
      if (payload === JSON.stringify(row.payload)) continue
      await tx.run(`UPDATE "${table}" SET payload = $2 WHERE id = CAST($1 AS BIGINT)`, [String(row.id), payload])
    }
    if (rows.length < batchSize) return
    after = String(rows.at(-1)!.id)
  }
}

async function rewriteReplays(tx: Transaction, table: string, aliases: string) {
  let after = '0'
  for (;;) {
    const rows = await tx.rows<ReplayRow>(`SELECT id, workspace_id, operation, scope_id, result FROM "${table}"
      WHERE id > CAST($1 AS BIGINT) AND operation IN ('library.space.create', 'library.item.add') ORDER BY id LIMIT ${batchSize}`, [after])
    const resolver = await aliasMap(tx, aliases, rows, migrateReplay)
    for (const row of rows) {
      const { sourceId, result } = migrateReplay(row, resolver(row, false))
      const value = JSON.stringify(result)
      if (sourceId === row.scope_id && value === JSON.stringify(row.result)) continue
      await tx.run(`UPDATE "${table}" SET scope_id = $2, result = $3 WHERE id = CAST($1 AS BIGINT)`,
        [String(row.id), sourceId, result === null ? null : value])
    }
    if (rows.length < batchSize) return
    after = String(rows.at(-1)!.id)
  }
}

export async function rewriteLibraryIdentityHistory(tx: Transaction, table: (name: string) => string) {
  const aliases = table('library_legacy_ids')
  await rewriteEvents(tx, table('conversation_events'), aliases)
  await rewriteReplays(tx, table('idempotency_requests'), aliases)
}
