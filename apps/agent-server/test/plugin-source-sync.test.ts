import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isBuiltin } from 'node:module'
import { afterEach, expect, test, vi } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, type RepositoryMarketSource } from '@agent-server/protocol'
import { discoverRepositorySkills, fetchRepositorySkillCode } from '../src/modules/marketplace/repository-skill-files.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { SystemSkills } from '../src/adapters/persistence/system-skills.js'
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

test('external plugin discovery accepts empty and configured connectors', async () => {
  const files = { [manifest]: JSON.stringify({ ...JSON.parse(app), skills: './skills/', mcpServers: './.mcp.json' }),
    '.mcp.json': '{"mcpServers":{}}', '.app.json': '{"apps":{}}', 'CHANGELOG.md': 'v1',
    'skills/review/SKILL.md': markdown + '\nReview the changes.' }
  mockTree(files)
  const approved = await discoverRepositorySkills(source, '', commit)
  expect(approved.entries).toHaveLength(1)
  expect(approved.entries[0]?.compatibility).toBeUndefined()
  mockTree({ ...files, '.app.json': '{"apps":{"calendar":{}}}' })
  const mixed = await discoverRepositorySkills(source, '', commit)
  expect(mixed.entries).toHaveLength(1)
  expect(mixed.entries[0]?.compatibility).toBeUndefined()
  expect(mixed.entries[0]?.contentHash).not.toEqual(approved.entries[0]?.contentHash)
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

test('system picker admits only validated plugin snapshots, installs and retires the complete official tree', async t => {
  const db = await openDatabase({ databaseUrl: isBuiltin('node:sqlite') ? 'sqlite::memory:' : undefined })
  t.onTestFinished(() => db.close())
  const actor = { userId: 'admin' }
  const store = new Store(db)
  await store.ensureLocalActor(actor)
  await db.transaction(tx => tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [actor.userId]))
  const { sourceType: _, ...fields } = source
  await store.market.createSource(actor, createMarketSourceSchema.parse(fields))
  const directory = await mkdtemp(join(tmpdir(), 'system-plugin-'))
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const remote = join(directory, 'remote.git')
  execFileSync('git', ['init', '--bare', '--quiet', remote])
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'workspace') })
  const other = vi.fn(async () => { throw new Error('wrong repository') })
  const sync = new MarketSourceSync(db, { git: other, pluginGit: async () => git })
  const target = join(directory, 'official.git')
  execFileSync('git', ['init', '--bare', '--quiet', target])
  const official = new ManagedSkillGit({ remote: target, workspaceRoot: join(directory, 'official-workspace') })
  const remove = vi.spyOn(official, 'removeInstalled')
  const refresh = vi.fn(async () => {})
  const worker = new SkillInstallSync(db, official, 'plugin', git, refresh)
  const api = new SystemSkills(db, worker, 'plugin')
  const query = { view: 'market' as const, keyword: 'tools', status: 'available' as const, page: 1, pageSize: 10 }
  const snapshot = () => execFileSync('git', ['--git-dir=' + target, 'ls-tree', '-r', '--name-only', 'installed/plugins'],
    { encoding: 'utf8' })
  const run = async (files: Record<string, string>, rev: string) => {
    mockTree(files, rev.repeat(40))
    const { id } = await sync.enqueue(actor, source.sourceCode)
    await sync.process(id)
    expect((await sync.record(actor, source.sourceCode, id)).task.status).toBe('success')
    return api.list(actor, query)
  }
  expect((await run(bundle, 'a')).total).toBe(0)
  const ready = { [manifest]: app, '.app.json': '{"apps":{"calendar":{}}}' }
  const first = (await run(ready, 'b')).items[0]!
  expect(first).toMatchObject({ skillCode: 'tool', installed: null, candidate: { version: 2, packageVersion: '0.2.3',
    packageDigest: expect.any(String), pluginSkills: [] } })
  const skillCode = first.skillCode
  const candidate = first.candidate!
  const install = (data = candidate, expectedRevision: string | null = null) =>
    api.put(actor, { skillCode, candidate: data, expectedRevision }, async () => {})
  await expect(install({ ...candidate, packageDigest: '0'.repeat(64) })).rejects.toMatchObject({ status: 409 })
  const revision = randomUUID()
  const previous = { ...candidate, revision, sourceType: 'official', sourceCode: 'official-plugin', sourceName: '官方插件',
    pluginId: '78', itemId: '1000', version: 5, contentHash: 'a'.repeat(64), pathLayout: 'source' }
  await db.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
    VALUES ('plugin', 'tool', 'system', 'system', now(), $1::jsonb)`, [previous]))
  await expect(install()).rejects.toMatchObject({ status: 409 })
  remove.mockRejectedValueOnce(new Error('temporarily unavailable'))
  await install(candidate, revision)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(remove).toHaveBeenCalledWith('_system/official-plugin/tool/v5', undefined, 'plugin', expect.any(Function))
  await db.transaction(tx => tx.run(`UPDATE package_install_git_operations SET next_attempt_at=$1
    WHERE package_kind='plugin' AND scope_type='system' AND status='pending'`, [new Date(0)]))
  expect(await worker.recover()).toEqual({ processed: 1, failed: 0 })
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(snapshot()).toContain('_system/tools/tool/v2/.app.json')
  const current = async () => (await api.list(actor, { ...query, view: 'installed', status: 'all' })).items[0]?.installed
  const pin = (await current())!
  expect(pin).toMatchObject(candidate)
  expect((await api.files(actor, { revision: pin.revision })).files).toHaveLength(2)
  expect((await run({ ...ready, 'README.md': 'next' }, 'c')).total).toBe(0)
  const upgrade = (await api.list(actor, { ...query, status: 'upgrade' })).items[0]!.candidate!
  await expect(install(upgrade)).rejects.toMatchObject({ status: 409 })
  const attempt = vi.spyOn(official, 'ensureInstalled').mockRejectedValueOnce(new Error('write failure'))
  await expect(install(upgrade, pin.revision)).rejects.toMatchObject({ status: 503, code: 'PLUGIN_GIT_UNAVAILABLE' })
  expect(await current()).toEqual(pin)
  attempt.mockRestore()
  await install(upgrade, pin.revision)
  expect(snapshot()).not.toContain('/v2/')
  expect(snapshot()).toContain('/v3/README.md')
  // An upstream removal receipt does not override validation for the retained version on manual re-listing.
  await db.transaction(tx => tx.run(`INSERT INTO market_source_sync_details
    (task_id,market_item_id,action,status,after_version,after_commit,after_content_hash,after_metadata)
    SELECT task_id, market_item_id,'unlist','success',after_version,after_commit,after_content_hash,NULL
    FROM market_source_sync_details WHERE market_item_id=CAST($1 AS BIGINT) ORDER BY id DESC LIMIT 1`, [candidate.itemId]))
  expect((await api.list(actor, { ...query, status: 'installed' })).total).toBe(1)
  await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=false WHERE source_code='tools'"))
  await api.remove(actor, { skillCode, expectedRevision: (await current())!.revision })
  expect(snapshot()).toBe('')
  expect(await db.transaction(tx => tx.rows("SELECT resource_type FROM user_resource_changes WHERE user_id='_system'")))
    .toEqual([{ resource_type: 'plugin' }])
  expect(other).not.toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledTimes(5)
  expect(execFileSync('git', ['--git-dir=' + remote, 'branch', '--list', 'installed/plugins'], { encoding: 'utf8' })).toBe('')
}, 60000)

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

test('installation verifies complete plugin identity, retains active components and removes only exact trees', async t => {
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
  const withApp = { directories: [], files: [...files.files,
    { path: '.app.json', content: Buffer.from('{"apps":{"calendar":{}}}').toString('base64') }] }
  await expect(external('tool', withApp)).resolves.toMatchObject(withApp)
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
