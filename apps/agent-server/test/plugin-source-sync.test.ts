import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isBuiltin } from 'node:module'
import { afterEach, expect, test, vi } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, type RepositoryMarketSource } from '@agent-server/protocol'
import { discoverRepositorySkills, fetchRepositorySkillCode } from '../src/modules/marketplace/repository-skill-files.js'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MarketSourceSync } from '../src/adapters/persistence/market-sync.js'

const source: RepositoryMarketSource = {
  kind: 'plugin', sourceType: 'repository', gitProvider: 'gitlab', sourceCode: 'tools', name: 'Tools',
  enabled: true, sortOrder: 0, repoUrl: 'https://gitlab.com/demo/catalog', defaultBranch: 'main',
}
const commit = 'a'.repeat(40)
const manifest = '.codex-plugin/plugin.json'
const app = JSON.stringify({ name: 'tool', version: '0.2.3', apps: './.app.json', author: { name: 'Team' },
  interface: { displayName: 'Tool', shortDescription: 'Useful' } })
const markdown = '---\nname: review\ndescription: review\n---\n# Review'
const bundle = { [manifest]: app, '.app.json': '{}', 'skills/review/SKILL.md': markdown, ['fixtures/a/' + manifest]: app }
const prefix = (path: string) => Object.fromEntries(Object.entries(bundle).map(([name, text]) => [path + name, text]))

function mockTree(files: Record<string, string>) {
  const dirs = new Set<string>()
  const data = new Map<string, string>()
  const blobs = Object.entries(files).map(([path, body]) => {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
    const id = createHash('sha1').update('blob ' + Buffer.byteLength(body) + '\0' + body).digest('hex')
    data.set(id, body)
    return { path, id, type: 'blob', mode: '100644' }
  })
  const tree = [...[...dirs].map(path => ({ path, id: commit, type: 'tree', mode: '040000' })), ...blobs]
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes('/tree?')) return Response.json(tree)
    if (url.includes('/branches/')) return Response.json({ commit: { id: commit } })
    const hash = url.split('/').at(-2)!
    if (!data.has(hash)) throw new Error('unexpected request')
    return new Response(data.get(hash))
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
afterEach(() => vi.unstubAllGlobals())

test('recognizes outermost plugin packages, keeps nested fixtures, ignores contained skills in skill scans', async () => {
  const fetcher = mockTree({ ...prefix('suite/'), 'single/SKILL.md': markdown })
  const { entries } = await discoverRepositorySkills(source, '', commit)
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ skillCode: 'tool', title: 'Tool', summary: 'Useful', authorName: 'Team',
    upstreamVersion: '0.2.3', repoPath: 'suite', compatibility: expect.any(String) })
  expect(entries[0]!.files.files).toHaveLength(4)
  fetcher.mockClear()
  const skills = await discoverRepositorySkills({ ...source, kind: 'skill' }, '', commit)
  expect(skills.entries.map(e => e.repoPath)).toEqual(['single'])
  expect(fetcher).toHaveBeenCalledTimes(2)
})

test('keeps zero-skill packages and identifies malformed manifests separately, independent of directory names', async () => {
  mockTree({ ['a/' + manifest]: app, 'a/.app.json': '{}', ['broken/' + manifest]: '{' })
  const result = await discoverRepositorySkills(source, '', commit)
  expect(result.entries).toHaveLength(1)
  expect(result.entries[0]).toMatchObject({ skillCode: 'tool', compatibility: expect.any(String) })
  expect(result.errors).toMatchObject([{ repoPath: 'broken', errorCode: 'PLUGIN_PACKAGE_INVALID' }])
  mockTree({ [manifest]: app, '.app.json': '{}' })
  const root = await discoverRepositorySkills(source, '', commit)
  expect(root.entries[0]?.repoPath).toBe('')
  expect(root.entries[0]?.contentHash).toBe(result.entries[0]?.contentHash)
})

test('reads plugin name at a fixed revision when validating manual cards', async () => {
  const fetcher = vi.fn(async () => new Response(app))
  vi.stubGlobal('fetch', fetcher)
  const card = createMarketItemSchema.parse({ sourceCode: source.sourceCode, kind: 'plugin', title: 'Tool',
    summary: 'Tool', repoPath: 'a/' + manifest, repoPathType: 'file', repoRefType: 'commit', repoRef: commit })
  expect(await fetchRepositorySkillCode(source, card)).toBe('tool')
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('a%2F.codex-plugin%2Fplugin.json/raw?ref=' + commit), expect.anything())
})

test('plugin mirror uses a dedicated Git repository, archives the entire package and keeps sync exclusions scoped', async t => {
  const db = await openDatabase({ databaseUrl: isBuiltin('node:sqlite') ? 'sqlite::memory:' : undefined })
  t.onTestFinished(() => db.close())
  const actor = { userId: 'author' }
  const store = new Store(db)
  await store.ensureLocalActor(actor)
  await db.transaction(tx => tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [actor.userId]))
  const { sourceType: _, ...fields } = source
  await store.market.createSource(actor, createMarketSourceSchema.parse(fields))
  const directory = await mkdtemp(join(tmpdir(), 'plugin-sync-'))
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const remote = join(directory, 'remote.git')
  execFileSync('git', ['init', '--bare', '--quiet', remote])
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'workspace') })
  const skillGit = vi.fn(async () => { throw new Error('wrong repository') })
  const sync = new MarketSourceSync(db, { git: skillGit, pluginGit: async () => git })
  const run = async () => {
    const { id } = await sync.enqueue(actor, source.sourceCode)
    await sync.process(id)
    return sync.record(actor, source.sourceCode, id)
  }
  mockTree(bundle)
  const first = await run()
  expect(first.task).toMatchObject({ status: 'success', createdCount: 1 })
  expect(first.details[0]).toMatchObject({ skillCode: 'tool', message: expect.any(String) })
  const id = first.details[0]!.marketItemId!
  const paths = execFileSync('git', ['--git-dir=' + remote, 'ls-tree', '-r', '--name-only', first.task.afterCommit!], { encoding: 'utf8' })
  expect(paths).toContain('plugins/tool/.codex-plugin/plugin.json')
  expect((await sync.files(actor, id, 1)).files).toHaveLength(4)
  expect((await sync.archive(actor, id, 1)).length).toBeGreaterThan(10)
  expect((await run()).task.unchangedCount).toBe(1)
  mockTree({ ...bundle, 'README.md': 'updated' })
  expect((await run()).details[0]).toMatchObject({ beforeVersion: 1, afterVersion: 2 })
  await sync.exclude(actor, source.sourceCode, 'tool')
  await expect(sync.files(actor, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await run()).task.skippedCount).toBe(1)
  expect(skillGit).not.toHaveBeenCalled()
}, 30000)
