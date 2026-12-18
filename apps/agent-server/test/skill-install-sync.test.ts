import { expect, test } from 'vitest'
import { isBuiltin } from 'node:module'
import { openDatabase, type Database, type Transaction } from '../src/adapters/persistence/database.js'
import { withAuditUser } from '../src/audit-actor.js'
import { sharedDraftBranch } from '../src/modules/managed-skills/draft-branch.js'
import { GitSkillConflict, type GitSkillFiles } from '../src/modules/managed-skills/git-repository.js'
import { ServiceError } from '../src/service-error.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { installTarget } from '../src/modules/managed-skills/install-target.js'
import { currentSkillToken } from '../src/modules/managed-skills/resource-changes.js'
import { makePendingInstallsDue } from './synced-skill-fixture.js'

const commit = 'a'.repeat(40)
const skillId = '9007199254740993'
const location = { ownerUserId: 'owner', skillKey: skillId }
const options = { skillCode: 'report' }
const pin = { source: 'mine' as const, version: 1, commit }
const files = { directories: [], files: [{ path: 'SKILL.md', content: 'c2tpbGw=' }] }

async function seed(db: Database) {
  await withAuditUser('owner', () => db.transaction(async tx => {
    await tx.run("INSERT INTO users (user_id, username, display_name) VALUES ('owner', 'report.author', 'Owner')")
    await tx.run(`INSERT INTO managed_packages (package_kind, id, package_code, name, summary)
      VALUES ('skill', CAST($1 AS BIGINT),'report','Report','Summary')`, [skillId])
    for (const version of [1, 2]) {
      await tx.run(`INSERT INTO managed_package_versions (package_kind, package_id,version_number,draft_commit,name,summary,
        confirmed_by,confirmed_at) VALUES ('skill', CAST($3 AS BIGINT),$1,$2,'Report','Summary','owner',now())`,
      [version, version === 1 ? commit : 'b'.repeat(40), skillId])
    }
  }))
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
test.for(engines)('queues before visibility, preserves the old version on failure, and cannot resurrect a removed skill (%s)', async (databaseUrl, t) => {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  await seed(db)
  const paths = new Set<string>()
  let offline = false
  const projection = { async read(branch: string, path: string, sha?: string) {
    expect(branch).toBe(sharedDraftBranch)
    expect(path).toBe('skills/report.author/report')
    return { ...files, commit: sha! }
  },
    async ensureInstalled(path: string) { if (offline) throw new Error('offline'); paths.add(path) },
    async removeInstalled(path: string) { paths.delete(path) } }
  const sync = new SkillInstallSync(db, projection)
  const current = () => db.transaction(tx => tx.rows(
    "SELECT version_number FROM managed_package_installations WHERE package_kind='skill' AND package_code='report'"))
  const initial = await db.transaction(tx => sync.planInstall(tx, location, pin, options))
  expect(await current()).toEqual([])
  await sync.run(initial)
  expect(await current()).toEqual([{ version_number: 1 }])
  expect(Array.from(paths)).toEqual(['report.author/mine/report/v1'])
  expect(await sync.backfill()).toMatchObject({ enqueued: 0 })

  const next = await db.transaction(tx => sync.planInstall(tx, location, { ...pin, version: 2, commit: 'b'.repeat(40) }, options))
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
      if (inject && sql.includes('INSERT INTO managed_package_installations')) { inject = false; throw new Error('lost database connection') }
      return tx.run(sql, values)
    } }
    return action(guarded)
  }) }
  const original = new SkillInstallSync(failing, git)
  const op = await db.transaction(tx => original.planInstall(tx, location, pin, options))
  await expect(original.run(op)).rejects.toThrow()
  const count = () => db.transaction(tx => tx.rows(
    "SELECT id FROM managed_package_installations WHERE package_kind='skill' AND package_code='report'"))
  expect(await count()).toHaveLength(0)
  expect(paths.size).toBe(1)
  const recovered = new SkillInstallSync(db, git)
  await recovered.run(op)
  expect(await count()).toHaveLength(1)
  expect(writes).toBe(1)

  // A stored v1 is authoritative for backfill even if it cannot be newly installed.
  await db.transaction(tx => tx.run("UPDATE managed_packages SET archived_at=now() WHERE package_kind='skill' AND package_code='report'"))
  expect((await recovered.backfill({ repair: true })).enqueued).toBe(1)
  paths.clear()
  expect(await recovered.recover()).toEqual({ processed: 1, failed: 0 })
  expect(paths.size).toBe(1)
})

test.for(['install', 'remove'] as const)('reconciles a late Git %s even when a successor completed after the database lock was lost', async (late, t) => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const path = 'report.author/mine/report/v1'
  const paths = new Set<string>()
  const git = { async read(_branch: string, _path: string, sha?: string) { return { ...files, commit: sha! } },
    async ensureInstalled(target: string) { paths.add(target) }, async removeInstalled(target: string) { paths.delete(target) } }
  const successor = new SkillInstallSync(db, git)
  if (late === 'remove') await successor.run(await db.transaction(tx => successor.planInstall(tx, location, pin, options)))
  const original = late === 'install' ? await db.transaction(tx => successor.planInstall(tx, location, pin, options))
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
        : await db.transaction(tx => successor.planInstall(tx, location, pin, options))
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
  const op = await db.transaction(tx => sync.planInstall(tx, location, pin, options))
  await db.transaction(tx => tx.run("UPDATE managed_packages SET archived_at=now() WHERE package_kind='skill' AND package_code='report'"))
  await expect(sync.run(op)).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await db.transaction(tx => tx.rows(
    "SELECT status FROM package_install_git_operations WHERE package_kind='skill' AND id=CAST($1 AS BIGINT)", [op])))
    .toEqual([{ status: 'superseded' }])
  expect(await db.transaction(tx => tx.rows(
    "SELECT id FROM managed_package_installations WHERE package_kind='skill' AND package_code='report'"))).toEqual([])
})

test('a disabled official source blocks new installs but defers only Git cleanup on removal', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  let enabled = false
  const disabled = { code: 'MARKET_OFFICIAL_SOURCE_DISABLED' }
  const removed: string[] = []
  const sync = new SkillInstallSync(db, async () => {
    if (!enabled) throw new ServiceError(disabled.code, 409)
    return { async read() { return { ...files, commit } }, async ensureInstalled() {}, async removeInstalled(path) { removed.push(path) } }
  })
  const install = () => db.transaction(tx => sync.planInstall(tx, location, pin, options))
  await expect(install()).rejects.toMatchObject(disabled)
  enabled = true
  const pending = await install()
  enabled = false
  await expect(sync.run(pending)).rejects.toMatchObject(disabled)
  // Advance only the retry deadline instead of waiting for the exponential backoff.
  await db.transaction(tx => tx.run(
    "UPDATE package_install_git_operations SET next_attempt_at = $1 WHERE package_kind='skill' AND id = CAST($2 AS BIGINT)",
    [new Date(0), pending]))
  enabled = true
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  enabled = false
  const token = () => db.transaction(tx => currentSkillToken(tx, location.ownerUserId))
  const before = await token()
  const repository = new ManagedSkillRepository(db, sync)
  await repository.uninstall({ userId: location.ownerUserId }, options.skillCode)
  expect(await db.transaction(tx => tx.rows(
    "SELECT version_number FROM managed_package_installations WHERE package_kind='skill' AND package_code='report'")))
    .toEqual([])
  const after = await token()
  expect(after).toBeTruthy()
  expect(after).not.toBe(before)
  expect(removed).toEqual([])
  enabled = true
  await db.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(removed).toEqual(['report.author/mine/report/v1'])
  expect(await token()).toBe(after)
})

test('uninstall by code cancels a pending managed install when no effective row exists', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const git = {
    async read() { return { ...files, commit } },
    async ensureInstalled() { throw new Error('simulated Git outage') },
    async removeInstalled() {},
  }
  const sync = new SkillInstallSync(db, git)
  const pending = await db.transaction(tx => sync.planInstall(tx, location, pin, options))
  await expect(sync.run(pending)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await new ManagedSkillRepository(db, sync).uninstall({ userId: location.ownerUserId }, options.skillCode)
  await expect(sync.run(pending)).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await db.transaction(tx => tx.rows(
    "SELECT id FROM managed_package_installations WHERE package_kind='skill' AND package_code='report'"))).toEqual([])
})

test('replacement consent distinguishes same-code, same-version targets beyond the safe integer range', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const sync = new SkillInstallSync(db, {
    async read() { return { ...files, commit } }, async ensureInstalled() {}, async removeInstalled() {},
  })
  await sync.run(await db.transaction(tx => sync.planInstall(tx, location, pin, options)))
  const target = (skillKey: string, replacementToken?: string) => db.transaction(tx =>
    installTarget(tx, { ...location, skillKey }, { ...pin, source: 'market' }, options.skillCode, { replacementToken }))
  const conflict = await target('9007199254740992').catch((error: unknown) => error)
  expect(conflict).toMatchObject({ code: 'SKILL_INSTALL_REPLACEMENT_REQUIRED', status: 409 })
  const token = (conflict as ServiceError).details!.skillReplacement!.replacementToken
  await expect(target('9007199254740993', token)).rejects.toMatchObject({ code: 'SKILL_INSTALL_REPLACEMENT_REQUIRED' })
  await expect(target('9007199254740992', token)).resolves.toMatchObject({ previousKey: skillId })
})

const oldPath = `users/owner/${skillId}/v1/${skillId}`
const priorUsernamePath = `users/report.author/${skillId}/v1/${skillId}`
const usernamePath = 'report.author/mine/report/v1'

async function legacyFixture(db: Database, pending = false, previous = oldPath) {
  await seed(db)
  const paths = new Set<string>()
  const git = {
    async read() { return { ...files, commit } },
    async ensureInstalled(path: string) { paths.add(path) },
    async removeInstalled(path: string) { paths.delete(path) },
  }
  const sync = new SkillInstallSync(db, git)
  const id = await db.transaction(tx => sync.planInstall(tx, location, pin, options))
  if (!pending) {
    await sync.run(id)
    paths.clear()
    paths.add(previous)
  }
  await db.transaction(tx => tx.run(
    "UPDATE package_install_git_operations SET target_path=$1 WHERE package_kind='skill' AND id=CAST($2 AS BIGINT)", [previous, id]))
  return { sync, id, paths, git }
}

test.for(engines)('backfill moves a completed install only after the username tree is safe (%s)', async (databaseUrl, t) => {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const previous = databaseUrl ? priorUsernamePath : oldPath
  const { paths, sync, git } = await legacyFixture(db, false, previous)
  const current = () => db.transaction(tx => tx.rows("SELECT * FROM managed_package_installations WHERE package_kind='skill'"))
  const before = await current()
  expect(await sync.backfill()).toMatchObject({ enqueued: 1 })
  expect(await sync.backfill()).toMatchObject({ enqueued: 0 })
  const offline = new SkillInstallSync(db, { ...git, async ensureInstalled() { throw new Error('offline') } })
  expect(await offline.recover()).toEqual({ processed: 1, failed: 1 })
  expect([...paths]).toEqual([previous])
  expect(await current()).toEqual(before)
  const [retry] = await db.transaction(tx => tx.rows<{ id: string }>(
    "SELECT id FROM package_install_git_operations WHERE package_kind='skill' AND status='pending'"))
  await sync.run(String(retry!.id))
  expect([...paths]).toEqual([usernamePath])
  expect(await current()).toEqual(before)
  expect(await sync.backfill()).toMatchObject({ enqueued: 0 })
})

test('backfill recognizes the previous username/source/code--ID layout', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const { sync, paths } = await legacyFixture(db, false, `report.author/mine/report--${skillId}/v1`)
  expect(await sync.backfill()).toMatchObject({ enqueued: 1 })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect([...paths]).toEqual([usernamePath])
})

test('resumes a legacy pending job under the login name without changing its identity', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const { sync, id, paths } = await legacyFixture(db, true)
  await sync.run(id)
  expect([...paths]).toEqual([usernamePath])
  expect(await db.transaction(tx => tx.rows(`SELECT owner_user_id, scope_id, target_path, status FROM package_install_git_operations
    WHERE package_kind='skill' AND id=CAST($1 AS BIGINT)`, [id]))).toEqual([
    { owner_user_id: 'owner', scope_id: 'owner', target_path: usernamePath, status: 'complete' },
  ])
})

test('legacy cleanup leaves a path claimed by another login untouched', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const { sync, paths } = await legacyFixture(db)
  const remove = await db.transaction(tx => sync.planRemove(tx, location))
  await db.transaction(tx => tx.run("INSERT INTO users (user_id, username, display_name) VALUES ('another', 'owner', 'Other')"))
  await sync.run(remove)
  expect([...paths]).toEqual([oldPath])
})

test('cancelling a conflicting install only removes a tree matching the pinned files', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const removed: string[] = []
  const sync = new SkillInstallSync(db, {
    async read() { return { ...files, commit } },
    async ensureInstalled() { throw new GitSkillConflict() },
    async removeInstalled(path: string, expected?: GitSkillFiles) {
      if (!expected) removed.push(path)
    },
  })
  const install = await db.transaction(tx => sync.planInstall(tx, location, pin, options))
  await expect(sync.run(install)).rejects.toMatchObject({ code: 'SKILL_SOURCE_CONFLICT' })
  await sync.run(await db.transaction(tx => sync.planRemove(tx, location)))
  expect(await sync.recover()).toMatchObject({ failed: 0 })
  expect(removed).toEqual([])
})

test('a cancelled legacy retry cleans up the new tree even after Git succeeded and SQL rolled back', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const { id, git, paths, sync } = await legacyFixture(db, true)
  const rollback = new SkillInstallSync(db, {
    ...git, async ensureInstalled(path: string) { paths.add(path); throw new Error('lost connection') },
  })
  await expect(rollback.run(id)).rejects.toThrow()
  expect([...paths]).toEqual([usernamePath])
  await sync.run(await db.transaction(tx => sync.planRemove(tx, location)))
  expect(await sync.recover()).toMatchObject({ failed: 0 })
  expect(paths.size).toBe(0)
})

test('a matching five-segment username path still needs a completed install before deletion', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const { sync, id, paths } = await legacyFixture(db, true, priorUsernamePath)
  paths.add(priorUsernamePath)
  await sync.run(id)
  await sync.recover()
  expect(paths).toEqual(new Set([priorUsernamePath, usernamePath]))
})

test('a late cleanup cannot delete a new work using the same source, code and version directory', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const paths = new Set<string>()
  const sync = new SkillInstallSync(db, {
    async read() { return { ...files, commit } },
    async ensureInstalled(path: string) { paths.add(path) },
    async removeInstalled(path: string) { paths.delete(path) },
  })
  await sync.run(await db.transaction(tx => sync.planInstall(tx, location, pin, options)))
  const removal = await db.transaction(tx => sync.planRemove(tx, location))
  const replacement = { ...location, skillKey: '9007199254740994' }
  await withAuditUser('owner', () => db.transaction(async tx => {
    await tx.run("UPDATE managed_packages SET package_code='other' WHERE package_kind='skill' AND id=CAST($1 AS BIGINT)", [skillId])
    await tx.run(`INSERT INTO managed_packages (package_kind, id, package_code, name, summary)
      VALUES ('skill', CAST($1 AS BIGINT),'report','New','Summary')`,
      [replacement.skillKey])
    await tx.run(`INSERT INTO managed_package_versions (package_kind, package_id,version_number,draft_commit,name,summary,
      confirmed_by,confirmed_at) VALUES ('skill', CAST($1 AS BIGINT),1,$2,'New','Summary','owner',now())`,
    [replacement.skillKey, commit])
  }))
  await sync.run(await db.transaction(tx => sync.planInstall(tx, replacement, pin, options)))
  await expect(sync.run(removal)).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect([...paths]).toEqual([usernamePath])
})

test.for(engines)('draft approval, reads, writes and cleanup all leave the DB available to chat heartbeats (%s)', async (databaseUrl, t) => {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  await seed(db)
  const { Store } = await import('../src/adapters/persistence/index.js')
  const store = new Store(db)
  const other = { userId: 'other' }
  await store.ensureLocalActor(other)
  await store.submit(other, 'heartbeat', { text: 'hi', providerId: 'codex' })
  const job = (await store.claim('other-worker', 20_000))!
  const stages: string[] = []
  const beat = async (stage: string) => {
    const timer = AbortSignal.timeout(1500)
    const result = await Promise.race([store.renew(job, 20_000), new Promise(resolve =>
      timer.addEventListener('abort', () => resolve('blocked'), { once: true }))])
    expect(result, stage).toBe('running')
    stages.push(stage)
  }
  const sync = new SkillInstallSync(db, {
    async read() { await beat('read'); return { ...files, commit } },
    async ensureInstalled() { await beat('write') },
    async removeInstalled() { await beat('remove') },
  })
  const repository = new ManagedSkillRepository(db, sync)
  const actor = { userId: location.ownerUserId }
  await repository.install(actor, 'report', { source: 'mine', approval: { commit } }, () => beat('draft'))
  await repository.uninstall(actor, 'report')
  expect(stages).toEqual(['draft', 'read', 'write', 'remove'])
})

test('a superseded Git write cannot activate an old pin or release a competing write', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  let begin!: () => void
  let finish!: () => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const blocker = new Promise<void>(resolve => { finish = resolve })
  t.onTestFinished(() => finish())
  const paths = new Set<string>()
  const sync = new SkillInstallSync(db, {
    async read(_branch, _path, sha) { return { ...files, commit: sha! } },
    async ensureInstalled(path) { begin(); await blocker; paths.add(path) },
    async removeInstalled(path) { paths.delete(path) },
  })
  const op = await db.transaction(tx => sync.planInstall(tx, location, pin, options))
  const attempt = sync.run(op)
  await started
  const remove = await db.transaction(tx => sync.planRemove(tx, location))
  await sync.run(remove)
  finish()
  await expect(attempt).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  await sync.recover()
  expect(paths.size).toBe(0)
  expect(await db.transaction(tx => tx.rows("SELECT id FROM managed_package_installations WHERE package_kind='skill'"))).toEqual([])
})

test('a draft changed while Git was reading is rejected before installing', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const repo = new ManagedSkillRepository(db)
  const actor = { userId: location.ownerUserId }
  await expect(repo.install(actor, 'report', { source: 'mine', approval: { commit } }, async () => {
    await db.transaction(tx => tx.run(
      "UPDATE managed_packages SET draft_commit=$1 WHERE package_kind='skill' AND package_code='report'", ['b'.repeat(40)]))
  })).rejects.toMatchObject({ code: 'SKILL_SOURCE_CONFLICT' })
  expect(await db.transaction(tx => tx.rows("SELECT id FROM managed_package_installations WHERE package_kind='skill'"))).toEqual([])
})

test('another worker can reclaim an expired path without a stale reader writing or cancelling the winner', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const calls: string[] = []
  let start!: () => void
  let release!: () => void
  const pending = new Promise<void>(resolve => { start = resolve })
  const blocked = new Promise<void>(resolve => { release = resolve })
  t.onTestFinished(() => release())
  const original = new SkillInstallSync(db, {
    async read() { start(); await blocked; return { ...files, commit } },
    async ensureInstalled() { calls.push('original') },
    async removeInstalled() {},
  })
  const next = new SkillInstallSync(db, {
    async read() { return { ...files, commit } },
    async ensureInstalled() { calls.push('next') },
    async removeInstalled() {},
  })
  const id = await db.transaction(tx => original.planInstall(tx, location, pin, options))
  const stale = original.run(id)
  await pending
  await expect(next.run(id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  expect(await next.recover()).toEqual({ processed: 0, failed: 0 })
  await db.transaction(async tx => {
    const [op] = await tx.rows<{ payload: { pathLease: { token: string } } }>(
      "SELECT payload FROM package_install_git_operations WHERE package_kind='skill'")
    const payload = { ...op!.payload, pathLease: { ...op!.payload.pathLease, until: 0 } }
    await tx.run(
      "UPDATE package_install_git_operations SET payload=$1::jsonb, next_attempt_at=$2 WHERE package_kind='skill'", [JSON.stringify(payload), new Date(0)])
  })
  expect(await next.recover()).toEqual({ processed: 1, failed: 0 })
  release()
  await expect(stale).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(calls).toEqual(['next'])
  expect(await db.transaction(tx => tx.rows(
    "SELECT status FROM package_install_git_operations WHERE package_kind='skill'"))).toEqual([{ status: 'complete' }])
})

test.for(['withdrawn', 'offline'])('reclaiming an expired job records a preflight failure (%s)', async (reason, t) => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const projection = { async read() { return { ...files, commit } }, async ensureInstalled() {}, async removeInstalled() {} }
  const sync = new SkillInstallSync(db, projection)
  const id = await db.transaction(tx => sync.planInstall(tx, location, pin, options))
  await db.transaction(async tx => {
    await tx.run("UPDATE package_install_git_operations SET payload=$1::jsonb, next_attempt_at=$2 WHERE package_kind='skill'",
      [JSON.stringify({ pathLease: { token: 'old', until: 0 } }), new Date(0)])
    if (reason === 'withdrawn') await tx.run(
      "UPDATE managed_packages SET archived_at=now() WHERE package_kind='skill' AND package_code='report'")
  })
  const worker = new SkillInstallSync(db, async () => {
    if (reason === 'offline') throw new ServiceError('MARKET_GIT_CREDENTIAL_REQUIRED', 409)
    return projection
  })
  await expect(worker.run(id)).rejects.toThrow()
  const [op] = await db.transaction(tx => tx.rows(`SELECT payload, status, attempt_count, last_error
    FROM package_install_git_operations WHERE package_kind='skill' AND id=CAST($1 AS BIGINT)`, [id]))
  expect(op?.payload).not.toHaveProperty('pathLease')
  if (reason === 'withdrawn') expect(op?.status).toBe('superseded')
  else expect(op).toMatchObject({ status: 'pending', attempt_count: 1, last_error: 'MARKET_GIT_CREDENTIAL_REQUIRED' })
})

test('an expired reader cannot overwrite the next worker failure after the lease was released', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  await seed(db)
  const retry = new SkillInstallSync(db, {
    async read() { throw new Error('offline') }, async ensureInstalled() {}, async removeInstalled() {},
  })
  const original = new SkillInstallSync(db, {
    async read() {
      await db.transaction(async tx => {
        await tx.run("UPDATE package_install_git_operations SET payload=$1::jsonb, next_attempt_at=$2 WHERE package_kind='skill'",
          [JSON.stringify({ pathLease: { token: 'expired', until: 0 } }), new Date(0)])
      })
      expect(await retry.recover()).toEqual({ processed: 1, failed: 1 })
      throw new ServiceError('SKILL_INSTALL_CODE_CHANGED', 409)
    },
    async ensureInstalled() {}, async removeInstalled() {},
  })
  const id = await db.transaction(tx => original.planInstall(tx, location, pin, options))
  await expect(original.run(id)).rejects.toMatchObject({ code: 'SKILL_INSTALL_CODE_CHANGED' })
  const [op] = await db.transaction(tx => tx.rows(`SELECT status, attempt_count, last_error
    FROM package_install_git_operations WHERE package_kind='skill' AND id=CAST($1 AS BIGINT)`, [id]))
  expect(op).toMatchObject({ status: 'pending', attempt_count: 1, last_error: 'SKILL_GIT_UNAVAILABLE' })
})
