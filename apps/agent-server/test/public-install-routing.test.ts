import { randomUUID } from 'node:crypto'
import { expect, test, vi, type TestContext } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, createProjectSchema } from '@agent-server/protocol'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { isExternalProjection, lockInstallCatalog } from '../src/adapters/persistence/skill-install-git-operations.js'
import { withAuditUser } from '../src/audit-actor.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { ServiceError } from '../src/service-error.js'
import { publishInternalVersion } from './synced-skill-fixture.js'

const actor = { userId: 'owner' }
const location = { ownerUserId: actor.userId, skillKey: '723' }
const pin = { source: 'mine' as const, version: 1, commit: 'a'.repeat(40) }
const first = 'b'.repeat(40)

test('legacy cleanup uses the previous key unless it verifies the attempted target', () => {
  const previous = { kind: 'cleanup', source: 'mine', payload: { oldSkillKey: 'repo_123' } } as const
  expect(isExternalProjection(previous)).toBe(true)
  expect(isExternalProjection({ ...previous, payload: { ...previous.payload, verifyTarget: true } })).toBe(false)
  expect(isExternalProjection({ kind: 'cleanup', source: 'repository', payload: { oldSkillKey: '723' } })).toBe(false)
})

function projection(kind: 'plugin' | 'skill' = 'skill') {
  const content = Buffer.from('---\nname: report\ndescription: Demo\n---\nReport').toString('base64')
  const manifest = JSON.stringify({ name: 'report', version: '1.0.0', skills: './skills/' })
  const files = kind === 'skill' ? [{ path: 'SKILL.md', content }] : [
    { path: '.codex-plugin/plugin.json', content: Buffer.from(manifest).toString('base64') },
    { path: 'skills/report/SKILL.md', content },
  ]
  return {
    read: vi.fn(async (_branch: string, _path: string, commit?: string) =>
      ({ commit: commit!, directories: [], files })),
    ensureInstalled: vi.fn(async (_path: string) => {}),
    removeInstalled: vi.fn(async (_path: string) => {}),
  }
}

async function fixture(t: TestContext, kind: 'skill' | 'plugin' = 'skill') {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const managed = projection(kind)
  const external = projection(kind)
  const unavailable = async () => { throw new ServiceError('MARKET_GIT_CREDENTIAL_REQUIRED', 409) }
  const official = vi.fn(async () => managed)
  const sync = new SkillInstallSync(db, official, kind, external)
  const platform = new Store(db, kind === 'skill' ? sync : undefined, async () => 'report',
    undefined, kind === 'plugin' ? sync : undefined)
  await platform.ensureLocalActor(actor)
  await db.transaction(tx => tx.run('UPDATE users SET username=$1 WHERE user_id=$2', ['report.owner', actor.userId]))
  const market = platform.market
  const sourceCode = 'open-source'
  await market.createSource(actor, createMarketSourceSchema.parse({ kind, sourceCode, name: 'Public', enabled: true,
    gitProvider: 'github', repoUrl: 'https://github.com/example/demo', defaultBranch: 'main' }))
  const { id } = await market.createItem(actor, createMarketItemSchema.parse({ kind, sourceCode,
    title: 'Demo', summary: 'Demo', status: 'published', repoPath: 'demo' }))
  await db.transaction(tx => publishInternalVersion(tx, id, first, 1))
  const retry = async () => {
    await db.transaction(tx => tx.run(`UPDATE ${kind}_install_git_operations SET next_attempt_at=$1 WHERE status='pending'`, [new Date(0)]))
    return sync.recover()
  }
  const store = kind === 'skill' ? market.skillInstallations : market.pluginInstallations
  return { db, platform, sync, external, official, managed, unavailable, store, id, retry }
}

test.for(['skill', 'plugin'] as const)('public %s install, repair, reads and project removal need no official Git access', async (kind, t) => {
  const { platform, sync, external, official, unavailable, store, id } = await fixture(t, kind)
  official.mockImplementation(unavailable)
  const project = await platform.projectManagement.create(actor, randomUUID(),
    createProjectSchema.parse({ name: 'Demo', description: 'Example', icon: 'folder' }))
  const installed = await store.install(actor, id)
  if (kind === 'plugin') expect(installed.pluginSkills).toEqual([{ id: 'report', path: 'skills/report/SKILL.md' }])
  await store.install(actor, id, project.id)
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  expect(external.read).toHaveBeenCalledWith('external/open-source', kind + 's/report', first)
  expect(await sync.backfill({ repair: true })).toMatchObject({ enqueued: 2 })
  expect(await sync.recover()).toEqual({ processed: 2, failed: 0 })
  expect(external.ensureInstalled).toHaveBeenCalledTimes(4)
  await store.uninstall(actor, id)
  expect(external.removeInstalled).not.toHaveBeenCalled()
  await platform.projectManagement.remove(actor, project.id)
  expect(external.removeInstalled).toHaveBeenCalledTimes(1)
  expect(official).not.toHaveBeenCalled()
})

test('a disabled source stops a pending upgrade but keeps the active public pin usable', async t => {
  const { db, sync, external, official, unavailable, store, id, retry } = await fixture(t)
  official.mockImplementation(unavailable)
  await store.install(actor, id)
  await db.transaction(tx => publishInternalVersion(tx, id, 'c'.repeat(40), 2))
  external.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  await expect(store.refresh(actor, id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=FALSE WHERE source_code='open-source'"))
  expect(await retry()).toEqual({ processed: 1, failed: 1 })
  expect(external.ensureInstalled).toHaveBeenCalledTimes(2)
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  await expect(store.refresh(actor, id)).rejects.toThrow()
  await sync.recover()
  expect(await sync.backfill({ repair: true })).toMatchObject({ enqueued: 1 })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  await store.uninstall(actor, id)
  expect(official).not.toHaveBeenCalled()
})

async function managedFixture(t: TestContext) {
  const setup = await fixture(t)
  const { db, sync } = setup
  await withAuditUser(actor.userId, () => db.transaction(async tx => {
    await tx.run("INSERT INTO managed_skills (id,skill_code,name,summary) VALUES (CAST($1 AS BIGINT),'report','Report','Summary')",
      [location.skillKey])
    await tx.run(`INSERT INTO managed_skill_installable_versions (skill_id,version_number,draft_commit,name,summary,scenario,
      trial_result,confirmed_by,confirmed_at) VALUES (CAST($2 AS BIGINT),1,$1,'Report','Summary','test','passed','owner',now())`, [pin.commit, location.skillKey])
  }))
  const mine = async (replacementToken?: string) => sync.run(await db.transaction(async tx => {
    await lockInstallCatalog(tx)
    return sync.planInstall(tx, location, pin, { skillCode: 'report', replacementToken })
  }))
  return { ...setup, mine }
}

async function confirm(action: Promise<unknown>) {
  const error = await action.then(() => undefined, (error: ServiceError) => error)
  expect(error).toMatchObject({ code: 'SKILL_INSTALL_REPLACEMENT_REQUIRED' })
  return error!.details!.skillReplacement!.replacementToken
}

test('replacement commits independently, then retries old directory cleanup only on the old Git', async t => {
  const { db, external, official, managed, unavailable, store, id, retry, mine } = await managedFixture(t)
  await mine()
  official.mockImplementation(unavailable)
  await store.install(actor, id, undefined, await confirm(store.install(actor, id)))
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  expect(external.removeInstalled).not.toHaveBeenCalled()
  expect(await db.transaction(tx => tx.rows(`SELECT source,skill_key FROM skill_install_git_operations
    WHERE kind='cleanup' AND status='pending'`))).toEqual([{ source: 'mine', skill_key: location.skillKey }])
  official.mockResolvedValue(managed)
  expect(await retry()).toEqual({ processed: 1, failed: 0 })
  expect(managed.removeInstalled).toHaveBeenCalledWith('report.owner/mine/report/v1')
  await mine(await confirm(mine()))
  expect(external.removeInstalled).toHaveBeenCalledWith('report.owner/open-source/report/v1')
  expect(managed.removeInstalled).toHaveBeenCalledTimes(1)
})

test('repair continues with a public project when the first, managed installation cannot be reached', async t => {
  const { platform, external, official, managed, unavailable, store, id, sync, mine, retry } = await managedFixture(t)
  await mine()
  const project = await platform.projectManagement.create(actor, randomUUID(),
    createProjectSchema.parse({ name: 'Demo', description: 'Example', icon: 'folder' }))
  await store.install(actor, id, project.id)
  official.mockImplementation(unavailable)
  expect(await sync.backfill({ repair: true })).toMatchObject({ enqueued: 2 })
  expect(await sync.recover()).toEqual({ processed: 2, failed: 1 })
  expect(external.ensureInstalled).toHaveBeenCalledTimes(2)
  official.mockResolvedValue(managed)
  expect(await retry()).toEqual({ processed: 1, failed: 0 })
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(2)
})

test('cancelled cross-source writes verify only the attempted public target and restore the managed tree', async t => {
  const { db, external, managed, store, id, mine, retry, sync } = await managedFixture(t)
  await mine()
  external.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  const token = await confirm(store.install(actor, id))
  await expect(store.install(actor, id, undefined, token)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=FALSE WHERE source_code='open-source'"))
  expect(await retry()).toEqual({ processed: 1, failed: 1 })
  expect(await sync.recover()).toEqual({ processed: 2, failed: 0 })
  expect(external.removeInstalled).toHaveBeenCalledWith('report.owner/open-source/report/v1', expect.objectContaining({ commit: first }))
  expect(managed.removeInstalled).not.toHaveBeenCalled()
  expect(managed.ensureInstalled).toHaveBeenLastCalledWith('report.owner/mine/report/v1', expect.objectContaining({ commit: pin.commit }))
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(2)
})
