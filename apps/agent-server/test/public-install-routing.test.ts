import { randomUUID } from 'node:crypto'
import { expect, test, vi, type TestContext } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, createProjectSchema } from '@agent-server/protocol'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { isExternalProjection, lockInstallCatalog } from '../src/adapters/persistence/skill-install-git-operations.js'
import { withAuditUser } from '../src/audit-actor.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { ServiceError } from '../src/service-error.js'
import { makePendingInstallsDue, publishInternalVersion } from './synced-skill-fixture.js'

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
    snapshot: { directories: [], files },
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
  const local = vi.fn(async () => external)
  const sync = new SkillInstallSync(db, official, kind, local)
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
  await db.transaction(tx => publishInternalVersion(tx, id, first, 1, external.snapshot))
  const retry = async () => {
    await db.transaction(tx => makePendingInstallsDue(tx, kind))
    return sync.recover()
  }
  const store = kind === 'skill' ? market.skillInstallations : market.pluginInstallations
  return { db, platform, sync, external, local, official, managed, unavailable, store, id, retry }
}

test.for(['skill', 'plugin'] as const)('public %s reads pinned local sources and projects into the correct installation repository', async (kind, t) => {
  const { platform, sync, external, managed, store, id } = await fixture(t, kind)
  const project = await platform.projectManagement.create(actor, randomUUID(),
    createProjectSchema.parse({ name: 'Demo', description: 'Example', icon: 'folder' }))
  const installed = await store.install(actor, id)
  if (kind === 'plugin') expect(installed.pluginSkills).toEqual([{ id: 'report', path: 'skills/report/SKILL.md' }])
  await store.install(actor, id, project.id)
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  expect(external.read).toHaveBeenCalledWith('external/open-source', kind + 's/report', first)
  expect(await sync.backfill({ repair: true })).toMatchObject({ enqueued: 2 })
  expect(await sync.recover()).toEqual({ processed: 2, failed: 0 })
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(4)
  expect(managed.read).not.toHaveBeenCalled()
  await store.uninstall(actor, id)
  expect(managed.removeInstalled).not.toHaveBeenCalled()
  await platform.projectManagement.remove(actor, project.id)
  expect(managed.removeInstalled).toHaveBeenCalledTimes(1)
  const extras = kind === 'plugin' ? ['plugin'] : []
  expect(managed.ensureInstalled).toHaveBeenCalledWith('report.owner/open-source/report/v1', expect.objectContaining({ commit: first }), ...extras)
  expect(external.ensureInstalled).not.toHaveBeenCalled()
  expect(external.removeInstalled).not.toHaveBeenCalled()
})

test.for(['cancel', 'activate', 'reassign'] as const)('personal plugin removal waits for a shared project install (%s)', async (outcome, t) => {
  const { db, platform, managed, external, store, id, retry } = await fixture(t, 'plugin')
  const project = await platform.projectManagement.create(actor, randomUUID(),
    createProjectSchema.parse({ name: 'Demo', description: 'Example', icon: 'folder' }))
  await store.install(actor, id)
  external.read.mockImplementationOnce(async () => {
    await store.uninstall(actor, id)
    if (outcome !== 'activate') await platform.projectManagement.remove(actor, project.id)
    return { ...external.snapshot, commit: first }
  })
  const install = store.install(actor, id, project.id)
  if (outcome === 'activate') await expect(install).resolves.toMatchObject({ commit: first })
  else await expect(install).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await store.list(actor, 'user')).toEqual([])
  expect(managed.removeInstalled).not.toHaveBeenCalled()
  expect(await db.transaction(tx => tx.rows(`SELECT status, last_error FROM package_install_git_operations
    WHERE package_kind='plugin' AND scope_type='user' AND kind='remove' AND next_attempt_at > created_at`)))
    .toEqual([{ status: 'pending', last_error: null }])
  if (outcome === 'reassign') await db.transaction(async tx => {
    await tx.run("UPDATE users SET username='renamed.owner' WHERE user_id=$1", [actor.userId])
    await tx.run("INSERT INTO users (user_id, username, display_name) VALUES ('other','report.owner','Other')")
  })
  expect(await retry()).toMatchObject({ failed: 0 })
  if (outcome === 'activate') {
    expect(await store.list(actor, 'project', project.id)).toMatchObject([{ commit: first }])
    expect(managed.removeInstalled).not.toHaveBeenCalled()
    await platform.projectManagement.remove(actor, project.id)
  }
  if (outcome === 'reassign') expect(managed.removeInstalled).not.toHaveBeenCalled()
  else expect(managed.removeInstalled).toHaveBeenCalledExactlyOnceWith('report.owner/open-source/report/v1', undefined, 'plugin')
  expect(await retry()).toEqual({ processed: 0, failed: 0 })
})

test('a legacy plugin path used by another account stays protected without scheduling a retry', async t => {
  const { db, managed, store, id, retry } = await fixture(t, 'plugin')
  const other = { userId: 'shared' }
  await db.transaction(async tx => {
    await tx.run("UPDATE users SET username='shared' WHERE user_id=$1", [actor.userId])
    await tx.run("INSERT INTO users (user_id, username, display_name) VALUES ('shared','neighbor','Other')")
  })
  await store.install(actor, id)
  await store.install(other, id)
  // One account's historical username path is the other's historical user-ID path.
  const path = `users/shared/repo_${id}/${first}/repo_${id}`
  await db.transaction(tx => tx.run(`UPDATE package_install_git_operations SET target_path=$1
    WHERE package_kind='plugin' AND kind='install' AND status='complete'`, [path]))
  await store.uninstall(actor, id)
  expect(await store.list(other, 'user')).toMatchObject([{ commit: first }])
  expect(await retry()).toEqual({ processed: 0, failed: 0 })
  expect(managed.removeInstalled).not.toHaveBeenCalled()
})

test.for(['skill', 'plugin'] as const)('external %s and pending removals protect the official destination until cleanup', async (kind, t) => {
  const { db, platform, managed, official, unavailable, store, id, retry } = await fixture(t, kind)
  await db.transaction(async tx => {
    await tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [actor.userId])
    await tx.run(`INSERT INTO market_sources (source_code,kind,source_type,name,git_provider,repo_url)
      VALUES ('official',$1,'official','Official','github','https://github.com/example/skills')`, [kind])
  })
  const rebind = () => platform.market.updateSource(actor, 'official',
    { repoUrl: 'https://github.com/example/another' }, 'allSources')
  await store.install(actor, id)
  await expect(rebind()).rejects.toMatchObject({ code: 'MARKET_SOURCE_REPOSITORY_LOCKED' })
  official.mockImplementation(unavailable)
  await expect(store.uninstall(actor, id, undefined, 'c'.repeat(40))).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await store.list(actor, 'user')).toMatchObject([{ commit: first }])
  await expect(store.uninstall(actor, id, undefined, first)).resolves.toBe(id)
  expect(await store.list(actor, 'user')).toEqual([])
  await expect(rebind()).rejects.toMatchObject({ code: 'MARKET_SOURCE_REPOSITORY_LOCKED' })
  official.mockResolvedValue(managed)
  expect(await retry()).toEqual({ processed: 1, failed: 0 })
  expect(managed.removeInstalled.mock.calls[0]?.[0]).toBe('report.owner/open-source/report/v1')
})

function simulateLegacyCompletion(db: Database, kind = 'skill') {
  // Old completed installs recorded their local source, but no official destination.
  return db.transaction(tx => tx.run(`UPDATE package_install_git_operations SET payload = payload - 'installedRepository'
    WHERE package_kind=$1 AND source='repository' AND kind='install' AND status='complete'`, [kind]))
}

test('external skill removal needs no local source and repeating it needs no remote', async t => {
  const { local, official, unavailable, managed, store, id } = await fixture(t)
  await store.install(actor, id)
  local.mockImplementation(unavailable)
  await store.uninstall(actor, id)
  expect(managed.removeInstalled).toHaveBeenCalledTimes(1)
  official.mockImplementation(unavailable)
  await store.uninstall(actor, id)
  expect(managed.removeInstalled).toHaveBeenCalledTimes(1)
})

test.for(['skill', 'plugin'] as const)('removing %s before backfill never deletes a matching official path', async (kind, t) => {
  const { db, managed, external, official, unavailable, store, id } = await fixture(t, kind)
  await store.install(actor, id)
  await simulateLegacyCompletion(db, kind)
  official.mockImplementation(unavailable)
  await store.uninstall(actor, id)
  expect(await store.list(actor, 'user')).toEqual([])
  expect(managed.removeInstalled).not.toHaveBeenCalled()
  expect(external.removeInstalled).not.toHaveBeenCalled()
})

test.for(['skill', 'plugin'] as const)('backfill copies local %s to official Git exactly once at its pinned version', async (kind, t) => {
  const { db, sync, managed, external, store, id } = await fixture(t, kind)
  const installed = await store.install(actor, id)
  await simulateLegacyCompletion(db, kind)
  if (kind === 'plugin') await db.transaction(tx => tx.run(`UPDATE managed_package_installations
    SET installation_metadata=installation_metadata - 'packageDigest' WHERE package_kind='plugin'`))
  await db.transaction(tx => publishInternalVersion(tx, id, 'c'.repeat(40), 2, external.snapshot))
  managed.ensureInstalled.mockClear()
  external.read.mockClear()
  expect(await sync.backfill()).toMatchObject({ enqueued: 1 })
  expect(await sync.backfill()).toMatchObject({ enqueued: 0 })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(external.read).toHaveBeenCalledWith('external/open-source', kind + 's/report', first)
  expect(managed.ensureInstalled).toHaveBeenCalledExactlyOnceWith('report.owner/open-source/report/v1',
    expect.objectContaining({ commit: first }), ...(kind === 'plugin' ? ['plugin'] : []))
  expect(await sync.backfill()).toMatchObject({ enqueued: 0 })
  if (kind === 'plugin') expect(await db.transaction(tx => tx.rows(
    "SELECT installation_metadata FROM managed_package_installations WHERE package_kind='plugin'")))
    .toMatchObject([{ installation_metadata: { packageDigest: expect.stringMatching(/^[0-9a-f]{64}$/) } }])
  expect(await store.list(actor, 'user')).toMatchObject([{ installedAt: installed.installedAt, commit: first, version: 1 }])
})

test('a disabled source stops a pending upgrade but keeps the active public pin usable', async t => {
  const { db, sync, external, managed, store, id, retry } = await fixture(t)
  await store.install(actor, id)
  await db.transaction(tx => publishInternalVersion(tx, id, 'c'.repeat(40), 2, external.snapshot))
  managed.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  await expect(store.refresh(actor, id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=FALSE WHERE source_code='open-source'"))
  expect(await retry()).toEqual({ processed: 1, failed: 1 })
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(2)
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  await expect(store.refresh(actor, id)).rejects.toThrow()
  await sync.recover()
  expect(await sync.backfill({ repair: true })).toMatchObject({ enqueued: 1 })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  await store.uninstall(actor, id)
  expect(external.ensureInstalled).not.toHaveBeenCalled()
})

async function managedFixture(t: TestContext) {
  const setup = await fixture(t)
  const { db, sync } = setup
  await withAuditUser(actor.userId, () => db.transaction(async tx => {
    await tx.run(`INSERT INTO managed_packages (package_kind, id, package_code, name, summary)
      VALUES ('skill', CAST($1 AS BIGINT),'report','Report','Summary')`,
      [location.skillKey])
    await tx.run(`INSERT INTO managed_package_versions (package_kind, package_id,version_number,draft_commit,name,summary,
      confirmed_by,confirmed_at) VALUES ('skill', CAST($2 AS BIGINT),1,$1,'Report','Summary','owner',now())`, [pin.commit, location.skillKey])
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

test('cross-source replacement commits independently and retries both cleanups on official Git', async t => {
  const { db, external, managed, official, unavailable, store, id, retry, mine } = await managedFixture(t)
  await mine()
  // The replacement reached Git, then credential resolution failed before old path cleanup.
  managed.ensureInstalled.mockImplementationOnce(async () => { official.mockImplementation(unavailable) })
  await store.install(actor, id, undefined, await confirm(store.install(actor, id)))
  expect(await store.sources(actor, id)).toMatchObject({ commit: first })
  expect(external.removeInstalled).not.toHaveBeenCalled()
  expect(await db.transaction(tx => tx.rows(`SELECT source,package_key FROM package_install_git_operations
    WHERE package_kind='skill' AND kind='cleanup' AND status='pending'`))).toEqual([{ source: 'mine', package_key: location.skillKey }])
  official.mockResolvedValue(managed)
  expect(await retry()).toEqual({ processed: 1, failed: 0 })
  expect(managed.removeInstalled).toHaveBeenCalledWith('report.owner/mine/report/v1')
  await mine(await confirm(mine()))
  expect(managed.removeInstalled).toHaveBeenLastCalledWith('report.owner/open-source/report/v1')
  expect(external.removeInstalled).not.toHaveBeenCalled()
})

test('official Git outage delays both managed and external repair but leaves pinned external files readable', async t => {
  const { platform, external, official, managed, unavailable, store, id, sync, mine, retry } = await managedFixture(t)
  await mine()
  const project = await platform.projectManagement.create(actor, randomUUID(),
    createProjectSchema.parse({ name: 'Demo', description: 'Example', icon: 'folder' }))
  await store.install(actor, id, project.id)
  official.mockImplementation(unavailable)
  expect(await sync.backfill({ repair: true })).toMatchObject({ enqueued: 2 })
  expect(await sync.recover()).toEqual({ processed: 2, failed: 2 })
  expect((await store.sources(actor, id, project.id)).commit).toBe(first)
  expect(external.ensureInstalled).not.toHaveBeenCalled()
  official.mockResolvedValue(managed)
  expect(await retry()).toEqual({ processed: 2, failed: 0 })
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(4)
})

test('cancelled cross-source writes verify only the attempted public target and restore the managed tree', async t => {
  const { db, external, managed, store, id, mine, retry, sync } = await managedFixture(t)
  await mine()
  managed.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  const token = await confirm(store.install(actor, id))
  await expect(store.install(actor, id, undefined, token)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=FALSE WHERE source_code='open-source'"))
  expect(await retry()).toEqual({ processed: 1, failed: 1 })
  expect(await sync.recover()).toEqual({ processed: 2, failed: 0 })
  expect(managed.removeInstalled).toHaveBeenCalledWith('report.owner/open-source/report/v1', expect.objectContaining({ commit: first }))
  expect(external.removeInstalled).not.toHaveBeenCalled()
  expect(managed.ensureInstalled).toHaveBeenLastCalledWith('report.owner/mine/report/v1', expect.objectContaining({ commit: pin.commit }))
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(3)
})

test('external plugin metadata comes from a single validated Git read outside SQL', async t => {
  const { db, external, store, id } = await fixture(t, 'plugin')
  const read = external.read.getMockImplementation()!
  external.read.mockImplementation(async (...args) => {
    const heartbeat = db.transaction(tx => tx.rows('SELECT id FROM schema_migrations'))
    const available = await Promise.race([heartbeat, new Promise(resolve =>
      AbortSignal.timeout(1500).addEventListener('abort', () => resolve(null), { once: true }))])
    if (!available) throw new Error('blocked')
    return read(...args)
  })
  expect((await store.install(actor, id)).pluginSkills).toEqual([{ id: 'report', path: 'skills/report/SKILL.md' }])
  expect(external.read).toHaveBeenCalledTimes(1)
})

test('single plugin repair checks the caller scope and never overrides a pending change', async t => {
  const { db, managed, store, id, sync, external } = await fixture(t, 'plugin')
  await store.install(actor, id)
  const [row] = await db.transaction(tx => tx.rows<{ id: number | string }>('SELECT id FROM managed_package_installations'))
  const expected = { ownerUserId: actor.userId, skillCode: 'report', version: 1, commit: first,
    installationId: String(row!.id), source: 'repository' as const, marketItemId: id }
  const stale = { code: 'MARKET_INSTALLATION_CHANGED' }
  await expect(sync.repairInstalled({ ...expected, ownerUserId: 'other' })).rejects.toMatchObject(stale)
  await expect(sync.repairInstalled({ ...expected, version: 2 })).rejects.toMatchObject(stale)
  await expect(sync.repairInstalled({ ...expected, source: 'market' })).rejects.toMatchObject(stale)
  await expect(sync.repairInstalled({ ...expected, marketItemId: id + '1' })).rejects.toMatchObject(stale)
  await expect(sync.repairInstalled({ ...expected, installationId: expected.installationId + '1' })).rejects.toMatchObject(stale)
  await sync.repairInstalled(expected)
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(2)
  await db.transaction(tx => publishInternalVersion(tx, id, 'c'.repeat(40), 2, external.snapshot))
  managed.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  await expect(store.refresh(actor, id)).rejects.toMatchObject({ status: 503 })
  await expect(sync.repairInstalled(expected)).rejects.toMatchObject(stale)
  await store.refresh(actor, id)
  expect((await store.list(actor, 'user'))[0]?.version).toBe(2)
})

test('a managed plugin repair requires the installed work id, including after a reinstall of the same commit', async t => {
  const { db, sync, managed } = await fixture(t, 'plugin')
  const repository = new ManagedPluginRepository(db, sync)
  const { workId } = await repository.create(actor, { id: 'report', name: 'Report', summary: 'Example' })
  const { packageVersion, packageDigest, pluginSkills } = validateManagedPlugin('report', managed.snapshot, true)
  await repository.createVersion(actor, 'report', { commit: first, packageVersion, packageDigest, pluginSkills }, workId)
  const install = () => repository.install(actor, 'report', { source: 'mine', version: 1 }, undefined, undefined, workId)
  await install()
  const [row] = await db.transaction(tx => tx.rows<{ id: number | string }>('SELECT id FROM managed_package_installations'))
  const target = { ownerUserId: actor.userId, skillCode: 'report', version: 1, commit: first,
    installationId: String(row!.id), source: 'mine' as const, workId }
  const stale = { code: 'MARKET_INSTALLATION_CHANGED' }
  await expect(sync.repairInstalled({ ...target, workId: workId + '1' })).rejects.toMatchObject(stale)
  await sync.repairInstalled(target)
  await repository.uninstall(actor, 'report')
  await install()
  await expect(sync.repairInstalled(target)).rejects.toMatchObject(stale)
  expect(managed.ensureInstalled).toHaveBeenCalledTimes(3)
})

test.for([false, true])('an incompatible preview frees its slot even when cancelled during the read (%s)', async (cancel, t) => {
  const { db, managed, external, store, id, retry } = await fixture(t, 'plugin')
  const preview = { directories: [], files: [external.snapshot.files[0]!, {
    path: 'skills/report/SKILL.md', content: Buffer.from('---\nname: report\ndescription: Demo\n---\n').toString('base64'),
  }] }
  await db.transaction(tx => publishInternalVersion(tx, id, first, 1, preview))
  external.read.mockImplementationOnce(async () => {
    if (cancel) {
      // Older workers stamped the official destination when reserving the path,
      // so cancellation could leave an incompatible target awaiting verification.
      await db.transaction(tx => tx.run(`UPDATE package_install_git_operations
        SET payload = payload || '{"projectionTarget":"official"}'::jsonb WHERE package_kind='plugin' AND status='pending'`))
      await store.uninstall(actor, id)
    }
    return { ...preview, commit: first }
  })
  await expect(store.install(actor, id, undefined, undefined, 1)).rejects.toMatchObject({ code: 'SKILL_BODY_REQUIRED' })
  external.read.mockResolvedValue({ ...preview, commit: first })
  if (cancel) expect(await retry()).toEqual({ processed: 1, failed: 0 })
  expect(await retry()).toEqual({ processed: 0, failed: 0 })
  expect(managed.ensureInstalled).not.toHaveBeenCalled()
  expect(managed.removeInstalled).not.toHaveBeenCalled()
  await db.transaction(tx => publishInternalVersion(tx, id, 'c'.repeat(40), 2, external.snapshot))
  external.read.mockResolvedValue({ ...external.snapshot, commit: 'c'.repeat(40) })
  expect(await store.install(actor, id, undefined, undefined, 2)).toMatchObject({ version: 2 })
})

test('cancelling a legacy plugin backfill before source validation never owns the official path', async t => {
  const { db, managed, external, store, sync, id, retry } = await fixture(t, 'plugin')
  await store.install(actor, id)
  await simulateLegacyCompletion(db, 'plugin')
  await sync.backfill()
  managed.ensureInstalled.mockClear()
  external.read.mockImplementationOnce(async () => {
    await store.uninstall(actor, id)
    return { ...external.snapshot, commit: first }
  })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 1 })
  await retry()
  expect(managed.ensureInstalled).not.toHaveBeenCalled()
  expect(managed.removeInstalled).not.toHaveBeenCalled()
})

test.for(['user', 'project'] as const)('uninstall during %s plugin backfill cleans only the attempted official tree', async (scope, t) => {
  const { db, platform, managed, external, store, sync, id, retry } = await fixture(t, 'plugin')
  const projectId = scope === 'project' ? (await platform.projectManagement.create(actor, randomUUID(),
    createProjectSchema.parse({ name: 'Demo', description: 'Example', icon: 'folder' }))).id : undefined
  await store.install(actor, id, projectId)
  await simulateLegacyCompletion(db, 'plugin')
  expect(await sync.backfill()).toMatchObject({ enqueued: 1 })
  managed.ensureInstalled.mockImplementationOnce(async () => {
    await store.uninstall(actor, id, projectId)
  })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 1 })
  expect(await store.list(actor, scope, projectId)).toEqual([])
  await retry()
  expect(managed.removeInstalled).toHaveBeenCalledExactlyOnceWith('report.owner/open-source/report/v1',
    expect.objectContaining({ commit: first }), 'plugin')
  expect(external.removeInstalled).not.toHaveBeenCalled()
  expect(await retry()).toEqual({ processed: 0, failed: 0 })
})

test('a legacy external plugin verification cannot authorize a deletion on official Git', async t => {
  const { db, managed, sync, store, id, retry } = await fixture(t, 'plugin')
  managed.ensureInstalled.mockRejectedValueOnce(new Error('no reply'))
  await expect(store.install(actor, id)).rejects.toMatchObject({ status: 503 })
  await db.transaction(tx => tx.run(`UPDATE package_install_git_operations SET payload=payload - 'projectionTarget'
    WHERE package_kind='plugin' AND kind='install'`))
  await store.uninstall(actor, id)
  expect(await retry()).toEqual({ processed: 1, failed: 0 })
  expect(managed.removeInstalled).not.toHaveBeenCalled()

  // A new attempt may have succeeded before losing the acknowledgement.
  managed.ensureInstalled.mockRejectedValueOnce(new Error('no reply'))
  await expect(store.install(actor, id)).rejects.toMatchObject({ status: 503 })
  await store.uninstall(actor, id)
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(managed.removeInstalled).toHaveBeenCalledExactlyOnceWith('report.owner/open-source/report/v1',
    expect.objectContaining({ commit: first }), 'plugin')
})

test('external plugins reject changed mirror bytes before any first install or legacy backfill write', async t => {
  const { db, sync, external, managed, store, id } = await fixture(t, 'plugin')
  const read = external.read.getMockImplementation()!
  const tamper = () => external.read.mockImplementationOnce(async (...args) => {
    const snapshot = await read(...args)
    return { ...snapshot, files: [...snapshot.files, { path: 'extra.txt', content: 'YQ==' }] }
  })
  tamper()
  await expect(store.install(actor, id)).rejects.toMatchObject({ code: 'PLUGIN_SOURCE_INVALID' })
  expect(managed.ensureInstalled).not.toHaveBeenCalled()
  expect(await store.list(actor, 'user')).toEqual([])
  await store.install(actor, id)
  await simulateLegacyCompletion(db, 'plugin')
  await db.transaction(tx => tx.run(`UPDATE managed_package_installations
    SET installation_metadata=installation_metadata - 'packageDigest' WHERE package_kind='plugin'`))
  managed.ensureInstalled.mockClear()
  tamper()
  expect(await sync.backfill()).toMatchObject({ enqueued: 1 })
  expect(await sync.recover()).toEqual({ processed: 1, failed: 1 })
  expect(managed.ensureInstalled).not.toHaveBeenCalled()
  expect(await store.list(actor, 'user')).toMatchObject([{ commit: first, version: 1 }])
})
