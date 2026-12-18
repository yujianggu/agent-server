import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { createManagedGit, managedRemoteUrl, testMarketConnection } from '../src/modules/managed-skills/runtime.js'
import { fixtureGitPath, insertOfficialMarketSources } from './official-market-fixture.js'

afterEach(() => vi.unstubAllEnvs())

test('only HTTPS repository roots on trusted hosts are used as official remotes', () => {
  const gitlab = { gitProvider: 'gitlab' as const, repoUrl: 'https://git.example.org/group/sub/repo.git/' }
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', '')
  expect(() => managedRemoteUrl(gitlab)).toThrow('MARKET_REPOSITORY_HOST_UNTRUSTED')
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', ' git.example.org ')
  expect(managedRemoteUrl(gitlab)).toBe('https://git.example.org/group/sub/repo.git')
  expect(managedRemoteUrl({ gitProvider: 'github', repoUrl: 'https://github.com/org/repo' })).toBe('https://github.com/org/repo.git')
  for (const repoUrl of ['file:///tmp/repo', '/tmp/repo', 'https://git.example.org/org/repo?x=1',
    'https://git.example.org/group/../repo', 'https://user@git.example.org/group/repo']) {
    expect(() => managedRemoteUrl({ ...gitlab, repoUrl })).toThrow()
  }
  expect(() => managedRemoteUrl({ gitProvider: 'github', repoUrl: 'https://github.com/org/repo/tree/main/docs' })).toThrow()
})

test('official Git configuration is live, separates package kinds and never falls back to local storage', async t => {
  const db = await openDatabase({})
  const root = await mkdtemp(join(tmpdir(), 'official-git-'))
  t.onTestFinished(async () => { await db.close(); await rm(root, { recursive: true, force: true }) })
  const skill = createManagedGit(db, 'skill', join(root, 'workspace'))
  const plugin = createManagedGit(db, 'plugin', join(root, 'workspace'))
  await expect(skill()).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_UNCONFIGURED' })
  expect(await readdir(root)).toEqual([])
  await insertOfficialMarketSources(db)
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubEnv('PATH', fixtureGitPath(root))
  for (const name of ['skills', 'plugins', 'public']) {
    execFileSync('git', ['init', '--quiet', '--bare', join(root, name + '.git')])
  }
  const binding = { sourceType: 'repository' as const, check: 'read' as const, gitProvider: 'gitlab' as const, repoUrl: 'https://git.example.org/fixtures/public' }
  await expect(testMarketConnection(binding)).resolves.toEqual({ reachable: true })
  await expect(testMarketConnection({ ...binding, repoUrl: binding.repoUrl + '-missing' }))
    .rejects.toMatchObject({ code: 'MARKET_GIT_UNAVAILABLE' })
  const path = 'skills/author/test-skill'
  const files = { directories: [], files: [{ path: 'SKILL.md', content: 'dGVzdA==' }] }
  await writeFile(join(root, 'public-access'), '')
  await expect((await skill()).write('draft/shared', path, null, files, 'save'))
    .rejects.toMatchObject({ code: 'MARKET_GIT_PUBLIC_REPOSITORY' })
  expect((await (await skill()).read('draft/shared', path)).commit).toBeNull()
  await rm(join(root, 'public-access'))
  const saved = await (await skill()).write('draft/shared', path, null, files, 'save')
  expect((await (await plugin()).read('draft/shared', path)).commit).toBeNull()
  const toggle = (enabled: boolean) => db.transaction(tx =>
    tx.run("UPDATE market_sources SET enabled=$1 WHERE kind='skill'", [enabled]))
  await toggle(false)
  await expect(skill()).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_DISABLED' })
  await toggle(true)
  expect(await (await skill()).read('draft/shared', path)).toEqual(saved)
  await expect(readdir(join(root, 'workspace'))).rejects.toMatchObject({ code: 'ENOENT' })
})
