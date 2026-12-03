import type { Transaction } from './database.js'

// Expiry and validation must use the same clock even when the server is remote.
export async function databaseDeadline(tx: Transaction, durationMs: number) {
  const [row] = await tx.rows<{ expires_at: Date }>('SELECT clock_timestamp() AS expires_at')
  if (!row) throw new Error('Missing database clock')
  return new Date(row.expires_at.getTime() + durationMs)
}
