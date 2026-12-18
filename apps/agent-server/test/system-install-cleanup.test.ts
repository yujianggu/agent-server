import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { systemSkillMetadataSchema } from '@agent-server/protocol'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { getGitOperation, lockInstallCatalog } from '../src/adapters/persistence/skill-install-git-operations.js'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { packageTransaction } from '../src/modules/managed-skills/records.js'
import { enqueueSystemCleanup } from '../src/modules/managed-skills/system-install-cleanup.js'

const code = 'weekly-report'
const pin = systemSkillMetadataSchema.parse({
  itemId: '321', sourceType: 'repository', sourceName: 'Team', sourceCode: 'team', pathLayout: 'source',
  title: 'Report', summary: 'Team report', version: 1, commit: 'a'.repeat(40), revision: randomUUID(), contentHash: 'f'.repeat(64),
})
const path = '_system/team/weekly-report/v1'
const stub = () => ({ removeInstalled: vi.fn(async (_path: string) => {}), ensureInstalled: vi.fn(), read: vi.fn() })

async function fixture(t: TestContext, databaseUrl?: string) {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const official = stub()
  const external = stub()
  const refresh = vi.fn(async () => {})
  const sync = new SkillInstallSync(db, official, 'skill', external, refresh)
  const enqueue = (snapshot = pin) => db.transaction(async tx => {
    await lockInstallCatalog(tx)
    return enqueueSystemCleanup(tx, 'manager', code, snapshot)
  })
  const active = () => db.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, scope_type, source, package_code, installed_at, installation_metadata)
    VALUES ('skill', 'system','system',$1,now(),$2::jsonb)`, [code, { ...pin, revision: randomUUID(), itemId: '999' }]))
  const inspect = (id: string) => db.transaction(tx => getGitOperation(tx, id))
  return { db, sync, official, external, refresh, enqueue, active, inspect }
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
test.for(engines)('a system cleanup retries on the official remote only and completes once (%s)', async (url, t) => {
  const { db, sync, official, external, refresh, enqueue, inspect } = await fixture(t, url)
  const id = await enqueue()
  expect(await inspect(id)).toMatchObject({ scopeType: 'system', scopeId: '_system', kind: 'cleanup',
    ownerUserId: 'manager', oldPath: path, status: 'pending', source: 'repository' })
  official.removeInstalled.mockRejectedValueOnce(new Error('Git unavailable'))
  await expect(sync.run(id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  expect(await db.transaction(tx => tx.rows(
    "SELECT status, attempt_count, last_error FROM package_install_git_operations WHERE package_kind='skill'")))
    .toEqual([{ status: 'pending', attempt_count: 1, last_error: 'SKILL_GIT_UNAVAILABLE' }])
  await db.transaction(tx => tx.run("UPDATE package_install_git_operations SET next_attempt_at=$1 WHERE package_kind='skill'", [new Date(0)]))
  const recovered = new SkillInstallSync(db, official, 'skill', external, refresh)
  expect(await recovered.recover()).toEqual({ processed: 1, failed: 0 })
  expect(await inspect(id)).toMatchObject({ status: 'complete' })
  await recovered.run(id)
  expect(official.removeInstalled.mock.calls.map(args => args[0])).toEqual([path, path])
  expect(external.removeInstalled).not.toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(await db.transaction(tx => tx.rows('SELECT * FROM user_resource_changes'))).toEqual([])
})

test('a reoccupied path survives a stale cleanup even if its market card changed', async t => {
  const { sync, official, active, enqueue, inspect } = await fixture(t)
  const id = await enqueue()
  await active()
  await sync.run(id)
  expect(await inspect(id)).toMatchObject({ status: 'complete' })
  expect(official.removeInstalled).not.toHaveBeenCalled()
})

test('a forged system operation cannot delete personal or unrelated system directories', async t => {
  const { db, sync, official, enqueue } = await fixture(t)
  for (const forged of ['alice/team/weekly-report/v1', '_system/other/weekly-report/v1', '_system/team/other/v1']) {
    const id = await enqueue()
    await db.transaction(tx => tx.run(
      "UPDATE package_install_git_operations SET old_path=$2 WHERE package_kind='skill' AND id=CAST($1 AS BIGINT)", [id, forged]))
    await expect(sync.run(id)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  }
  expect(official.removeInstalled).not.toHaveBeenCalled()
})

test('cleanup fails closed if either the current or retired pin cannot be verified', async t => {
  const { db, sync, official, enqueue, active } = await fixture(t)
  const id = await enqueue()
  await active()
  await db.transaction(tx => tx.run(
    "UPDATE managed_package_installations SET installation_metadata=$1::jsonb WHERE package_kind='skill' AND scope_type='system'",
    [{ ...pin, version: -1 }]))
  await expect(sync.run(id)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  await db.transaction(async tx => {
    await tx.run("DELETE FROM managed_package_installations WHERE package_kind='skill' AND scope_type='system'")
    await tx.run("UPDATE package_install_git_operations SET payload=$1::jsonb WHERE package_kind='skill' AND id=CAST($2 AS BIGINT)", [{}, id])
  })
  await expect(sync.run(id)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  expect(official.removeInstalled).not.toHaveBeenCalled()
})

test('legacy and current system directories are removed independently of personal installs', async t => {
  const { db, enqueue, external } = await fixture(t)
  const root = await mkdtemp(join(tmpdir(), 'system-cleanup-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'official.git')
  execFileSync('git', ['init', '--bare', '--quiet', '--template=', remote])
  const official = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'workspace') })
  const sync = new SkillInstallSync(db, official, 'skill', external)
  const personal = 'alice/team/weekly-report/v1'
  const legacy = '_system/321/weekly-report/v1'
  const paths = () => execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'installed/shared'], { encoding: 'utf8' })
  for (const target of [personal, legacy, path]) {
    await official.ensureInstalled(target, { directories: [], files: [{ path: 'SKILL.md', content: 'eA==' }] })
  }
  await sync.run(await enqueue({ ...pin, pathLayout: undefined, sourceType: 'official', skillId: '123' }))
  expect(paths()).not.toContain(legacy)
  expect(paths()).toContain(path)
  await sync.run(await enqueue())
  expect(paths().trim()).toBe(personal + '/SKILL.md')
})

test('a path reactivated after the cleanup was claimed is checked again before the push', async t => {
  const { db, enqueue, active, inspect } = await fixture(t)
  const root = await mkdtemp(join(tmpdir(), 'system-recheck-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'official.git')
  execFileSync('git', ['init', '--bare', '--quiet', '--template=', remote])
  const options = { remote, workspaceRoot: join(root, 'workspace') }
  await new ManagedSkillGit(options).ensureInstalled(path, { directories: [], files: [{ path: 'SKILL.md', content: 'eA==' }] })
  const mutation = new ManagedSkillGit(options, async () => { await active() })
  const sync = new SkillInstallSync(db, mutation)
  const id = await enqueue()
  await expect(sync.run(id)).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await inspect(id)).toMatchObject({ status: 'pending' })
  await sync.run(id)
  expect(await inspect(id)).toMatchObject({ status: 'complete' })
  expect(execFileSync('git', ['--git-dir', remote, 'show', 'installed/shared:' + path + '/SKILL.md'], { encoding: 'utf8' }))
    .toBe('x')
})

test('an external system plugin needs an official projection marker before cleanup', async t => {
  const { db, official, external } = await fixture(t)
  const worker = new SkillInstallSync(db, official, 'plugin', external)
  const plugin = { ...pin, packageVersion: '1.0.0', packageDigest: 'f'.repeat(64), pluginSkills: [] }
  const enqueue = (projected: boolean) => db.transaction(async tx => {
    await lockInstallCatalog(tx)
    return enqueueSystemCleanup(packageTransaction(tx, 'plugin'), 'manager', code,
      { ...plugin, ...(projected && { installedRepository: 'official' }) })
  })
  await worker.run(await enqueue(false))
  expect(official.removeInstalled).not.toHaveBeenCalled()
  await worker.run(await enqueue(true))
  expect(official.removeInstalled).toHaveBeenCalledExactlyOnceWith(path, undefined, 'plugin')
  expect(external.removeInstalled).not.toHaveBeenCalled()
})
