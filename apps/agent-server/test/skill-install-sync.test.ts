import { expect, test } from 'vitest'
import { isBuiltin } from 'node:module'
import { openDatabase, type Database, type Transaction } from '../src/adapters/persistence/database.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'

const commit = 'a'.repeat(40)
const location = { workspaceId: 'ws', ownerUserId: 'owner', skillKey: 'report' }
const pin = { source: 'mine' as const, version: 1, commit, draftPath: 'skills/ws/Owner/report' }
const files = { directories: [], files: [{ path: 'SKILL.md', content: 'c2tpbGw=' }] }

async function seed(db: Database) {
  await db.transaction(async tx => {
    await tx.run("INSERT INTO workspaces (workspace_id) VALUES ('ws')")
    await tx.run("INSERT INTO users (user_id, display_name) VALUES ('owner', 'Owner')")
    await tx.run("INSERT INTO workspace_memberships (workspace_id,user_id) VALUES ('ws','owner')")
    await tx.run("INSERT INTO managed_skill_spaces (workspace_id,user_id,user_path) VALUES ('ws','owner','skills/ws/Owner')")
    await tx.run("INSERT INTO managed_skills (workspace_id,skill_id,owner_user_id,name,summary) VALUES ('ws','report','owner','Report','Summary')")
    for (const version of [1, 2]) {
      await tx.run(`INSERT INTO managed_skill_installable_versions (skill_id,version_number,draft_commit,name,summary,scenario,
        trial_result,confirmed_by,confirmed_at) VALUES ('report',$1,$2,'Report','Summary','test','passed','owner',now())`,
      [version, version === 1 ? commit : 'b'.repeat(40)])
    }
  })
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
test.for(engines)('queues before visibility, preserves the old version on failure, and cannot resurrect a removed skill (%s)', async (databaseUrl, t) => {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  await seed(db)
  const paths = new Set<string>()
  let offline = false
  const projection = { async read(_branch: string, _path: string, sha?: string) { return { ...files, commit: sha! } },
    async ensureInstalled(path: string) { if (offline) throw new Error('offline'); paths.add(path) },
    async removeInstalled(path: string) { paths.delete(path) } }
  const sync = new SkillInstallSync(db, projection)
  const current = () => db.transaction(tx => tx.rows("SELECT version_number FROM managed_skill_installations WHERE skill_id='report'"))
  const initial = await db.transaction(tx => sync.planInstall(tx, location, pin))
  expect(await current()).toEqual([])
  await sync.run(initial)
  expect(await current()).toEqual([{ version_number: 1 }])
  expect(Array.from(paths)).toEqual(['workspaces/ws/users/owner/report/v1/report'])
  expect(await sync.backfill()).toMatchObject({ enqueued: 0 })

  const next = await db.transaction(tx => sync.planInstall(tx, location, { ...pin, version: 2, commit: 'b'.repeat(40) }))
  offline = true
  await expect(sync.run(next)).rejects.toThrow()
  expect(await current()).toEqual([{ version_number: 1 }])
  const remove = await db.transaction(tx => sync.planRemove(tx, location))
  expect(await current()).toEqual([])
  offline = false
  await sync.run(remove)
  await expect(sync.run(next)).rejects.toThrow()
  await sync.recover()
  expect(paths.size).toBe(0)
  expect(await current()).toEqual([])
})

test('recovers an already-written Git tree after the effective SQL transaction rolls back', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const paths = new Set<string>()
  let writes = 0
  const git = { async read(_branch: string, _path: string, sha?: string) { return { ...files, commit: sha! } },
    async ensureInstalled(path: string) { if (!paths.has(path)) writes++; paths.add(path) },
    async removeInstalled(path: string) { paths.delete(path) } }
  let inject = true
  const failing: Database = { close: () => db.close(), transaction: action => db.transaction(async tx => {
    const guarded: Transaction = { ...tx, async run(sql, values) {
      if (inject && sql.includes('INSERT INTO managed_skill_installations')) { inject = false; throw new Error('lost database connection') }
      return tx.run(sql, values)
    } }
    return action(guarded)
  }) }
  const original = new SkillInstallSync(failing, git)
  const op = await db.transaction(tx => original.planInstall(tx, location, pin))
  await expect(original.run(op)).rejects.toThrow()
  const count = () => db.transaction(tx => tx.rows("SELECT id FROM managed_skill_installations WHERE skill_id='report'"))
  expect(await count()).toHaveLength(0)
  expect(paths.size).toBe(1)
  const recovered = new SkillInstallSync(db, git)
  await recovered.run(op)
  expect(await count()).toHaveLength(1)
  expect(writes).toBe(1)

  // A stored v1 is authoritative for backfill even if it cannot be newly installed.
  await db.transaction(tx => tx.run("UPDATE managed_skills SET archived_at=now() WHERE skill_id='report'"))
  expect((await recovered.backfill({ repair: true })).enqueued).toBe(1)
  paths.clear()
  expect(await recovered.recover()).toEqual({ processed: 1, failed: 0 })
  expect(paths.size).toBe(1)
})

test.for(['install', 'remove'] as const)('reconciles a late Git %s even when a successor completed after the database lock was lost', async (late, t) => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const path = 'workspaces/ws/users/owner/report/v1/report'
  const paths = new Set<string>()
  const git = { async read(_branch: string, _path: string, sha?: string) { return { ...files, commit: sha! } },
    async ensureInstalled(target: string) { paths.add(target) }, async removeInstalled(target: string) { paths.delete(target) } }
  const successor = new SkillInstallSync(db, git)
  if (late === 'remove') await successor.run(await db.transaction(tx => successor.planInstall(tx, location, pin)))
  const original = late === 'install' ? await db.transaction(tx => successor.planInstall(tx, location, pin))
    : await db.transaction(tx => successor.planRemove(tx, location))
  const disconnected = new Error('workspace lock lost after Git started')
  let failOnce = true
  const losing: Database = { close: () => db.close(), async transaction(action) {
    try {
      return await db.transaction(tx => action({ ...tx, async run(sql, values) {
        if (failOnce && sql.includes("SET status = 'complete'")) { failOnce = false; throw disconnected }
        return tx.run(sql, values)
      } }))
    } catch (error) {
      if (error !== disconnected) throw error
      const next = late === 'install' ? await db.transaction(tx => successor.planRemove(tx, location))
        : await db.transaction(tx => successor.planInstall(tx, location, pin))
      await successor.run(next)
      await successor.recover()
      // Network delivery of the original Git write outlives the discarded SQL connection.
      if (late === 'install') paths.add(path)
      else paths.delete(path)
      throw error
    }
  } }
  await expect(new SkillInstallSync(losing, git).run(original)).rejects.toThrow()
  await successor.recover()
  expect(paths.has(path)).toBe(late === 'remove')
})

test('rejects a pending install whose skill was archived after staging', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const git = { async read() { throw new Error('A revoked source must not be read') },
    async ensureInstalled() { throw new Error('A revoked source must not be written') }, async removeInstalled() {} }
  const sync = new SkillInstallSync(db, git)
  const op = await db.transaction(tx => sync.planInstall(tx, location, pin))
  await db.transaction(tx => tx.run("UPDATE managed_skills SET archived_at=now() WHERE skill_id='report'"))
  await expect(sync.run(op)).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await db.transaction(tx => tx.rows('SELECT status FROM skill_install_git_operations WHERE id=CAST($1 AS BIGINT)', [op])))
    .toEqual([{ status: 'superseded' }])
  expect(await db.transaction(tx => tx.rows("SELECT id FROM managed_skill_installations WHERE skill_id='report'"))).toEqual([])
})
