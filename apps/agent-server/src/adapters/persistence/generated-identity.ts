import type { Transaction } from './database.js'
import { requiredRow } from './model.js'

export type IdentityRow = { id: number | string }

// MySQL generates IDs on the connection, so only read LAST_INSERT_ID after a successful insert.
export async function insertWithIdentity(tx: Transaction, sql: string, values: unknown[]): Promise<string | null> {
  if (tx.engine === 'mysql') {
    if (!await tx.run(sql, values)) return null
    const rows = await tx.rows<IdentityRow>('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id')
    return String(requiredRow(rows).id)
  }
  const [row] = await tx.rows<IdentityRow>(sql + ' RETURNING id', values)
  return row ? String(row.id) : null
}
