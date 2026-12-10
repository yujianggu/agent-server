import { skillTableRenamesV50 } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

export async function renameManagedSkillTables(tx: Transaction, engine: Engine, tables: ReadonlySet<string>) {
  const pending = skillTableRenamesV50.filter(([previous, current]) => {
    if (tables.has(previous) === tables.has(current)) {
      throw new Error(`Cannot migrate skill tables: expected exactly one of ${previous} and ${current}.`)
    }
    return tables.has(previous)
  })
  if (!pending.length) return
  if (engine === 'mysql') {
    // Multi-table RENAME is atomic despite the implicit DDL commit.
    await tx.exec('RENAME TABLE ' + pending.map(([previous, current]) => `${previous} TO ${current}`).join(', '))
    return
  }
  for (const [previous, current] of pending) {
    await tx.exec(`ALTER TABLE ${previous} RENAME TO ${current}`)
  }
}
