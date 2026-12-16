import { createHash } from 'node:crypto'
import { type RepositoryMarketSource } from '@agent-server/protocol'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ServiceError } from '../src/service-error.js'
import * as publicGit from '../src/modules/marketplace/github-public-git.js'
import { discoverRepositorySkills } from '../src/modules/marketplace/repository-skill-files.js'

const source: RepositoryMarketSource = {
  kind: 'skill', sourceType: 'repository', gitProvider: 'gitlab', sourceCode: 'catalog', name: '目录',
  enabled: true, sortOrder: 0, repoUrl: 'https://git.example.org/supply/catalog', defaultBranch: 'main',
}
const github = { ...source, gitProvider: 'github' as const, repoUrl: 'https://github.com/team/catalog/tree/main/prefix' }
const commit = 'a'.repeat(40)
const tree = 'b'.repeat(40)
const text = '---\nname: ReView\ndescription: Review changes\nmetadata:\n  author: Team\n  version: 1.0\n---\n# Example'
const sha = (value: string) => createHash('sha1').update('blob ' + Buffer.byteLength(value) + '\0' + value).digest('hex')
const dir = (path: string) => ({ path, id: tree, sha: tree, mode: '040000', type: 'tree' })
const blob = (path: string, value = text, mode = '100644') => ({ path, id: sha(value), sha: sha(value), mode, type: 'blob' })
const fetcher = vi.fn<typeof fetch>()
const respond = (data: unknown, headers?: Record<string, string>) => fetcher.mockResolvedValueOnce(Response.json(data, { headers }))
const raw = (value: string) => fetcher.mockResolvedValueOnce(new Response(value))

beforeEach(() => {
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubGlobal('fetch', fetcher)
  fetcher.mockReset().mockRejectedValue(new Error('Unexpected request'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

test.each([source, github])('$gitProvider compares an eligible branch before reading the tree or package files', async repository => {
  respond(repository.gitProvider === 'github' ? { sha: commit, commit: { tree: { sha: tree } } } : { commit: { id: commit } })
  const result = await discoverRepositorySkills(repository, 'skills', undefined, commit)
  expect(result).toEqual({ commit, entries: [], unchanged: true })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test.each([source, github])('$gitProvider still scans a pinned recovery commit even if it matches the baseline', async repository => {
  if (repository.gitProvider === 'github') {
    respond({ sha: commit, commit: { tree: { sha: tree } } })
    respond({ truncated: false, tree: [dir('prefix')] })
    respond({ truncated: false, tree: [blob('SKILL.md')] })
  } else respond([blob('SKILL.md')])
  raw(text)
  const result = await discoverRepositorySkills(repository, '', commit, commit)
  expect(result).toMatchObject({ commit, entries: [{ skillCode: 'review' }] })
  expect(result.unchanged).toBeUndefined()
})

test('GitLab resolves once, follows validated pagination at the pinned SHA and ignores files outside each skill', async () => {
  respond({ commit: { id: commit } })
  respond([dir('skills/group'), dir('skills/group/entry')], { 'x-next-page': '2', 'x-total': '5' })
  respond([blob('skills/group/entry/SKILL.md'), blob('skills/group/entry/run', 'test', '100755'), blob('skills/README.md')],
    { 'x-next-page': '', 'x-total': '5' })
  raw(text)
  raw('test')
  const result = await discoverRepositorySkills(source, 'skills', undefined, tree)
  expect(result).toMatchObject({ commit, entries: [{ repoPath: 'skills/group/entry', title: 'ReView', skillCode: 'review',
    summary: 'Review changes', authorName: 'Team', upstreamVersion: '1.0', contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    files: { commit, files: [{ path: 'SKILL.md' }, { path: 'run', executable: true }] } }] })
  const base = 'https://git.example.org/api/v4/projects/supply%2Fcatalog/repository'
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([base + '/branches/main',
    ...[1, 2].map(page => base + '/tree?path=skills&ref=' + commit + '&recursive=true&per_page=100&page=' + page),
    base + '/blobs/' + sha(text) + '/raw', base + '/blobs/' + sha('test') + '/raw'])
  for (const [, init] of fetcher.mock.calls) {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
  }
})

test('GitHub resolves the selected subtree and downloads only that commit, including the configured path prefix', async () => {
  respond({ sha: commit, commit: { tree: { sha: tree } } })
  respond({ truncated: false, tree: [dir('prefix')] })
  respond({ truncated: false, tree: [dir('skills')] })
  respond({ truncated: false, tree: [blob('SKILL.md')] })
  raw(text)
  const result = await discoverRepositorySkills(github, 'skills', undefined, tree)
  expect(result.entries[0]?.repoPath).toBe('skills')
  expect(fetcher).toHaveBeenCalledTimes(5)
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://api.github.com/repos/team/catalog/commits/heads%2Fmain?per_page=1')
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe('https://raw.githubusercontent.com/team/catalog/' + commit + '/prefix/skills/SKILL.md')
})

test('public GitHub scans request each unique blob once from pinned, encoded, anonymous raw URLs', async () => {
  respond({ sha: commit, commit: { tree: { sha: tree } } })
  respond({ truncated: false, tree: [dir('prefix')] })
  respond({ truncated: false, tree: [dir('skills')] })
  const name = '中文 #?%'
  const another = text.replace('ReView', 'other')
  respond({ truncated: false, tree: [dir(name), blob(name + '/SKILL.md', another), blob(name + '/shared data', 'data'),
    dir('a'), blob('a/SKILL.md'), blob('a/shared #1', 'data', '100755'), blob('a/shared #2', 'data')] })
  raw(text)
  raw('data')
  raw(another)
  const result = await discoverRepositorySkills(github, 'skills')
  expect(result.entries.map(entry => entry.skillCode)).toEqual(['review', 'other'])
  expect(result.entries[0]?.files.files.slice(1)).toMatchObject([
    { path: 'shared #1', executable: true }, { path: 'shared #2', executable: false },
  ])
  const base = 'https://raw.githubusercontent.com/team/catalog/' + commit + '/prefix/skills/'
  expect(fetcher.mock.calls.slice(4).map(([url]) => url)).toEqual([
    base + 'a/SKILL.md', base + 'a/shared%20%231', base + encodeURIComponent(name) + '/SKILL.md',
  ])
  for (const [, init] of fetcher.mock.calls) {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
  }
})

test.each(['corrupt', 'oversize', 'rate-limited'] as const)('public GitHub rejects a %s raw blob', async reason => {
  const fallback = vi.spyOn(publicGit, 'withPublicGit').mockRejectedValue(new ServiceError('MARKET_REPOSITORY_UNAVAILABLE', 502))
  respond({ sha: commit, commit: { tree: { sha: tree } } })
  respond({ truncated: false, tree: [dir('prefix')] })
  respond({ truncated: false, tree: [blob('SKILL.md')] })
  if (reason === 'rate-limited') fetcher.mockResolvedValueOnce(new Response(null, { status: 429 }))
  else raw(reason === 'corrupt' ? 'invalid' : 'a'.repeat(1024 * 1024 + 1))
  const status = { corrupt: 502, oversize: 422, 'rate-limited': 503 }[reason]
  await expect(discoverRepositorySkills(github, '')).rejects.toMatchObject({ status })
  expect(fallback).toHaveBeenCalledTimes(reason === 'rate-limited' ? 1 : 0)
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe('https://raw.githubusercontent.com/team/catalog/' + commit + '/prefix/SKILL.md')
})

test('GitHub Enterprise blobs remain on the configured host', async () => {
  respond({ sha: commit, commit: { tree: { sha: tree } } })
  respond({ truncated: false, tree: [blob('SKILL.md')] })
  raw(text)
  await discoverRepositorySkills({ ...source, gitProvider: 'github' }, '')
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe('https://git.example.org/api/v3/repos/supply/catalog/git/blobs/' + sha(text))
})

test('reused public blobs count toward the size of every file in a skill', async () => {
  const value = 'x'.repeat(1024 * 1024)
  const shared = blob('shared', value)
  respond({ sha: commit, commit: { tree: { sha: tree } } })
  respond({ truncated: false, tree: [dir('prefix')] })
  respond({ truncated: false, tree: [blob('SKILL.md'), ...Array.from({ length: 8 }, (_, n) => ({ ...shared, path: 'data' + n }))] })
  raw(text)
  raw(value)
  await expect(discoverRepositorySkills(github, '')).rejects.toMatchObject({ status: 422 })
  expect(fetcher).toHaveBeenCalledTimes(5)
})

test('the digest is independent of the commit, path and listing order but includes file modes and bytes', async () => {
  async function digest(ref: string, name: string, mode = '100644', body = 'data') {
    const listing = [dir(name), blob(name + '/SKILL.md'), blob(name + '/run', body, mode)]
    respond(ref === commit ? listing : [...listing].reverse())
    raw(text)
    raw(body)
    return (await discoverRepositorySkills(source, '', ref)).entries[0]!.contentHash
  }
  const original = await digest(commit, 'first')
  expect(await digest(tree, 'moved')).toBe(original)
  expect(await digest(commit, 'first', '100755')).not.toBe(original)
  expect(await digest(commit, 'first', '100644', 'change')).not.toBe(original)
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/branches/'))).toBe(false)
})

test('invalid metadata and nested skill roots are isolated, never folded into the parent package', async () => {
  respond([dir('a'), blob('a/SKILL.md'), dir('a/sub'), blob('a/sub/SKILL.md'), dir('b'), blob('b/SKILL.md', 'not YAML'),
    dir('c'), blob('c/SKILL.md')])
  raw('not YAML')
  raw(text)
  const result = await discoverRepositorySkills(source, '', commit)
  expect(result.entries.map(entry => entry.repoPath)).toEqual(['c'])
  expect(result.errors?.map(error => error.repoPath)).toEqual(['a', 'a/sub', 'b'])
  expect(fetcher).toHaveBeenCalledTimes(3)
})

test.each([
  ['truncated pagination', [dir('skills/a')], { 'x-total': '3', 'x-next-page': '' }],
  ['pagination loop', [dir('skills/a')], { 'x-next-page': '1' }],
  ['duplicate path', [dir('skills/report'), dir('skills/Report')], {}],
  ['path traversal', [blob('skills/../SKILL.md')], {}],
  ['symbolic link', [blob('skills/SKILL.md', text, '120000')], {}],
  ['incomplete hierarchy', [blob('skills/missing/SKILL.md')], {}],
  ['missing root', [], {}],
  ['too many packages', Array.from({ length: 257 }, (_, i) => [dir('skills/' + i), blob('skills/' + i + '/SKILL.md')]).flat(), {}],
] as const)('rejects %s before reading blobs', async (_, list, headers) => {
  respond(list, headers)
  await expect(discoverRepositorySkills(source, 'skills', commit)).rejects.toMatchObject({ status: 422 })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test('GitHub rejects truncation, absent directories and a recovered commit mismatch', async () => {
  for (const truncated of [true, false]) {
    respond({ sha: commit, commit: { tree: { sha: tree } } })
    respond({ truncated, tree: [] })
    await expect(discoverRepositorySkills(github, 'skills', commit)).rejects.toMatchObject({ status: 422 })
  }
  respond({ sha: tree, commit: { tree: { sha: tree } } })
  await expect(discoverRepositorySkills(github, 'skills', commit)).rejects.toMatchObject({ status: 502 })
})

test('does not accept corrupted blobs, network failures or untrusted hosts as an empty source', async () => {
  respond([blob('SKILL.md')])
  raw('changed')
  await expect(discoverRepositorySkills(source, '', commit)).rejects.toMatchObject({ status: 502 })
  fetcher.mockResolvedValueOnce(new Response(null, { status: 429 }))
  await expect(discoverRepositorySkills(source, '')).rejects.toMatchObject({ code: 'MARKET_REPOSITORY_RATE_LIMITED' })
  fetcher.mockClear()
  for (const root of ['..', 'bad//root', '.git']) await expect(discoverRepositorySkills(source, root)).rejects.toMatchObject({ status: 422 })
  await expect(discoverRepositorySkills({ ...source, repoUrl: 'https://untrusted.example/group/skills' }, 'skills'))
    .rejects.toMatchObject({ code: 'MARKET_REPOSITORY_HOST_UNTRUSTED' })
  expect(fetcher).not.toHaveBeenCalled()
})
