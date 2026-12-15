import { createHash } from 'node:crypto'
import { createMarketItemSchema, managedSkillFileBytes, type RepositoryMarketSource } from '@agent-server/protocol'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fetchRepositorySkill, fetchRepositorySkillCode } from '../src/modules/marketplace/repository-skill-files.js'

const source: RepositoryMarketSource = {
  kind: 'skill', sourceType: 'repository', gitProvider: 'gitlab', sourceCode: 'catalog', name: '目录',
  enabled: true, sortOrder: 0, repoUrl: 'https://git.example.org/supply/catalog', defaultBranch: 'main',
}
const item = createMarketItemSchema.parse({
  kind: 'skill', sourceCode: source.sourceCode, title: '展示标题', summary: '说明', repoPath: 'skills/report',
})
const entry = '---\nname: "  ReVIEW-CODe "\ndescription: Review changes\n---\n'
const fetcher = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubGlobal('fetch', fetcher)
  fetcher.mockReset().mockImplementation(async () => new Response(entry))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

test('only fetches the GitLab entry and uses normalized frontmatter instead of the path or title', async () => {
  const sha = 'a'.repeat(40)
  fetcher.mockResolvedValueOnce(Response.json({ commit: { id: sha } }))
  expect(await fetchRepositorySkillCode(source, item)).toBe('review-code')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://git.example.org/api/v4/projects/supply%2Fcatalog/repository/branches/main')
  expect(fetcher).toHaveBeenCalledWith(
    'https://git.example.org/api/v4/projects/supply%2Fcatalog/repository/files/skills%2Freport%2FSKILL.md/raw?ref=' + sha,
    { redirect: 'error', credentials: 'omit', headers: { Accept: 'application/octet-stream' }, signal: expect.any(AbortSignal) },
  )
})

test.each([
  ['github.com', 'https://api.github.com'],
  ['git.example.org', 'https://git.example.org/api/v3'],
])('GitHub raw contents support prefixes, encoded subdirectories and explicit refs on %s', async (host, api) => {
  const github = { ...source, gitProvider: 'github' as const, repoUrl: `https://${host}/team/repo/tree/main/prefix` }
  const target = { ...item, repoPathType: 'file' as const, repoPath: 'some dir/SKILL.md', repoRefType: 'tag' as const, repoRef: 'release/v1' }
  const sha = 'a'.repeat(40)
  fetcher.mockResolvedValueOnce(Response.json({ sha, commit: { tree: { sha } } }))
  expect(await fetchRepositorySkillCode(github, target)).toBe('review-code')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls[0]?.[0]).toBe(api + '/repos/team/repo/commits/tags%2Frelease%2Fv1?per_page=1')
  expect(fetcher).toHaveBeenCalledWith(
    api + '/repos/team/repo/contents/prefix/some%20dir/SKILL.md?ref=' + sha,
    expect.objectContaining({ credentials: 'omit', headers: { Accept: 'application/vnd.github.raw+json' } }),
  )
})

test.each(['gitlab', 'github'] as const)('distinguishes identically named branches and tags on %s', async gitProvider => {
  const repo = { ...source, gitProvider }
  for (const repoRefType of ['branch', 'tag'] as const) {
    const sha = (repoRefType === 'branch' ? 'b' : 'c').repeat(40)
    fetcher.mockResolvedValueOnce(Response.json(gitProvider === 'github' ? { sha, commit: { tree: { sha } } } : { commit: { id: sha } }))
    const target = { ...item, repoRefType, repoRef: 'release/v1' }
    expect(await fetchRepositorySkillCode(repo, target)).toBe('review-code')
    const refPath = gitProvider === 'github'
      ? '/commits/' + (repoRefType === 'branch' ? 'heads' : 'tags') + '%2Frelease%2Fv1?per_page=1'
      : '/repository/' + (repoRefType === 'branch' ? 'branches' : 'tags') + '/release%2Fv1'
    expect(fetcher.mock.calls.at(-2)?.[0]).toContain(refPath)
    expect(fetcher.mock.calls.at(-1)?.[0]).toContain('?ref=' + sha)
  }
  expect(fetcher).toHaveBeenCalledTimes(4)
})

test('supports a repository root file and lowercase commit SHA', async () => {
  await fetchRepositorySkillCode(source, { ...item, repoPathType: 'file', repoPath: 'SKILL.md',
    repoRefType: 'commit', repoRef: 'A'.repeat(40) })
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    'https://git.example.org/api/v4/projects/supply%2Fcatalog/repository/files/SKILL.md/raw?ref=' + 'a'.repeat(40))
})

test('invalid paths, sources and untrusted hosts never make a request', async () => {
  for (const target of [{ ...item, kind: 'plugin' as const }, { ...item, sourceCode: 'other' }, { ...item, repoPath: '../other' },
    { ...item, repoPath: 'README.md', repoPathType: 'file' as const }]) {
    await expect(fetchRepositorySkillCode(source, target)).rejects.toMatchObject({ status: 422 })
  }
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', '')
  await expect(fetchRepositorySkillCode(source, item)).rejects.toMatchObject({ code: 'MARKET_REPOSITORY_HOST_UNTRUSTED' })
  expect(fetcher).not.toHaveBeenCalled()
})

test('applies input size limits, metadata checks and upstream error mapping', async () => {
  fetcher.mockResolvedValueOnce(new Response(entry, { headers: { 'content-length': String(managedSkillFileBytes + 1) } }))
    .mockResolvedValueOnce(new Response('no frontmatter'))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new TypeError('offline'))
  for (const code of ['SKILL_SOURCE_INVALID', 'SKILL_ENTRY_INVALID', 'MARKET_REPOSITORY_RATE_LIMITED',
    'MARKET_REPOSITORY_RATE_LIMITED', 'MARKET_REPOSITORY_UNAVAILABLE', 'MARKET_REPOSITORY_UNAVAILABLE']) {
    await expect(fetchRepositorySkillCode(source, { ...item, repoRefType: 'commit', repoRef: 'a'.repeat(40) })).rejects.toMatchObject({ code })
  }
})

test.each(['gitlab', 'github'] as const)('entry and full snapshot resolve the same tag on %s', async gitProvider => {
  const repo = { ...source, gitProvider }
  const target = { ...item, id: '1', sourceName: repo.name, browseUrl: repo.repoUrl, publishedAt: null,
    repoRef: 'release', repoRefType: 'tag' as const, skillCode: 'review-code' }
  const sha = 'e'.repeat(40)
  const resolve = () => Response.json(gitProvider === 'github' ? { sha, commit: { tree: { sha } } } : { commit: { id: sha } })
  const blob = createHash('sha1').update('blob ' + Buffer.byteLength(entry) + '\0').update(entry).digest('hex')
  fetcher.mockResolvedValueOnce(resolve()).mockResolvedValueOnce(new Response(entry)).mockResolvedValueOnce(resolve())
  if (gitProvider === 'github') {
    for (const path of target.repoPath.split('/')) {
      fetcher.mockResolvedValueOnce(Response.json({ truncated: false, tree: [{ type: 'tree', mode: '040000', path, sha }] }))
    }
    fetcher.mockResolvedValueOnce(Response.json({ truncated: false, tree: [{ type: 'blob', mode: '100644', path: 'SKILL.md', sha: blob }] }))
  } else {
    fetcher.mockResolvedValueOnce(Response.json([{ type: 'blob', mode: '100644', path: target.repoPath + '/SKILL.md', id: blob }]))
  }
  fetcher.mockResolvedValueOnce(new Response(entry))
  expect(await fetchRepositorySkillCode(repo, target)).toBe(target.skillCode)
  const snapshot = await fetchRepositorySkill(repo, target)
  expect(fetcher.mock.calls[0]?.[0]).toEqual(fetcher.mock.calls[2]?.[0])
  expect(snapshot.commit).toBe(sha)
  expect(snapshot.files).toEqual([{ path: 'SKILL.md', content: Buffer.from(entry).toString('base64'), executable: false }])
})

test('rejects invalid snapshot trees before trusting an identically named entry', async () => {
  const target = { ...item, id: '1', sourceName: source.name, browseUrl: source.repoUrl, publishedAt: null,
    repoPath: '', repoRef: 'b'.repeat(40), repoRefType: 'commit' as const, skillCode: 'review-code' }
  const file = { type: 'blob', mode: '100644', path: 'SKILL.md', id: 'c'.repeat(40) }
  for (const entries of [
    [{ ...file, path: 'README.md' }],
    [{ ...file, mode: '120000' }],
    [file, { ...file, path: 'skill.md' }],
    [file, { ...file, path: 'assets/notes' }],
    [file, { ...file, path: 'assets/../notes' }],
    [file, { ...file, path: '.git/config' }],
    [file, { ...file, path: 'a'.repeat(193) }],
    [file, { ...file, path: 'assets/ script' }],
  ]) {
    fetcher.mockResolvedValueOnce(Response.json(entries))
    await expect(fetchRepositorySkill(source, target)).rejects.toMatchObject({ status: 422 })
  }
  fetcher.mockResolvedValueOnce(Response.json([file])).mockResolvedValueOnce(new Response(entry))
  await expect(fetchRepositorySkill(source, target)).rejects.toMatchObject({ code: 'MARKET_REPOSITORY_UNAVAILABLE' })
})
