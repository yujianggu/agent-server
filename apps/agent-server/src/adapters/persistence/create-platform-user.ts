import { randomUUID } from 'node:crypto'
import { usernameFromDisplayName } from '../../modules/auth/username.js'
import type { Transaction } from './database.js'

export async function createPlatformUser(tx: Transaction, userId: string, displayName: string) {
  let preferred = usernameFromDisplayName(displayName)
  for (;;) {
    const username = preferred ?? 'user_' + randomUUID()
    const inserted = await tx.run(`
      INSERT INTO users (user_id, display_name, username) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
    `, [userId, displayName, username])
    if (inserted) return 'created'

    const conflicts = await tx.rows<{ user_id: string }>(`
      SELECT user_id FROM users WHERE user_id = $1 OR display_name = $2 FOR UPDATE
    `, [userId, displayName])
    if (conflicts.length) return conflicts.some(row => row.user_id === userId) ? 'existing' : 'display-name-conflict'
    // A different account claimed this username. Retry with a fresh name in the same transaction.
    preferred = null
  }
}
