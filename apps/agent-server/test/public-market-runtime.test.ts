import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, symlink, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi, type TestContext } from 'vitest'
import { createMarketSourceSchema } from '@agent-server/protocol'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { createMarketRuntime, marketStoragePath } from '../src/market-runtime.js'
import { publicGit, validatePublicMarketRoot } from '../src/modules/marketplace/public-git.js'
import { publicError } from '../src/transport/http/boundary.js'
import type { RepositoryDiscovery } from '../src/modules/marketplace/source-sync-plan.js'
import { fixtureGitPath, insertOfficialMarketSources } from './official-market-fixture.js'

async function configureOfficialSkillGit(t: TestContext, db: Database, base: string) {
  t.onTestFinished(() => { vi.unstubAllEnvs() })
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubEnv('PATH', fixtureGitPath(base))
  execFileSync('git', ['init', '--quiet', '--bare', join(base, 'skills.git')])
  await insertOfficialMarketSources(db)
}

const actor = { userId: 'test-owner' }
async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'agent-public-market-'))
  const root = join(base, 'data.market-git')
  const paths = { skill_repo_dir: join(base, 'skills'), plugin_repo_dir: join(base, 'plugins') }
  t.onTestFinished(async () => { await rm(base, { recursive: true, force: true }) })
  return { base, root, paths }
}

function discovery(kind: 'skill' | 'plugin', revision: string): RepositoryDiscovery {
  const commit = revision.repeat(40)
  const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
  const entry = '---\nname: sample\ndescription: Explain.\n---\n\nExplain the summary ' + revision
  const files = kind === 'skill' ? [file('SKILL.md', entry)] : [
    file('.codex-plugin/plugin.json', JSON.stringify({ name: 'sample', version: '1.0.0', skills: './skills/' })),
    file('skills/sample/SKILL.md', entry),
  ]
  return { commit, entries: [{
    skillCode: 'sample', title: 'Sample', repoPath: kind + 's/sample', authorName: null, summary: 'Example',
    upstreamVersion: null, contentHash: revision.repeat(64), files: { directories: [], commit, files },
  }] }
}

for (const kind of ['skill', 'plugin'] as const) test('public ' + kind + ' keeps local snapshots across restarts and routes installations by kind', async t => {
  const { base, root, paths } = await fixture(t)
  const dataDir = join(base, 'data')
  const code = 'public-' + kind
  const discover = vi.fn(async () => discovery(kind, 'a'))
  const start = async () => {
    const database = await openDatabase({ dataDir })
    return { database, ...createMarketRuntime(database, root, paths, discover) }
  }
  let runtime = await start()
  t.onTestFinished(() => runtime.store.close())
  await runtime.store.ensureLocalActor(actor)
  await runtime.database.transaction(tx => tx.run("UPDATE users SET platform_role='admin',username='owner' WHERE user_id=$1", [actor.userId]))
  const { market } = runtime.store
  await market.createSource(actor, createMarketSourceSchema.parse({
    kind, sourceCode: code, gitProvider: 'github', repoUrl: 'https://github.com/example/' + kind + 's',
    defaultBranch: 'main', name: 'Public ' + kind, enabled: false,
  }))
  const run = async () => {
    const sync = runtime.store.market.sourceSync
    const task = await sync.enqueue(actor, code)
    await sync.process(task.id)
    const result = await sync.record(actor, code, task.id)
    expect(result.task).toMatchObject({ status: 'success' })
    return result.details[0]!.marketItemId!
  }
  const id = await run()
  await expect(market.sourceSync.files(actor, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await market.updateSource(actor, code, { enabled: true }, 'allSources')
  await runtime.store.close()
  runtime = await start()
  const { sourceSync, skillInstallations, pluginInstallations } = runtime.store.market
  const installs = kind === 'skill' ? skillInstallations : pluginInstallations
  const snapshot = await sourceSync.files(actor, id, 1)
  expect(snapshot.files).toEqual(discovery(kind, 'a').entries[0]!.files.files)
  expect((await sourceSync.archive(actor, id, 1)).length).toBeGreaterThan(0)
  const remote = join(base, 'skills.git')
  const official = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim()
  const installed = 'installed/shared:owner/public-skill/sample'
  if (kind === 'skill') {
    await expect(installs.install(actor, id)).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_UNCONFIGURED' })
    expect(await installs.list(actor, 'user')).toEqual([])
    await configureOfficialSkillGit(t, runtime.database, base)
  }
  expect(await installs.install(actor, id)).toMatchObject({ version: 1, commit: snapshot.commit })
  if (kind === 'skill') expect(official('show', installed + '/v1/SKILL.md')).toContain('summary a')
  expect(discover).toHaveBeenCalledTimes(1)
  discover.mockResolvedValue(discovery(kind, 'b'))
  expect(await run()).toBe(id)
  expect((await installs.sources(actor, id)).commit).toBe(snapshot.commit)
  expect((await installs.refresh(actor, id)).version).toBe(2)
  if (kind === 'skill') {
    expect(official('ls-tree', '--name-only', installed)).toBe('v2')
    expect(official('show', installed + '/v2/SKILL.md')).toContain('summary b')
  }
  await runtime.store.market.updateSource(actor, code, { enabled: false }, 'allSources')
  expect((await installs.sources(actor, id)).files).toEqual(discovery(kind, 'b').entries[0]!.files.files)
  await installs.uninstall(actor, id)
  expect(await installs.list(actor, 'user')).toEqual([])
  const repo = join(root, kind + 's.git')
  const git = (...args: string[]) => execFileSync('git', ['--git-dir', repo, ...args], { encoding: 'utf8' })
  const local = await publicGit(root, kind, kind === 'plugin' ? paths.plugin_repo_dir : paths.skill_repo_dir)()
  await local.verifyExternalBase(code, snapshot.commit!)
  git('update-ref', '-d', 'refs/heads/external/' + code)
  await expect(local.verifyExternalBase(code, snapshot.commit!)).rejects.toMatchObject({ code: 'MARKET_HISTORY_UNAVAILABLE' })
  expect(git('remote')).toBe('')
  if (kind === 'skill') {
    expect(git('branch', '--list', 'installed/shared')).toBe('')
    expect(official('ls-tree', 'installed/shared')).toBe('')
  } else expect(git('ls-tree', 'installed/plugins')).toBe('')
  expect(git('show', snapshot.commit + ':' + kind + 's/sample/' + snapshot.files[0]!.path)).toBe(
    Buffer.from(snapshot.files[0]!.content, 'base64').toString())
}, 60000)

test('public storage rejects symlinks and non-repositories, and allows parallel first use', async t => {
  const { root, paths, base } = await fixture(t)
  const storage = () => publicGit(root, 'skill', paths.skill_repo_dir)()
  await mkdir(root, { mode: 0o700 })
  const outside = join(base, 'outside')
  await mkdir(outside)
  const repo = join(root, 'skills.git')
  await symlink(outside, repo)
  await expect(storage()).rejects.toThrow()
  expect(await readdir(outside)).toEqual([])
  await rm(repo)
  await mkdir(repo)
  await expect(storage()).rejects.toThrow()
  await rm(repo, { recursive: true })
  await Promise.all([storage(), storage()])
  expect(await readdir(root)).toEqual(['skills.git'])
})

test('public snapshots stay outside served directories even through an alias', async t => {
  const { root, base, paths } = await fixture(t)
  const alias = join(base, 'alias')
  await symlink(base, alias)
  await expect(validatePublicMarketRoot(root, [alias])).rejects.toThrow(/overlap/)
  await validatePublicMarketRoot(root, [paths.plugin_repo_dir])
})

test('SQLite databases with the same service directory isolate local market storage', () => {
  const path = (file: string) => marketStoragePath('/data', { engine: 'sqlite', path: file })
  expect(path('/db/one')).toBe(path('/db/./one'))
  expect(path('/db/one')).not.toBe(path('/db/two'))
  expect(path(':memory:')).not.toBe(path(':memory:'))
  expect(marketStoragePath('/data', { engine: 'pglite' })).toBe('/data.market-git')
})

test('local storage errors explain the recovery action without asking for official credentials', () => {
  expect(publicError('MARKET_HISTORY_UNAVAILABLE', 'req').message).toContain('恢复')
  expect(publicError('MARKET_STORAGE_UNAVAILABLE', 'req').message).toContain('存储')
})
