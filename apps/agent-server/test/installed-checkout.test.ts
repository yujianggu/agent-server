import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { createMarketRuntime } from '../src/market-runtime.js'
import { createManagedGit } from '../src/modules/managed-skills/runtime.js'
import { fixtureGitPath, insertOfficialMarketSources } from './official-market-fixture.js'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

async function fixture(t: TestContext, kind: 'skill' | 'plugin') {
  const root = await mkdtemp(join(tmpdir(), 'checkout-'))
  const db = await openDatabase({})
  t.onTestFinished(async () => {
    vi.unstubAllEnvs()
    await db.close()
    await rm(root, { recursive: true, force: true })
  })
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubEnv('PATH', fixtureGitPath(root))
  await insertOfficialMarketSources(db)
  const remote = join(root, kind + 's.git')
  git(root, 'init', '--bare', '-q', remote)
  const branch = kind === 'skill' ? 'installed/shared' : 'installed/plugins'
  const paths = { skill_repo_dir: join(root, 'skills'), plugin_repo_dir: join(root, 'plugins') }
  const target = kind === 'skill' ? paths.skill_repo_dir : paths.plugin_repo_dir
  const official = createManagedGit(db, kind, target)
  const sync = async () => (await official()).refreshInstalledCheckout(kind)
  const file = kind === 'skill' ? 'SKILL.md' : '.codex-plugin/plugin.json'
  const install = async (user: string) => (await official()).ensureInstalled(user + '/mine/notes/v1', {
    directories: [], files: [{ path: file, content: Buffer.from(user).toString('base64') }],
  }, kind)
  return { db, paths, root, remote, target, branch, sync, install, file }
}

for (const kind of ['skill', 'plugin'] as const) test('clones and fast-forwards the complete ' + kind + ' installation branch', async t => {
  const { root, db, paths, remote, target, branch, sync, install, file } = await fixture(t, kind)
  await install('alice')
  await install('bob')
  await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  const runtime = createMarketRuntime(db, join(root, 'public'), paths)
  await runtime.refreshInstalledCheckouts()
  const head = git(remote, 'rev-parse', branch)
  expect(git(target, 'rev-parse', 'HEAD')).toBe(head)
  expect(git(target, 'branch', '--show-current')).toBe(branch)
  expect(git(target, 'rev-list', '--count', 'HEAD')).toBe('2')
  for (const user of ['alice', 'bob']) {
    expect(await readFile(join(target, user, 'mine/notes/v1', file), 'utf8')).toBe(user)
  }
  expect(await readFile(join(target, '.git/config'), 'utf8')).not.toMatch(/Authorization|extraHeader|test-bot/i)
  await install('carol')
  await Promise.all([sync(), sync()])
  expect(git(target, 'rev-parse', 'HEAD')).toBe(git(remote, 'rev-parse', branch))
  expect(git(target, 'rev-parse', 'HEAD^')).toBe(head)
  await rename(remote, remote + '.offline')
  await expect(sync()).rejects.toThrow()
  expect(await readFile(join(target, 'carol/mine/notes/v1', file), 'utf8')).toBe('carol')
})

for (const kind of ['skill', 'plugin'] as const) test('protects a pre-existing empty ' + kind + ' directory', async t => {
  const { target, sync, install } = await fixture(t, kind)
  await mkdir(target, { mode: 0o700 })
  const before = await lstat(target)
  await install('alice')
  await expect(sync()).rejects.toThrow()
  expect(await readdir(target)).toEqual([])
  expect((await lstat(target)).ino).toBe(before.ino)
})

test('a missing plugin branch leaves no checkout and a later install can initialize it', async t => {
  const { root, db, install, branch, remote } = await fixture(t, 'plugin')
  const target = join(root, 'new', 'plugins')
  const official = createManagedGit(db, 'plugin', target)
  const sync = async () => (await official()).refreshInstalledCheckout('plugin')
  await expect(sync()).rejects.toThrow()
  await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readdir(join(root, 'new'))).toEqual([])
  await install('alice')
  await Promise.all([sync(), sync()])
  const head = git(remote, 'rev-parse', branch)
  expect(git(target, 'rev-parse', 'HEAD')).toBe(head)
  await install('bob')
  const wrongRemote = await createManagedGit(db, 'skill', target)()
  await expect(wrongRemote.refreshInstalledCheckout('plugin')).rejects.toThrow()
  await expect((await official()).refreshInstalledCheckout('skill')).rejects.toThrow()
  expect(git(target, 'rev-parse', 'HEAD')).toBe(head)
  await sync()
  expect(git(target, 'rev-parse', 'HEAD^')).toBe(head)
})

test('plugin updates preserve ignored local files and refuse remote history rewinds', async t => {
  const { target, branch, remote, sync, install } = await fixture(t, 'plugin')
  await install('alice')
  await sync()
  const first = git(target, 'rev-parse', 'HEAD')
  await install('bob')
  await mkdir(join(target, '.git/info'), { recursive: true })
  await writeFile(join(target, '.git/info/exclude'), '.local-cache\n')
  const local = join(target, '.local-cache')
  await writeFile(local, 'keep')
  await expect(sync()).rejects.toThrow()
  expect(await readFile(local, 'utf8')).toBe('keep')
  expect(git(target, 'rev-parse', 'HEAD')).toBe(first)
  await rm(local)
  await sync()
  const latest = git(target, 'rev-parse', 'HEAD')
  expect(latest).not.toBe(first)
  git(remote, 'update-ref', 'refs/heads/' + branch, first)
  await expect(sync()).rejects.toThrow()
  expect(git(target, 'rev-parse', 'HEAD')).toBe(latest)
})

test('never clears unrelated files, follows a redirected checkout, or overwrites local edits', async t => {
  const { target, root, sync, install, file } = await fixture(t, 'skill')
  await install('alice')
  await mkdir(target, { recursive: true, mode: 0o700 })
  await writeFile(join(target, 'keep'), 'unrelated')
  await expect(sync()).rejects.toThrow()
  expect(await readFile(join(target, 'keep'), 'utf8')).toBe('unrelated')
  await rename(target, join(root, 'old'))
  await symlink(join(root, 'old'), target)
  await expect(sync()).rejects.toThrow()
  await rm(target)
  await sync()
  const path = join(target, 'alice/mine/notes/v1', file)
  await writeFile(path, 'edited')
  await install('bob')
  await expect(sync()).rejects.toThrow()
  expect(await readFile(path, 'utf8')).toBe('edited')
  expect(git(target, 'rev-list', '--count', 'HEAD')).toBe('1')
})

test('refuses unmarked clones, local Git configuration changes and a tag in place of a branch', async t => {
  const { target, branch, remote, sync, install } = await fixture(t, 'skill')
  await install('alice')
  git(remote, 'tag', branch, 'refs/heads/' + branch)
  git(remote, 'update-ref', '-d', 'refs/heads/' + branch)
  await expect(sync()).rejects.toThrow()
  git(remote, 'update-ref', 'refs/heads/' + branch, 'refs/tags/' + branch)
  git(remote, 'tag', '-d', branch)
  await sync()
  git(target, 'config', 'core.fileMode', 'false')
  await expect(sync()).rejects.toThrow()
  git(target, 'config', 'core.fileMode', 'true')
  await rm(join(target, '.git', 'agent-server-checkout'))
  await expect(sync()).rejects.toThrow()
  expect(git(target, 'branch', '--show-current')).toBe(branch)
})
