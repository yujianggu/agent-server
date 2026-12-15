import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { createManagedPluginService } from '../src/modules/managed-plugins/service.js'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'

const owner = { userId: 'plugin-owner' }
const id = 'report-kit'
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
const approval = (commit: string) => ({ commit, scenario: 'Review records', result: 'Reviewed' })

test('system plugins are read-only fallback entries, independent from system skills', async t => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(owner)
  await database.transaction(tx => tx.run(`INSERT INTO managed_plugin_installations
    (plugin_code, scope_type, source, installed_at, installation_metadata)
    VALUES ($1, 'system', 'system', now(), $2::jsonb)`, [id, JSON.stringify({ title: 'Report', summary: 'Built in' })]))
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
    file('skills/sample/SKILL.md', '---\nname: sample\ndescription: Summarize\n---\nSummarize the report.'),
  ] }, workId)
  const [user] = await database.transaction(tx => tx.rows<{ username: string }>(
    'SELECT username FROM users WHERE user_id = $1', [owner.userId]))
  if (!user) throw new Error('Local plugin owner must have a login username')
  const skillPath = user.username + '/mine/' + id + '/v1'
  await git.ensureInstalled(skillPath, { directories: [], files: [file('SKILL.md', 'Independent skill')] })
  const installed = await service.install(owner, id, { source: 'mine', approval: approval(draft.commit) }, undefined, workId)
  expect(installed.pluginSkills).toEqual([{ id: 'sample', path: 'skills/sample/SKILL.md' }])
  const target = (source: string) => execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'installed/plugins'],
    { encoding: 'utf8' }).includes('/' + source + '/' + id + '/v1/.codex-plugin/plugin.json')
  expect(target('mine')).toBe(true)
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
  await expect(repository.uninstall(owner, id, undefined, { expectedSource: 'mine', expectedCommit: draft.commit }))
    .rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  await repository.uninstall(owner, id)
  expect(target('official-plugin')).toBe(false)
  expect(await database.transaction(tx => tx.rows('SELECT id FROM skill_install_git_operations'))).toEqual([])
}, 60_000)
