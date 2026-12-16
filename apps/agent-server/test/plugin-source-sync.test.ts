import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isBuiltin } from 'node:module'
import { afterEach, expect, test, vi } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, type RepositoryMarketSource } from '@agent-server/protocol'
import { discoverRepositorySkills, fetchRepositorySkillCode } from '../src/modules/marketplace/repository-skill-files.js'
import { readExternalFiles } from '../src/modules/managed-skills/install-source.js'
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

function mockTree(files: Record<string, string>, revision = commit) {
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
    if (url.includes('/branches/')) return Response.json({ commit: { id: revision } })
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
  const requests = mockTree(bundle)
  const first = await run()
  expect(first.task).toMatchObject({ status: 'success', createdCount: 1 })
  expect(first.details[0]).toMatchObject({ skillCode: 'tool', message: expect.any(String) })
  const id = first.details[0]!.marketItemId!
  const paths = execFileSync('git', ['--git-dir=' + remote, 'ls-tree', '-r', '--name-only', first.task.afterCommit!], { encoding: 'utf8' })
  expect(paths).toContain('plugins/tool/.codex-plugin/plugin.json')
  expect((await sync.files(actor, id, 1)).files).toHaveLength(4)
  expect(await sync.files(actor, id, 1)).toMatchObject({ executable: false, compatibilityReason: 'PLUGIN_PACKAGE_INVALID' })
  expect((await sync.archive(actor, id, 1)).length).toBeGreaterThan(10)
  requests.mockClear()
  expect((await run()).task.noChanges).toBe(true)
  expect(requests).toHaveBeenCalledTimes(1)
  expect(requests.mock.calls[0]![0]).toContain('/branches/')
  mockTree({ ...bundle, 'README.md': 'updated' }, 'b'.repeat(40))
  expect((await run()).details[0]).toMatchObject({ beforeVersion: 1, afterVersion: 2 })
  await sync.exclude(actor, source.sourceCode, 'tool')
  await expect(sync.files(actor, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await run()).task.skippedCount).toBe(1)
  const other = JSON.stringify({ name: 'other', version: '1.0.0', skills: './skills/' })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/branches/')
    ? Response.json({ commit: { id: commit } }) : new Response(other)))
  const manual = await store.market.createItem(actor, createMarketItemSchema.parse({
    sourceCode: source.sourceCode, kind: 'plugin', title: 'Other', summary: 'Other',
    repoPath: 'catalog/other/' + manifest, repoPathType: 'file', status: 'published',
  }))
  mockTree({ ['catalog/other/' + manifest]: other, 'catalog/other/skills/review/SKILL.md': markdown })
  const matched = await run()
  expect(matched.details[0]).toMatchObject({ status: 'success', marketItemId: manual.id, afterVersion: 1 })
  expect(await sync.files(actor, manual.id, 1)).toMatchObject({ executable: false, compatibilityReason: 'SKILL_BODY_REQUIRED' })
  mockTree({ ['catalog/other/' + manifest]: other, 'catalog/other/skills/review/SKILL.md': markdown + '\nCheck the notes.' }, 'c'.repeat(40))
  await run()
  const ready = await sync.files(actor, manual.id, 2)
  expect(ready).toMatchObject({ executable: true })
  expect(ready).not.toHaveProperty('compatibilityReason')
  expect(skillGit).not.toHaveBeenCalled()
}, 30000)

test('large GitHub plugin scans validate cached archive bytes against the fixed tree without raw blob fan-out', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'github-archive-'))
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-C', directory, ...args])
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(join(directory, 'plugins', 'tool', '.codex-plugin'), { recursive: true })
  await mkdir(join(directory, 'plugins', 'tool', 'assets'))
  const entries = [[manifest, app], ['.app.json', '{}'], ...Array.from({ length: 260 }, (_, i) => ['assets/' + i + '.md', String(i)])]
  for (const [name, value] of entries) await writeFile(join(directory, 'plugins', 'tool', name!), value!)
  git('init', '--quiet')
  git('add', 'plugins')
  git('-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=test', '-c', 'user.email=test@example.org',
    'commit', '--quiet', '-m', 'plugin')
  const head = git('rev-parse', 'HEAD').toString().trim()
  const object = git('rev-parse', 'HEAD:plugins').toString().trim()
  const tree = git('ls-tree', '-r', '-t', 'HEAD:plugins').toString().trim().split('\n').map(line => {
    const [mode, type, sha, path] = line.split(/\s+/)
    return { mode, type, sha, path }
  })
  const tar = git('archive', '--format=tar.gz', '--prefix=repository-v1/', head)
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ sha: head, commit: { tree: { sha: commit } } }))
    .mockResolvedValueOnce(Response.json({ truncated: false, tree: [{ mode: '040000', type: 'tree', sha: object, path: 'plugins' }] }))
    .mockResolvedValueOnce(Response.json({ truncated: false, tree }))
    .mockResolvedValueOnce(new Response(new Uint8Array(tar)))
  vi.stubGlobal('fetch', request)
  const github = { ...source, gitProvider: 'github' as const, repoUrl: 'https://github.com/demo/catalog' }
  const result = await discoverRepositorySkills(github, 'plugins')
  expect(result.entries[0]?.files.files).toHaveLength(entries.length)
  expect(request.mock.calls.at(-1)![0]).toBe('https://codeload.github.com/demo/catalog/tar.gz/' + head)
  expect(request).toHaveBeenCalledTimes(4)
})

test('installation verifies complete pure plugin identity, rejects active components and removes only exact trees', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'plugin-install-'))
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const remote = join(directory, 'remote.git')
  execFileSync('git', ['init', '--bare', '--quiet', remote])
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'workspace') })
  const path = 'developer/tools/tool/v1'
  const skills = 'skills/review/'
  const raw = { [manifest]: JSON.stringify({ name: 'tool', skills: './skills/', version: '1.0.0' }),
    [skills + 'SKILL.md']: markdown + '\nUse [notes](references/notes.md)', [skills + 'references/notes.md']: 'Note' }
  const files = { directories: [], files: Object.entries(raw).map(([path, value]) => ({ path, content: Buffer.from(value).toString('base64') })) }
  const read = (...args: string[]) => execFileSync('git', ['--git-dir=' + remote, ...args], { encoding: 'utf8' })
  const external = (code: string, data: typeof files) => readExternalFiles({
    read: async () => ({ ...data, commit }), ensureInstalled: vi.fn(), removeInstalled: vi.fn(),
  }, 'tools', code, commit, 'plugin', true)
  await expect(external('other', files))
    .rejects.toMatchObject({ code: 'PLUGIN_MANIFEST_NAME_MISMATCH' })
  const withApp = { directories: [], files: [...files.files, { path: '.app.json', content: 'e30=' }] }
  await expect(external('tool', withApp)).rejects.toMatchObject({ code: 'PLUGIN_PACKAGE_INVALID' })
  expect(read('for-each-ref')).toBe('')
  const approved = await external('tool', files)
  await git.ensureInstalled(path, approved, 'plugin')
  for (const [name, contents] of Object.entries(raw)) {
    expect(read('show', 'installed/plugins:' + path + '/' + name)).toBe(contents)
  }
  const changed = { ...files, files: [...files.files, { path: 'README.md', content: 'c3RhbGU=' }] }
  await git.removeInstalled(path, changed, 'plugin')
  expect(read('ls-tree', 'installed/plugins')).not.toBe('')
  await git.removeInstalled(path, files, 'plugin')
  expect(read('ls-tree', 'installed/plugins')).toBe('')
  const draft = 'plugins/developer/tool'
  const saved = await git.write('draft/shared', draft, null, files, 'Initialize')
  await expect(git.removeDraft('draft/shared', draft, saved.commit!)).rejects.toThrow()
  await git.removeDraft('draft/shared', draft, saved.commit!, 'plugin')
  expect((await git.read('draft/shared', draft)).commit).toBeNull()
}, 30000)
