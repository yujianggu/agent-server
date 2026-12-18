import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { systemSkillDirectory } from '../src/adapters/persistence/system-skill-directory.js'
import { packageTransaction } from '../src/modules/managed-skills/records.js'
import { Store } from '../src/adapters/persistence/index.js'
import { withAuditUser } from '../src/audit-actor.js'
import { PluginRepair } from '../src/modules/managed-plugins/plugin-repair.js'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import type { InstalledProjectionGit } from '../src/modules/managed-skills/install-source.js'

const signal = new AbortController().signal
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
const files = { commit: 'a'.repeat(40), directories: ['.codex-plugin', 'skills', 'skills/report'], files: [
  file('.codex-plugin/plugin.json', JSON.stringify({ name: 'report', version: '1.0.0', skills: './skills/' })),
  file('skills/report/SKILL.md', '---\nname: report\ndescription: Report\n---\nReport'),
] }
const { packageDigest, packageVersion, pluginSkills } = validateManagedPlugin('report', files, true)
const pin = { packageDigest, packageVersion, pluginSkills, commit: files.commit, contentHash: sourceHash(files),
  sourceType: 'repository', pathLayout: 'source', sourceCode: 'team', version: 2, sourceName: 'Team',
  title: 'Report', summary: 'Test', itemId: '32', revision: randomUUID() }
const ref = { ...pin, marketItemId: pin.itemId, installationId: '25', pluginCode: 'report', scope: 'system' as const, source: 'repository' as const,
  path: '_system/team/report/v2' }

async function fixture(t: TestContext) {
  const db = await openDatabase(isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {})
  t.onTestFinished(() => db.close())
  const actor = { userId: 'owner' }
  const store = new Store(db)
  await store.ensureLocalActor(actor)
  const project = await store.projectManagement.create(actor, randomUUID(), { name: 'Team', description: '', icon: 'folder' })
  const scope = { ...actor, projectId: project.id, projectKind: 'project' as const }
  await withAuditUser('owner', () => db.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (id,package_kind,scope_type,source,package_code,installation_metadata,installed_at)
    VALUES (25,'plugin','system','system','report',$1::jsonb,now())`, [JSON.stringify(pin)])))
  const ensureInstalled = vi.fn<InstalledProjectionGit['ensureInstalled']>(async (_path, _files, _kind, before) => { await before!() })
  const official = { read: vi.fn(async () => files), ensureInstalled, removeInstalled: vi.fn() }
  const mirror = { ...official, read: vi.fn(async () => files) }
  const sync = { systemRepository: vi.fn(async (_tx: unknown, external?: boolean) => external ? mirror : official),
    repairInstalled: vi.fn(), refreshSystemCheckout: vi.fn() }
  const repair = new PluginRepair(db, sync)
  return { db, repair, scope, sync, official, mirror }
}

test('startup copies legacy system pins once, preserving revision, installer and change markers', async t => {
  const { db, repair, official, mirror } = await fixture(t)
  await db.transaction(tx => tx.run("UPDATE users SET display_name='Installer' WHERE user_id='owner'"))
  const installed = () => db.transaction(tx => systemSkillDirectory(packageTransaction(tx, 'plugin'), {
    view: 'installed', keyword: '', status: 'all', page: 1, pageSize: 10,
  }))
  const original = await installed()
  expect(original.items[0]?.installed?.installedBy).toBe('Installer')
  await repair.backfill(signal)
  await repair.backfill(signal)
  expect(await installed()).toEqual(original)
  expect(mirror.read).toHaveBeenCalledWith('external/team', 'plugins/report', pin.commit)
  expect(official.read).not.toHaveBeenCalled()
  expect(official.ensureInstalled).toHaveBeenCalledTimes(1)
  expect(official.ensureInstalled).toHaveBeenCalledWith(ref.path, files, 'plugin', expect.any(Function))
  const [row] = await db.transaction(tx => tx.rows('SELECT installation_metadata, updated_by_user_id FROM managed_package_installations'))
  expect(row?.updated_by_user_id).toBe('system')
  expect(row?.installation_metadata).toMatchObject({ ...pin, installedRepository: 'official', installedByUserId: 'owner' })
  expect(await db.transaction(tx => tx.rows('SELECT * FROM user_resource_changes'))).toHaveLength(0)
})

test('chat repairs exact system, personal and project pins and checks project access', async t => {
  const { repair, sync, scope, official } = await fixture(t)
  await repair.repair(scope, [ref, { ...ref, scope: 'user' }, { ...ref, scope: 'project' }], signal)
  expect(official.ensureInstalled).toHaveBeenCalledOnce()
  const expected = { ownerUserId: 'owner', skillCode: 'report', version: 2, commit: pin.commit,
    source: 'repository', installationId: '25', marketItemId: pin.itemId }
  expect(sync.repairInstalled).toHaveBeenCalledWith(expected)
  expect(sync.repairInstalled).toHaveBeenCalledWith({ ...expected, projectId: scope.projectId })
  await expect(repair.repair({ ...scope, userId: 'other' }, [ref], signal)).rejects.toThrow()
  expect(official.ensureInstalled).toHaveBeenCalledOnce()
})

test('changed source and removed slots cannot authorize historical writes', async t => {
  const { db, repair, official, mirror } = await fixture(t)
  mirror.read.mockResolvedValueOnce({ ...files, commit: 'b'.repeat(40) })
  await expect(repair.backfill(signal)).rejects.toThrow()
  expect(official.ensureInstalled).not.toHaveBeenCalled()
  official.ensureInstalled.mockImplementationOnce(async (_path, _files, _kind, before) => {
    await db.transaction(tx => tx.run('DELETE FROM managed_package_installations'))
    await expect(before!()).rejects.toThrow()
  })
  await expect(repair.backfill(signal)).rejects.toThrow()
  expect(await db.transaction(tx => tx.rows('SELECT * FROM package_install_git_operations'))).toHaveLength(1)
})

test('official system repairs read the pinned official release and skip superseded revisions', async t => {
  const { db, repair, official, mirror, scope } = await fixture(t)
  const metadata = { ...pin, sourceType: 'official', sourceCode: 'official-plugin', pluginId: '7' }
  await db.transaction(tx => tx.run('UPDATE managed_package_installations SET installation_metadata=$1::jsonb',
    [JSON.stringify(metadata)]))
  await repair.backfill(signal)
  expect(official.read).not.toHaveBeenCalled()
  await expect(repair.repair(scope, [{ ...ref, revision: randomUUID() }], signal))
    .rejects.toMatchObject({ code: 'PLUGIN_SELECTION_CHANGED' })
  const target = { ...ref, source: 'market' as const, sourceCode: metadata.sourceCode, path: '_system/official-plugin/report/v2' }
  await repair.repair(scope, [target], signal)
  expect(mirror.read).not.toHaveBeenCalled()
  expect(official.read).toHaveBeenCalledOnce()
  expect(official.ensureInstalled).toHaveBeenCalledWith(target.path, files, 'plugin', expect.any(Function))
})

test('a failed personal repair still lets other scopes recover, while cancellation stops all writes', async t => {
  const { repair, official, scope, sync } = await fixture(t)
  sync.repairInstalled.mockRejectedValueOnce(new Error('unavailable'))
  await expect(repair.repair(scope, [{ ...ref, scope: 'user' }, ref], signal))
    .rejects.toMatchObject({ code: 'PLUGIN_SOURCE_UNAVAILABLE' })
  expect(official.ensureInstalled).toHaveBeenCalledOnce()
  await expect(repair.repair(scope, [ref], AbortSignal.abort())).rejects.toThrow()
  expect(official.ensureInstalled).toHaveBeenCalledOnce()
})

test('interrupted legacy backfill can retire its unreferenced official copy', async t => {
  const { db, repair, official } = await fixture(t)
  official.ensureInstalled.mockImplementationOnce(async (_path, _files, _kind, before) => {
    await before!('c'.repeat(40))
    throw new Error('lost response')
  })
  await expect(repair.backfill(signal)).rejects.toThrow()
  expect(await new SkillInstallSync(db, official, 'plugin').recover()).toEqual({ processed: 1, failed: 0 })
  expect(official.removeInstalled).toHaveBeenCalledWith(ref.path, undefined, 'plugin')
  expect(await db.transaction(tx => tx.rows('SELECT installation_metadata FROM managed_package_installations')))
    .toEqual([{ installation_metadata: pin }])
})

test('a disabled chat actor cannot start a system write after a slow mirror read', async t => {
  const { db, repair, scope, mirror, official } = await fixture(t)
  mirror.read.mockImplementationOnce(async () => {
    await db.transaction(tx => tx.run("UPDATE users SET active=false WHERE user_id='owner'"))
    return files
  })
  await expect(repair.repair(scope, [ref], signal)).rejects.toThrow()
  expect(official.ensureInstalled).not.toHaveBeenCalled()
  expect(await db.transaction(tx => tx.rows('SELECT id FROM package_install_git_operations'))).toEqual([])
})
