import { execFileSync, type SpawnOptions } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { gitEnvironment } from '../src/modules/managed-skills/git-auth.js'
import { withPublicGit } from '../src/modules/marketplace/github-public-git.js'
import { discoverRepositorySkills } from '../src/modules/marketplace/repository-skill-files.js'

const remote = 'https://github.com/team/catalog.git'
let fixture: string
let commit: string
let onFetch: ((cwd: string) => void) | undefined
const requests: { args: string[]; cwd: string; env: NodeJS.ProcessEnv }[] = []
vi.mock('node:child_process', async importOriginal => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return { ...real, spawn(cmd: string, args: string[], options: SpawnOptions) {
    if (cmd !== 'git' || !(args.includes('fetch') || args.includes('ls-remote'))) return real.spawn(cmd, args, options)
    requests.push({ args, cwd: String(options.cwd), env: options.env! })
    if (!args.includes(remote)) throw new Error('Unexpected Git remote')
    onFetch?.(String(options.cwd))
    // Exercise Git with a local fixture. Only this mock can use the file protocol.
    return real.spawn(cmd, args.map(arg => arg === remote ? fixture : arg),
      { ...options, env: { ...options.env, GIT_ALLOW_PROTOCOL: 'file' } })
  } }
})
const source = { kind: 'skill', sourceCode: 'external', sourceType: 'repository', name: 'Example', enabled: true,
  gitProvider: 'github', repoUrl: 'https://github.com/team/catalog/tree/main/skills', defaultBranch: 'main', sortOrder: 0 } as const
const text = '---\nname: exercise\ndescription: Work\n---\n# Example\nCheck dates.'
const manifest = JSON.stringify({ name: 'demo', version: '1.0.0', skills: './skills/' })
const offline = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }))
function git(...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=fixture',
    '-c', 'user.email=test@example.test', ...args], { cwd: fixture, env: gitEnvironment(), encoding: 'utf8', stdio: 'pipe' }).trim()
}
beforeEach(() => {
  requests.length = 0
  onFetch = undefined
  fixture = mkdtempSync(join(tmpdir(), 'github-fallback-test-'))
  git('init', '-b', 'main')
  mkdirSync(join(fixture, 'skills/exercise'), { recursive: true })
  mkdirSync(join(fixture, 'plugins/demo/.codex-plugin'), { recursive: true })
  writeFileSync(join(fixture, 'skills/exercise/SKILL.md'), text)
  writeFileSync(join(fixture, 'plugins/demo/.codex-plugin/plugin.json'), manifest)
  git('add', '.')
  git('commit', '-m', 'fixture')
  commit = git('rev-parse', 'HEAD')
  vi.stubGlobal('fetch', vi.fn(offline))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(fixture, { recursive: true, force: true })
})

test('timeout falls back to anonymous shallow Git for a branch with a configured prefix and removes its work area', async () => {
  vi.stubEnv('GIT_ASKPASS', 'do-not-inherit')
  const scan = await discoverRepositorySkills(source, '')
  expect(scan).toMatchObject({ commit, errors: [], entries: [{ skillCode: 'exercise', repoPath: 'exercise' }] })
  expect(scan.entries[0]!.files.files[0]!.content).toBe(Buffer.from(text).toString('base64'))
  expect(requests).toHaveLength(1)
  const { args, cwd, env } = requests[0]!
  expect(args).toEqual(expect.arrayContaining(['--depth=1', '--no-recurse-submodules', '--no-tags', remote, 'refs/heads/main',
    'http.followRedirects=false', 'credential.helper=', 'core.hooksPath=/dev/null']))
  expect(env).toMatchObject({ GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https' })
  expect(env.GIT_ASKPASS).toBeUndefined()
  expect(env.GIT_CONFIG_COUNT).toBeUndefined()
  expect(existsSync(cwd)).toBe(false)
})

test('an unchanged public branch needs only a Git ref lookup when the API is unavailable', async () => {
  const scan = await discoverRepositorySkills(source, '', undefined, commit)
  expect(scan).toEqual({ commit, entries: [], unchanged: true })
  expect(requests).toHaveLength(1)
  expect(requests[0]?.args).toEqual(expect.arrayContaining(['ls-remote', remote, 'refs/heads/main']))
  expect(existsSync(requests[0]!.cwd)).toBe(false)
})

test('when the ref changes the fallback fetches the exact commit returned by the lookup', async () => {
  const scan = await discoverRepositorySkills(source, '', undefined, 'f'.repeat(40))
  expect(scan).toMatchObject({ commit, entries: [{ skillCode: 'exercise' }] })
  expect(requests).toHaveLength(2)
  expect(requests[0]?.args).toContain('ls-remote')
  expect(requests[1]?.args).toEqual(expect.arrayContaining(['fetch', commit]))
})

test('rate-limited API can restore the original plugin commit even after the branch moves', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 429 })))
  writeFileSync(join(fixture, 'plugins/demo/.codex-plugin/plugin.json'), '{}')
  git('commit', '-am', 'move')
  const scan = await discoverRepositorySkills({ ...source, kind: 'plugin', repoUrl: 'https://github.com/team/catalog' }, 'plugins', commit, commit)
  expect(scan).toMatchObject({ commit, errors: [], entries: [{ skillCode: 'demo', repoPath: 'plugins/demo' }] })
  expect(requests[0]?.args).toContain(commit)
})

test.each(['connection', 'rate-limit'] as const)('raw file reads can fall back on %s at the already resolved SHA', async reason => {
  const entries = [{ path: 'exercise', type: 'tree', mode: '040000', sha: commit },
    { path: 'exercise/SKILL.md', type: 'blob', mode: '100644', sha: git('rev-parse', 'HEAD:skills/exercise/SKILL.md') }]
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ sha: commit, commit: { tree: { sha: commit } } }))
    .mockResolvedValueOnce(Response.json({ truncated: false, tree: [{ ...entries[0], path: 'skills' }] }))
    .mockResolvedValueOnce(Response.json({ truncated: false, tree: entries }))
  if (reason === 'connection') fetcher.mockImplementationOnce(offline)
  else fetcher.mockResolvedValueOnce(new Response(null, { status: 429 }))
  vi.stubGlobal('fetch', fetcher)
  writeFileSync(join(fixture, 'skills/exercise/SKILL.md'), 'broken')
  git('commit', '-am', 'move branch')
  const scan = await discoverRepositorySkills(source, '')
  expect(scan).toMatchObject({ commit, errors: [], entries: [{ skillCode: 'exercise' }] })
  expect(requests[0]?.args).toContain(commit)
})

test('when Git cannot access the repository, preserve the original rate limit response', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })))
  await expect(discoverRepositorySkills(source, '', 'f'.repeat(40))).rejects.toMatchObject({ status: 503 })
  expect(existsSync(requests[0]!.cwd)).toBe(false)
  const missing = { ...source, repoUrl: 'https://github.com/team/catalog', defaultBranch: 'missing' }
  await expect(discoverRepositorySkills(missing, '', undefined, commit)).rejects.toMatchObject({ status: 503 })
  expect(requests[1]?.args).toContain('ls-remote')
  expect(existsSync(requests[1]!.cwd)).toBe(false)
})

test('Git reads still reject oversize files, unsupported modes and unsafe branch references', async () => {
  writeFileSync(join(fixture, 'skills/exercise/data'), Buffer.alloc(1024 * 1024 + 1))
  git('add', '.')
  git('commit', '-m', 'too large')
  await expect(discoverRepositorySkills(source, '')).rejects.toMatchObject({ status: 422 })
  expect(existsSync(requests[0]!.cwd)).toBe(false)
  git('update-index', '--add', '--cacheinfo', '120000', git('rev-parse', 'HEAD:skills/exercise/SKILL.md'), 'skills/link')
  git('commit', '-m', 'symlink')
  await expect(discoverRepositorySkills(source, '')).rejects.toMatchObject({ status: 422 })
  await expect(discoverRepositorySkills({ ...source, defaultBranch: 'main:refs/heads/evil',
    repoUrl: 'https://github.com/team/catalog' }, '')).rejects.toBeDefined()
  expect(requests).toHaveLength(2)
})

test('ordinary HTTP failures and other hosts never initiate a Git fallback', async () => {
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  await expect(discoverRepositorySkills({ ...source, repoUrl: 'https://git.example.org/team/catalog' }, '')).rejects.toMatchObject({ status: 502 })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
  await expect(discoverRepositorySkills(source, '')).rejects.toMatchObject({ status: 502 })
  expect(requests).toHaveLength(0)
})

test('cancellation terminates a running fetch and removes the temporary repository', async () => {
  const controller = new AbortController()
  onFetch = () => queueMicrotask(() => controller.abort())
  const read = vi.fn()
  await expect(withPublicGit('team/catalog', [], 'main', false, controller.signal, 100, read))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(read).not.toHaveBeenCalled()
  expect(existsSync(requests[0]!.cwd)).toBe(false)
})

test('rejects large pack directories before scanning the tree', async () => {
  onFetch = cwd => {
    const file = join(cwd, 'objects/pack/sparse-test-file')
    writeFileSync(file, '')
    truncateSync(file, 48 * 1024 * 1024 + 1)
  }
  await expect(discoverRepositorySkills(source, '')).rejects.toMatchObject({ status: 422 })
  expect(existsSync(requests[0]!.cwd)).toBe(false)
})

test('the Git reader independently rejects a non-repository target, excessive entries and malformed batch requests', async () => {
  const signal = new AbortController().signal
  for (const repository of ['https://example.test/repo', 'team/..']) {
    await expect(withPublicGit(repository, [], 'main', false, signal, 100, vi.fn())).rejects.toMatchObject({ status: 422 })
  }
  expect(requests).toHaveLength(0)
  for (const limit of [0, 1]) {
    await expect(withPublicGit('team/catalog', [], 'main', false, signal, limit, vi.fn())).rejects.toMatchObject({ status: 422 })
  }
  await withPublicGit('team/catalog', [], 'main', false, signal, 100, async snapshot => {
    const blob = snapshot.entries.find(entry => entry.type === 'blob')!
    await expect(snapshot.read(blob)).rejects.toMatchObject({ status: 502 })
    await expect(snapshot.preload([{ ...blob, sha: 'HEAD\n' }])).rejects.toMatchObject({ status: 422 })
    await expect(snapshot.preload([{ ...blob, size: 0 }])).rejects.toMatchObject({ status: 502 })
  })
})
