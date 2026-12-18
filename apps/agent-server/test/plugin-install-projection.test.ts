import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { managedMarketSourceInTransaction } from '../src/adapters/persistence/managed-market-source.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { createManagedPluginService } from '../src/modules/managed-plugins/service.js'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { SystemSkills } from '../src/adapters/persistence/system-skills.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'

const owner = { userId: 'plugin-owner' }
const id = 'report-kit'
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })

test('system plugins are read-only fallback entries, independent from system skills', async t => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(owner)
  await database.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
    VALUES ('plugin', $1, 'system', 'system', now(), $2::jsonb)`, [id, JSON.stringify({ title: 'Report', summary: 'Built in' })]))
  const repository = new ManagedPluginRepository(database)
  expect(await repository.systemInstallations(owner)).toMatchObject([{ scope: 'system', skill: { id, name: 'Report' } }])
  expect(await repository.effectiveInstallations(owner)).toEqual({ items: [{ scope: 'system', skillCode: id, source: 'system' }] })
  expect(await repository.installations(owner)).toEqual([])
  await repository.uninstall(owner, id)
  expect(await repository.systemInstallations(owner)).toHaveLength(1)
})

test('plugin projections share a tree until the last scope removes it and validate the selected snapshot', async t => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-projection-'))
  const remote = join(root, 'plugins.git')
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  const database = await openDatabase({})
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'workspace') })
  const sync = new SkillInstallSync(database, git, 'plugin')
  const store = new Store(database, undefined, undefined, undefined, sync)
  t.onTestFinished(async () => {
    await store.close()
    rmSync(root, { recursive: true, force: true })
  })
  await store.ensureLocalActor(owner)
  await insertOfficialMarketSources(database)
  const project = await store.projectManagement.create(owner, randomUUID(), { name: 'Report', icon: 'folder', description: '' })
  const repository = new ManagedPluginRepository(database, sync)
  const service = createManagedPluginService({ repository, git })
  const { workId } = await repository.create(owner, { id, name: 'Report', summary: 'Example' })
  const manifest = JSON.stringify({ name: id, version: '1.0.0', skills: './skills/' })
  const draft = await service.saveSources(owner, id, { baseCommit: null, directories: [], files: [
    file('.codex-plugin/plugin.json', manifest),
    { ...file('skills/sample/scripts/create.py', 'print(1)'), executable: true },
    file('skills/sample/SKILL.md', '---\nname: sample\ndescription: Summarize\n---\nSummarize the report.'),
  ] }, workId)
  const [user] = await database.transaction(tx => tx.rows<{ username: string }>(
    'SELECT username FROM users WHERE user_id = $1', [owner.userId]))
  if (!user) throw new Error('Local plugin owner must have a login username')
  const skillPath = user.username + '/mine/' + id + '/v1'
  await git.ensureInstalled(skillPath, { directories: [], files: [file('SKILL.md', 'Independent skill')] })
  const installed = await service.install(owner, id, { source: 'mine', approval: { commit: draft.commit } }, undefined, workId)
  expect(installed.pluginSkills).toEqual([{ id: 'sample', path: 'skills/sample/SKILL.md' }])
  const target = (source: string) => execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'installed/plugins'],
    { encoding: 'utf8' }).includes('/' + source + '/' + id + '/v1/.codex-plugin/plugin.json')
  const scriptMode = (source: string) => execFileSync('git', ['--git-dir', remote, 'ls-tree', 'installed/plugins',
    user.username + '/' + source + '/' + id + '/v1/skills/sample/scripts/create.py'], { encoding: 'utf8' }).split(' ')[0]
  expect(target('mine')).toBe(true)
  expect(scriptMode('mine')).toBe('100755')
  await service.install(owner, id, { source: 'mine', version: 1 }, project.id, workId)
  await repository.uninstall(owner, id)
  expect(target('mine')).toBe(true)
  await store.projectManagement.remove(owner, project.id)
  expect(await repository.projectInstallations(owner)).toEqual([])
  expect(target('mine')).toBe(false)
  expect(execFileSync('git', ['--git-dir', remote, 'show', 'installed/shared:' + skillPath + '/SKILL.md'],
    { encoding: 'utf8' })).toBe('Independent skill')
  await service.publish(owner, id, { version: 1, requestId: randomUUID(), categoryId: 'office' }, workId)
  await service.install(owner, id, { source: 'market', version: 1 })
  expect(target('official-plugin')).toBe(true)
  expect(scriptMode('official-plugin')).toBe('100755')
  await expect(repository.uninstall(owner, id, undefined, { expectedSource: 'mine', expectedCommit: draft.commit }))
    .rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  let bound = git
  const wired = new SkillInstallSync(database, async tx => {
    await managedMarketSourceInTransaction(tx, 'plugin')
    return bound
  }, 'plugin')
  const enabled = (value: boolean) => database.transaction(tx => tx.run(
    "UPDATE market_sources SET enabled=$1 WHERE source_type='official' AND kind='plugin'", [value]))
  await enabled(false)
  const offline = new ManagedPluginRepository(database, wired)
  await offline.uninstall(owner, id)
  expect(await repository.installations(owner)).toEqual([])
  expect(target('official-plugin')).toBe(true)
  await enabled(true)
  await database.transaction(tx => tx.run("UPDATE package_install_git_operations SET next_attempt_at=now() WHERE status='pending'"))
  expect(await wired.recover()).toEqual({ processed: 1, failed: 0 })
  expect(target('official-plugin')).toBe(false)
  await database.transaction(tx => tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [owner.userId]))
  const refresh = vi.fn(async () => {})
  const api = new SystemSkills(database, new SkillInstallSync(database, git, 'plugin', git, refresh), 'plugin')
  const query = { view: 'market' as const, status: 'all' as const, keyword: '', page: 1, pageSize: 10 }
  const candidate = (await api.list(owner, query)).items[0]!.candidate!
  expect(candidate).toMatchObject({ sourceType: 'official', packageVersion: '1.0.0', pluginSkills: installed.pluginSkills })
  await api.put(owner, { skillCode: id, expectedRevision: null, candidate }, async () => {})
  expect(target('official-plugin')).toBe(true)
  expect(refresh).toHaveBeenCalledTimes(1)
  const current = (await api.list(owner, { ...query, itemIds: [candidate.itemId] })).items[0]!.installed!
  expect(current).toMatchObject(candidate)
  expect(current).not.toHaveProperty('pluginId')
  const system = new SystemSkills(database, wired, 'plugin')
  const files = () => system.files(owner, { revision: current.revision })
  const read = git.read.bind(git)
  vi.spyOn(git, 'read').mockImplementationOnce(async (...args) => {
    const result = await read(...args)
    await enabled(false)
    return result
  }).mockImplementationOnce(async (...args) => {
    const result = await read(...args)
    bound = new ManagedSkillGit({ remote: join(root, 'different.git'), workspaceRoot: join(root, 'other') })
    return result
  })
  await expect(files()).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_DISABLED' })
  await enabled(true)
  await expect(files()).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  bound = git
  expect((await files()).files).toHaveLength(3)
  await api.remove(owner, { skillCode: id, expectedRevision: current.revision })
  expect(target('official-plugin')).toBe(false)
  // Lose repository access after Git accepts the push but before SQL activation.
  const push = git.ensureInstalled.bind(git)
  vi.spyOn(git, 'ensureInstalled').mockImplementationOnce(async (...args) => {
    await push(...args)
    await enabled(false)
  })
  await expect(system.put(owner, { skillCode: id, expectedRevision: null, candidate }, async () => {}))
    .rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(target('official-plugin')).toBe(true)
  expect((await api.list(owner, { ...query, view: 'installed' })).total).toBe(0)
  const pending = () => database.transaction(tx => tx.rows(`SELECT id FROM package_install_git_operations
    WHERE package_kind='plugin' AND scope_type='system' AND status='pending'`))
  expect(await pending()).toHaveLength(1)
  await enabled(true)
  await database.transaction(tx => tx.run("UPDATE package_install_git_operations SET next_attempt_at=now() WHERE status='pending'"))
  expect(await wired.recover()).toEqual({ processed: 1, failed: 0 })
  expect(await pending()).toHaveLength(0)
  expect(target('official-plugin')).toBe(false)
  expect(await database.transaction(tx => tx.rows("SELECT id FROM package_install_git_operations WHERE package_kind='skill'"))).toEqual([])
}, 60_000)

test('system plugins expose a matching public revision without internal metadata and yield to user overrides', async t => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(owner)
  const repository = new ManagedPluginRepository(database)
  const revision = randomUUID()
  const pluginSkills = [{ id: 'report', path: 'skills/report/SKILL.md' }]
  const metadata = { title: 'Report', summary: 'Built in', revision, sourceCode: 'team-plugins', sourceName: 'Team',
    sourceType: 'repository', itemId: '105', version: 2, packageVersion: '1.1.0', commit: 'a'.repeat(40), pathLayout: 'source',
    contentHash: 'b'.repeat(64), packageDigest: 'd'.repeat(64), pluginSkills }
  await database.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
    VALUES ('plugin', $1, 'system', 'system', now(), $2::jsonb)`, [id, JSON.stringify(metadata)]))
  const system = { scope: 'system', source: 'system', skillCode: id, revision }
  expect(await repository.systemInstallations(owner)).toEqual([{
    scope: 'system', source: 'system', installedAt: expect.any(String), skill: { id, name: 'Report', summary: 'Built in' },
    revision, sourceName: 'Team', version: 2, packageVersion: '1.1.0', pluginSkills,
  }])
  expect(await repository.effectiveInstallations(owner)).toEqual({ items: [system] })
  await repository.create(owner, { id, name: 'Override', summary: 'Installed' })
  await repository.createVersion(owner, id, { commit: 'e'.repeat(40), packageVersion: '2', packageDigest: 'f'.repeat(64) })
  await repository.install(owner, id, { source: 'mine', version: 1 })
  expect(await repository.effectiveInstallations(owner)).toMatchObject({ items: [{ scope: 'user', source: 'mine', version: 1 }] })
  await repository.uninstall(owner, id)
  expect(await repository.effectiveInstallations(owner)).toEqual({ items: [system] })
})
