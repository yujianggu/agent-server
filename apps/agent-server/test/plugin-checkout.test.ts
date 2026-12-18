import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ensurePersonalProject } from '../src/adapters/persistence/personal-project.js'
import { withAuditUser } from '../src/audit-actor.js'
import { createMarketRuntime } from '../src/market-runtime.js'
import { createPluginCheckout } from '../src/modules/managed-plugins/plugin-checkout.js'
import { PluginChangeResolver } from '../src/modules/managed-plugins/plugin-change-resolver.js'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'
import { readCheckoutGit } from '../src/modules/managed-skills/installed-checkout.js'
import { currentResourceToken, markResourceChange, markSystemResourceChange } from '../src/modules/managed-skills/resource-changes.js'
import { createManagedGit } from '../src/modules/managed-skills/runtime.js'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'
import { fixtureGitPath, insertOfficialMarketSources } from './official-market-fixture.js'

const actor = { userId: 'owner' }
const project = { ...actor, projectId: '9007199254740993', projectKind: 'project' as const }
const tokens = { user: null, system: null }
const code = 'report-kit'
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
const snapshot = {
  directories: ['.codex-plugin', 'assets', 'skills', 'skills/sample', 'skills/sample/scripts'],
  files: [
    file('.codex-plugin/plugin.json', JSON.stringify({ name: code, version: '1.0.0', skills: './skills/' })),
    { ...file('skills/sample/scripts/create.py', 'print(1)'), executable: true },
    file('skills/sample/SKILL.md', '---\nname: sample\ndescription: Summarize\n---\nSummarize the report.'),
  ],
}

test('a damaged checkout never discovers the parent repository', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'plugin-parent-'))
  t.onTestFinished(() => rm(parent, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', parent])
  const nested = join(parent, 'plugins')
  await mkdir(join(nested, '.git'), { recursive: true })
  await expect(readCheckoutGit(nested, ['rev-parse', '--show-toplevel'])).rejects.toThrow()
})

async function fixture(t: TestContext, sqlite = false) {
  const base = await mkdtemp(join(tmpdir(), 'plugin-checkout-'))
  const root = join(base, 'checkout')
  const database = await openDatabase(sqlite ? { databaseUrl: 'sqlite::memory:' } : {})
  t.onTestFinished(async () => {
    vi.unstubAllEnvs()
    await database.close()
    await rm(base, { recursive: true, force: true })
  })
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubEnv('PATH', fixtureGitPath(base))
  await insertOfficialMarketSources(database)
  await new Store(database).ensureLocalActor(actor)
  const { packageDigest, packageVersion, pluginSkills } = validateManagedPlugin(code, snapshot, true)
  const data = { packageDigest, packageVersion, pluginSkills, contentHash: sourceHash(snapshot), title: 'Report', summary: 'Example' }
  const system = { ...data, revision: randomUUID(), sourceCode: 'official-plugin', sourceName: 'Official', sourceType: 'official',
    itemId: '25', pluginId: '123', pathLayout: 'source', version: 1, commit: 'c'.repeat(40) }
  const projectId = await withAuditUser(actor.userId, () => database.transaction(async tx => {
    await tx.run("UPDATE users SET username='alice' WHERE user_id=$1", [actor.userId])
    await tx.run("INSERT INTO projects (id, name, owner_user_id) VALUES (9007199254740993, 'Reports', $1)", [actor.userId])
    await tx.run(`INSERT INTO managed_packages (package_kind, id, package_code, name, summary)
      VALUES ('plugin', 123, 'report-kit', 'New draft', 'Example')`)
    await tx.run(`INSERT INTO managed_package_versions (package_kind, package_id, version_number, draft_commit, name,
        summary, confirmed_by, confirmed_at, package_version, package_digest, plugin_skills)
      VALUES ('plugin', 123, 2, $1, 'Report', 'Example', $2, now(), $3, $4, $5::jsonb)`,
    ['a'.repeat(40), actor.userId, packageVersion, packageDigest, JSON.stringify(pluginSkills)])
    await tx.run(`INSERT INTO managed_package_installations (package_kind, scope_type, user_id, package_id, package_code,
        version_number, source, source_commit, installed_at)
      VALUES ('plugin', 'user', $1, 123, 'report-kit', 2, 'mine', $2, now())`, [actor.userId, 'a'.repeat(40)])
    await tx.run(`INSERT INTO managed_package_installations
        (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
      VALUES ('plugin', 'report-kit', 'system', 'system', now(), $1::jsonb)`, [JSON.stringify(system)])
    await tx.run(`INSERT INTO managed_package_installations
        (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
      VALUES ('plugin', 'legacy-display', 'system', 'system', now(), $1::jsonb)`, [JSON.stringify({ title: 'Old', summary: 'Legacy' })])
    await tx.run(`INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch, enabled)
      VALUES ('reports', 'plugin', 'Reports', 'github', 'https://github.com/example/reports', 'main', false)`)
    await tx.run(`INSERT INTO market_items (id, source_code, kind, plugin_code, title, summary, tags, repo_path, status, published_at)
      VALUES (321, 'reports', 'plugin', 'report-kit', 'Report', 'Example', $1, 'tools', 'unlisted', now())`, [[]])
    await tx.run(`INSERT INTO managed_package_installations (package_kind, scope_type, project_id, repository_item_id,
        package_code, version_number, source, source_commit, installed_at, installation_metadata)
      VALUES ('plugin', 'project', 9007199254740993, 321, 'report-kit', 3, 'repository', $1, now(), $2::jsonb)`,
    ['b'.repeat(40), JSON.stringify({ ...data, sourceName: 'Reports', sourceCode: 'reports' })])
    return ensurePersonalProject(tx, actor)
  }))
  const personal = { ...actor, projectKind: 'personal' as const, projectId }
  execFileSync('git', ['init', '--bare', '-q', join(base, 'plugins.git')])
  const git = await createManagedGit(database, 'plugin', root)()
  const source = createPluginCheckout(database, root)
  return { database, personal, root, source, git, system }
}

test('queries the active account and project pins, independent system pins and both plugin change tokens', async t => {
  const { personal, database, source, system } = await fixture(t)
  const mine = await source.query(personal, tokens)
  expect(mine.project).toMatchObject([{ scope: 'user', path: 'alice/mine/report-kit/v2', workId: '123',
    packageVersion: '1.0.0', packageDigest: system.packageDigest, pluginSkills: system.pluginSkills }])
  expect(mine.system).toMatchObject([{ scope: 'system', path: '_system/official-plugin/report-kit/v1', revision: system.revision }])
  const scoped = await source.query(project, tokens)
  expect(scoped.project).toMatchObject([{ scope: 'project', source: 'repository', marketItemId: '321',
    path: 'alice/reports/report-kit/v3', commit: 'b'.repeat(40), contentHash: system.contentHash }])
  const signal = new AbortController().signal
  const changed = { code: 'PLUGIN_SELECTION_CHANGED' }
  await expect(source.verify(project, mine.project, signal)).rejects.toMatchObject(changed)
  await expect(source.verify(personal, [...mine.project, ...mine.project], signal)).rejects.toMatchObject(changed)
  await expect(source.verify(personal, [{ ...mine.project[0]!, path: '../spoofed' }], signal)).rejects.toMatchObject(changed)
  await expect(source.query(project, { ...tokens, system: 'stale' })).rejects.toMatchObject(changed)
  await expect(source.query(project, { ...tokens, user: 'stale' })).rejects.toMatchObject(changed)
  await expect(source.query({ ...project, projectKind: 'personal' }, tokens)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(source.query({ ...project, userId: 'other' }, tokens)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await database.transaction(tx => tx.run("UPDATE users SET active=false WHERE user_id=$1", [actor.userId]))
  await expect(source.verify(personal, mine.project, signal)).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('an interrupted fetch can fast-forward before confirmation, but an ahead local branch cannot', async t => {
  const { personal, source, database, git, root } = await fixture(t, isBuiltin('node:sqlite'))
  const plans = await source.query(personal, tokens)
  for (const pin of [...plans.project, ...plans.system]) await git.ensureInstalled(pin.path, snapshot, 'plugin')
  await git.refreshInstalledCheckout('plugin')
  const signal = new AbortController().signal
  const refresh = vi.fn(async () => git.refreshInstalledCheckout('plugin', signal))
  const repair = vi.fn(async () => {})
  const resolver = new PluginChangeResolver(database, root, source, refresh, repair)
  const inspect = () => resolver.inspect(personal, tokens, signal)
  const run = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  const tracking = 'refs/remotes/origin/installed/plugins'
  const prior = run('rev-parse', 'HEAD')
  await git.ensureInstalled('_system/official-plugin/report-kit/v3', snapshot, 'plugin')
  run('fetch', '--quiet', join(root, '..', 'plugins.git'), 'refs/heads/installed/plugins:' + tracking)
  const latest = run('rev-parse', tracking)
  expect(latest).not.toBe(prior)
  await inspect()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(run('rev-parse', 'HEAD')).toBe(latest)
  const inventory = join(root, '.git/agent-server-plugins/system/installed.json')
  expect(JSON.parse(await readFile(inventory, 'utf8'))).toEqual(plans.system)
  run('update-ref', tracking, prior)
  await writeFile(inventory, '[')
  await expect(inspect()).rejects.toThrow()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(repair).not.toHaveBeenCalled()
  expect(await readFile(inventory, 'utf8')).toBe('[')
  run('update-ref', tracking, latest)
  await inspect()
  expect(JSON.parse(await readFile(inventory, 'utf8'))).toEqual(plans.system)

  // A removal can leave no pins for the regular per-plugin retry loop.
  const system = await database.transaction(async tx => {
    await tx.run("DELETE FROM managed_package_installations WHERE package_kind='plugin'")
    await markSystemResourceChange(tx, 'plugin')
    return currentResourceToken(tx, '_system', 'plugin')
  })
  await git.ensureInstalled('_system/official-plugin/report-kit/v4', snapshot, 'plugin')
  run('fetch', '--quiet', join(root, '..', 'plugins.git'), 'refs/heads/installed/plugins:' + tracking)
  await resolver.inspect(personal, { user: null, system }, signal)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(run('rev-parse', 'HEAD')).toBe(run('rev-parse', tracking))
  expect(await readFile(inventory, 'utf8')).toBe('[]')
  expect(await readFile(join(root, '.git/agent-server-plugins/system/.change-token'), 'utf8')).toBe(system)
}, 60_000)

test('verifies actual files, Git file modes, installed digests and the managed repository binding per plugin', async t => {
  const { root, source, git, database, personal } = await fixture(t, isBuiltin('node:sqlite'))
  const plans = await source.query(project, tokens)
  const mine = (await source.query(personal, tokens)).project[0]!
  const [external, builtin] = [plans.project[0]!, plans.system[0]!]
  const signal = new AbortController().signal
  const verify = async () => (await source.verify(project, [external, builtin], signal)).failures
  const bound = () => source.bound!(project, signal)
  await expect(bound()).resolves.toBe(false)
  expect((await verify()).get(external)).toBe('PLUGIN_SOURCE_UNAVAILABLE')
  await git.ensureInstalled(external.path, snapshot, 'plugin')
  await git.ensureInstalled(builtin.path, snapshot, 'plugin')
  await git.refreshInstalledCheckout('plugin')
  await expect(bound()).resolves.toBe(true)
  expect(await verify()).toEqual(new Map())
  expect((await source.verify(personal, [mine], signal)).failures.get(mine)).toBe('PLUGIN_SOURCE_UNAVAILABLE')
  await git.ensureInstalled(mine.path, snapshot, 'plugin')
  await git.refreshInstalledCheckout('plugin')
  expect((await source.verify(personal, [mine], signal)).failures.size).toBe(0)
  await database.transaction(tx => tx.run("UPDATE managed_package_versions SET package_digest=$1 WHERE package_kind='plugin'",
    ['0'.repeat(64)]))
  const changed = (await source.query(personal, tokens)).project
  expect((await source.verify(personal, changed, signal)).failures.get(changed[0]!)).toBe('PLUGIN_SOURCE_INVALID')
  await expect(source.verify(project, [builtin], AbortSignal.abort())).rejects.toThrow()
  const script = join(root, external.path, 'skills/sample/scripts/create.py')
  const invalid = new Map([[external, 'PLUGIN_SOURCE_INVALID']])
  await chmod(script, 0o644)
  await expect(bound()).resolves.toBe(true)
  expect(await verify()).toEqual(invalid)
  await chmod(script, 0o755)
  await writeFile(script, 'print(2)')
  expect(await verify()).toEqual(invalid)
  await writeFile(script, 'print(1)')
  await writeFile(script + '.bak', '')
  expect(await verify()).toEqual(invalid)
  await rm(script + '.bak')
  const directory = join(root, 'alice')
  await rename(directory, directory + '-real')
  await symlink(directory + '-real', directory)
  expect(await verify()).toEqual(invalid)
  await rm(directory)
  await rename(directory + '-real', directory)
  await database.transaction(tx => tx.run(`UPDATE managed_package_installations SET installation_metadata=$1::jsonb
    WHERE package_kind='plugin' AND scope_type='project'`, [JSON.stringify({
    ...external, contentHash: '0'.repeat(64),
  })]))
  const updated = (await source.query(project, tokens)).project
  expect((await source.verify(project, updated, signal)).failures.get(updated[0]!)).toBe('PLUGIN_SOURCE_INVALID')
  await writeFile(join(root, '.git/commondir'), '.')
  await expect(bound()).rejects.toThrow()
  expect((await source.verify(project, [builtin], signal)).failures.size).toBe(1)
  await expect(git.refreshInstalledCheckout('plugin')).rejects.toThrow()
  await rm(join(root, '.git/commondir'))
  const refs = join(root, '.git/refs')
  await rename(refs, refs + '-real')
  await symlink(refs + '-real', refs)
  expect((await source.verify(project, [builtin], signal)).failures.size).toBe(1)
  await rm(refs)
  await rename(refs + '-real', refs)
  expect((await source.verify(project, [builtin], signal)).failures.size).toBe(0)
  execFileSync('git', ['-C', root, 'symbolic-ref', 'HEAD', 'refs/heads/installed/shared'])
  await expect(bound()).rejects.toThrow()
  execFileSync('git', ['-C', root, 'symbolic-ref', 'HEAD', 'refs/heads/installed/plugins'])
  await expect(bound()).resolves.toBe(true)
  await database.transaction(tx => tx.run(`UPDATE market_sources SET repo_url='https://git.example.org/fixtures/other'
    WHERE source_code='official-plugin'`))
  await expect(bound()).rejects.toThrow()
  expect((await source.verify(project, [builtin], signal)).failures.size).toBe(1)
}, 60_000)

test('an unfetched removal refreshes the checkout even if every remaining pin verifies, including the last removal', async t => {
  const { personal, source, database, git, root } = await fixture(t, isBuiltin('node:sqlite'))
  const plans = await source.query(personal, tokens)
  for (const pin of [...plans.project, ...plans.system]) await git.ensureInstalled(pin.path, snapshot, 'plugin')
  await git.refreshInstalledCheckout('plugin')
  const signal = new AbortController().signal
  const refresh = vi.fn(async () => git.refreshInstalledCheckout('plugin', signal))
  const repair = vi.fn(async () => {})
  const inspect = (selected: { user: string | null; system: string | null }) =>
    new PluginChangeResolver(database, root, source, refresh, repair).inspect(personal, selected, signal)
  await inspect(tokens)
  expect(refresh).not.toHaveBeenCalled()
  for (const [index, pin] of [plans.system[0]!, plans.project[0]!].entries()) {
    const latest = await database.transaction(async tx => {
      await tx.run("DELETE FROM managed_package_installations WHERE package_kind='plugin' AND scope_type=$1", [pin.scope])
      if (pin.scope === 'system') await markSystemResourceChange(tx, 'plugin')
      else await markResourceChange(tx, actor.userId, 'plugin')
      return { user: await currentResourceToken(tx, actor.userId, 'plugin'), system: await currentResourceToken(tx, '_system', 'plugin') }
    })
    await git.removeInstalled(pin.path, snapshot, 'plugin')
    const manifest = join(root, pin.path, '.codex-plugin/plugin.json')
    expect(await readFile(manifest, 'utf8')).toContain('report-kit')
    await inspect(latest)
    await expect(readFile(manifest)).rejects.toMatchObject({ code: 'ENOENT' })
    await inspect(latest)
    expect(refresh).toHaveBeenCalledTimes(index + 1)
    expect(repair).not.toHaveBeenCalled()
  }
}, 60_000)

test('failed background refresh after an acknowledged removal is retried even with unchanged tokens', async t => {
  const { personal, source, database, git, root } = await fixture(t, isBuiltin('node:sqlite'))
  const plans = await source.query(personal, tokens)
  for (const pin of [...plans.project, ...plans.system]) await git.ensureInstalled(pin.path, snapshot, 'plugin')
  await git.refreshInstalledCheckout('plugin')
  const runtime = createMarketRuntime(database, join(root, '..', 'public'),
    { skill_repo_dir: join(root, '..', 'skills'), plugin_repo_dir: root })
  t.onTestFinished(() => runtime.stopInstalledCheckouts())
  const signal = new AbortController().signal
  await runtime.managedPlugins.pluginChanges.inspect(personal, tokens, signal)
  const system = await database.transaction(async tx => {
    await tx.run("DELETE FROM managed_package_installations WHERE package_kind='plugin' AND scope_type='system'")
    await markSystemResourceChange(tx, 'plugin')
    return currentResourceToken(tx, '_system', 'plugin')
  })
  const selected = { user: null, system }
  await runtime.managedPlugins.pluginChanges.inspect(personal, selected, signal)
  expect(await readFile(join(root, '.git/agent-server-plugins/system/.change-token'), 'utf8')).toBe(system)
  const pin = plans.system[0]!
  await git.removeInstalled(pin.path, snapshot, 'plugin')
  const remote = join(root, '..', 'plugins.git')
  await rename(remote, remote + '.offline')
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  t.onTestFinished(() => clock.mockRestore())
  await runtime.refreshInstalledCheckouts()
  await rename(remote + '.offline', remote)
  const refresh = vi.fn(async () => git.refreshInstalledCheckout('plugin', signal))
  const repair = vi.fn(async () => {})
  const inspect = () => new PluginChangeResolver(database, root, source, refresh, repair).inspect(personal, selected, signal)
  clock.mockReturnValue(start + 29_999)
  await expect(inspect()).rejects.toThrow()
  expect(refresh).not.toHaveBeenCalled()
  clock.mockReturnValue(start + 30_000)
  await inspect()
  await expect(readFile(join(root, pin.path, '.codex-plugin/plugin.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  await inspect()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(repair).not.toHaveBeenCalled()
}, 60_000)
