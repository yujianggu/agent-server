import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi, type TestContext } from 'vitest'
import type { CodexConnection } from '../src/adapters/providers/codex/connection.js'
import { prepareProjectSkills } from '../src/adapters/providers/codex/project-skills.js'
import { codexSkillLocation } from '../src/adapters/providers/codex/skill-location.js'
import { stageSkills } from '../src/adapters/providers/codex/skill-installer.js'
import { compareSkills } from '../src/modules/managed-skills/skill-change-plan.js'
import { currentSkillToken, markSkillChange, markSystemSkillChange } from '../src/modules/managed-skills/resource-changes.js'
import { SkillChangeResolver } from '../src/modules/managed-skills/skill-change-resolver.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { withAuditUser } from '../src/audit-actor.js'
import { createManagedSkills } from '../src/modules/managed-skills/runtime.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { GitSkillUnavailable } from '../src/modules/managed-skills/git-repository.js'
import { createSkillSource } from '../src/modules/managed-skills/skill-source.js'
import { seedAdminSkillInstallations } from './admin-skill-installations-fixture.js'
import { fixtureGitPath, insertOfficialMarketSources } from './official-market-fixture.js'

const personal = { userId: 'owner', projectId: '1', projectKind: 'personal' as const }
const project = { ...personal, projectId: '9007199254740993', projectKind: 'project' as const }
const code = 'report-tools'
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
const files = [file('SKILL.md', '---\nname: report-tools\ndescription: Reports\n---\nWrite reports.'), file('assets/a', 'pinned')]
const snapshot = { directories: ['assets'], files }
const hash = files.reduce((h, f) => h.update(JSON.stringify([f.path, false, f.content])),
  createHash('sha256').update(JSON.stringify(snapshot.directories))).digest('hex')

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'skill-source-'))
  const root = join(base, 'checkout')
  const db = await openDatabase({})
  t.onTestFinished(async () => {
    vi.unstubAllEnvs()
    await db.close()
    await rm(base, { recursive: true, force: true })
  })
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubEnv('PATH', fixtureGitPath(base))
  await insertOfficialMarketSources(db)
  await new Store(db).ensureLocalActor(personal)
  await withAuditUser(personal.userId, () => seedAdminSkillInstallations(db, personal.userId))
  await db.transaction(async tx => {
    await tx.run("UPDATE users SET username='alice' WHERE user_id=$1", [personal.userId])
    await tx.run("UPDATE managed_package_installations SET installation_metadata=$1::jsonb WHERE package_kind='skill' AND scope_type='project'",
      [JSON.stringify({ sourceCode: 'reports', contentHash: hash })])
  })
  execFileSync('git', ['init', '--bare', '-q', join(base, 'skills.git')])
  const { git, repository } = createManagedSkills(db, root)
  const origin = await git()
  const refresh = vi.fn((signal?: AbortSignal) => origin.refreshInstalledCheckout('skill', signal))
  const source = createSkillSource(db, root, refresh)
  const mine = await repository.effectiveChatSkills(personal)
  const external = await repository.effectiveChatSkills(project, project.projectId)
  return { root, db, source, refresh, origin, mine, external, repository }
}

test('only current authorized pins resolve, with a single lazy checkout and a canonical per-user path', async t => {
  const { root, source, refresh, origin, mine, external } = await fixture(t)
  await origin.ensureInstalled('alice/mine/report-tools/v2', snapshot)
  await origin.ensureInstalled('alice/reports/report-tools/v3', snapshot)
  await expect(source.acquire(project, mine)).rejects.toThrow()
  await expect(source.acquire(personal, external)).rejects.toThrow()
  await expect(source.acquire(personal, [{ ...mine[0]!, sourceCommit: '0'.repeat(40) }])).rejects.toThrow()
  await expect(source.acquire(personal, [...mine, ...mine])).rejects.toThrow()
  expect(refresh).not.toHaveBeenCalled()
  const user = await source.acquire(personal, mine)
  const scoped = await source.acquire(project, external)
  expect(user.targets.get(code)).toBe(await realpath(join(root, 'alice/mine/report-tools/v2')))
  expect(scoped.targets.get(code)).toBe(await realpath(join(root, 'alice/reports/report-tools/v3')))
  expect(refresh).toHaveBeenCalledTimes(1)
  user.release()
  scoped.release()
})

test('checkout switches only after both readers release, and pending reads can be cancelled', async t => {
  const { source, refresh, origin, mine } = await fixture(t)
  await origin.ensureInstalled('alice/mine/report-tools/v2', snapshot)
  const first = await source.acquire(personal, mine)
  const second = await source.pin()
  expect(second.generation).toBe(first.generation)
  await origin.ensureInstalled('bob/mine/report-tools/v1', snapshot)
  const changed = vi.fn()
  const writer = refresh().then(changed)
  first.release()
  first.release()
  const stop = new AbortController()
  const waiter = source.pin(stop.signal)
  stop.abort()
  await expect(waiter).rejects.toThrow()
  expect(changed).not.toHaveBeenCalled()
  second.release()
  await writer
  const next = await source.pin()
  expect(next.generation).not.toBe(second.generation)
  next.release()
})

test('a missing target gets one refresh, and target files must match the full installed tree', async t => {
  const { source, refresh, origin, mine, root } = await fixture(t)
  await origin.ensureInstalled('bob/mine/report-tools/v2', snapshot)
  await expect(source.acquire(personal, mine)).rejects.toThrow()
  expect(refresh).toHaveBeenCalledTimes(1)
  await origin.ensureInstalled('alice/mine/report-tools/v2', snapshot)
  const lease = await source.acquire(personal, mine)
  lease.release()
  expect(refresh).toHaveBeenCalledTimes(2)
  const target = join(root, 'alice/mine/report-tools/v2')
  const asset = join(target, 'assets/a')
  await writeFile(asset, 'edited')
  await expect(source.acquire(personal, mine)).rejects.toThrow()
  await writeFile(asset, 'pinned')
  await writeFile(join(target, 'untracked'), 'untrusted')
  await expect(source.acquire(personal, mine)).rejects.toThrow()
  await rm(join(target, 'untracked'))
  await rm(asset)
  await symlink(join(root, '.git/config'), asset)
  await expect(source.acquire(personal, mine)).rejects.toThrow()
  expect(refresh).toHaveBeenCalledTimes(2)
})

test('rejects mismatched external content even when the installed branch is clean', async t => {
  const { source, origin, external, root } = await fixture(t)
  await origin.ensureInstalled('alice/reports/report-tools/v3', { directories: [], files: [files[0]!] })
  await expect(source.acquire(project, external)).rejects.toThrow()
  expect(await readFile(join(root, 'alice/reports/report-tools/v3/SKILL.md'), 'utf8')).toContain('Write reports')
})

test('a cancelled background refresh unblocks shutdown without bypassing active reader leases', async t => {
  const { source, origin, mine, refresh } = await fixture(t)
  await origin.ensureInstalled('alice/mine/report-tools/v2', snapshot)
  const lease = await source.acquire(personal, mine)
  const stop = new AbortController()
  try {
    const writer = refresh(stop.signal)
    stop.abort()
    await expect(writer).rejects.toThrow()
  } finally { lease.release() }
  await refresh()
})

test('hot pins do not spawn Git and reject a redirected HEAD', async t => {
  const { root, source, origin, mine } = await fixture(t)
  await origin.ensureInstalled('alice/mine/report-tools/v2', snapshot)
  const lease = await source.acquire(personal, mine)
  lease.release()
  const path = process.env.PATH!
  try {
    vi.stubEnv('PATH', '/no-bin')
    const hot = await source.pin()
    hot.release()
    expect(hot.generation).toBe(lease.generation)
    await writeFile(join(root, '.git/HEAD'), lease.generation + '\n')
    await expect(source.pin()).rejects.toThrow()
  } finally { vi.stubEnv('PATH', path) }
})

test('uses the configured official code and refuses a checkout bound to a different remote', async t => {
  const { db, root, source, origin, mine } = await fixture(t)
  const commit = 'e'.repeat(40)
  await db.transaction(async tx => {
    await tx.run(`INSERT INTO managed_package_releases
      (package_kind, package_id, request_id, version_number, market_commit, category_id, category, category_key, published_at)
      VALUES ('skill', 123, 'released', 2, $1, 'review', '审核', 'review', now())`, [commit])
    await tx.run(`UPDATE managed_package_installations SET source='market', source_commit=$1, release_request_id='released'
      WHERE package_kind='skill' AND scope_type='user'`, [commit])
  })
  const market = [{ ...mine[0]!, source: 'market', sourceCommit: commit }]
  await origin.ensureInstalled('alice/official-skill/report-tools/v2', snapshot)
  const lease = await source.acquire(personal, market)
  expect(lease.targets.get(code)).toBe(await realpath(join(root, 'alice/official-skill/report-tools/v2')))
  lease.release()
  execFileSync('git', ['-C', root, 'pack-refs', '--all'])
  const packed = await source.pin()
  packed.release()
  expect(packed.generation).toBe(lease.generation)
  await db.transaction(tx => tx.run("UPDATE market_sources SET repo_url='https://git.example.org/fixtures/other' WHERE source_code='official-skill'"))
  await expect(source.acquire(personal, market)).rejects.toThrow()
})

test('new managed pins bind the complete projected bytes, even when the same version path is re-created', async t => {
  const { source, origin, db, repository, refresh, mine } = await fixture(t)
  expect(mine[0]?.contentHash).toBeUndefined()
  const projected = {
    directories: ['empty', 'assets'],
    files: [{ ...files[1]!, executable: true }, files[0]!],
  }
  const sync = new SkillInstallSync(db, {
    read: async (_branch, _path, commit) => ({ ...projected, commit: commit! }),
    ensureInstalled: origin.ensureInstalled.bind(origin), removeInstalled: origin.removeInstalled.bind(origin),
  })
  const location = { ownerUserId: personal.userId, skillKey: '123' }
  const install = async (kind: 'mine' | 'market', commit: string, requestId?: string) => {
    const id = await db.transaction(tx => sync.planInstall(tx, location, { source: kind, commit, version: 3, requestId },
      { skillCode: code }))
    await sync.run(id)
    const selected = await repository.effectiveChatSkills(personal)
    expect(selected[0]?.contentHash).toMatch(/^[a-f0-9]{64}$/)
    expect((await repository.effectiveInstallations(personal)).items[0]).not.toHaveProperty('contentHash')
    const lease = await source.acquire(personal, selected)
    lease.release()
    return selected
  }
  const draft = await install('mine', 'c'.repeat(40))
  const publication = { requestId: 'market-release', categoryId: 'review', version: 3, commit: 'd'.repeat(40) }
  await repository.publish(personal, code, publication, undefined, location.skillKey)
  await sync.run(await db.transaction(tx => sync.planRemove(tx, location)))
  const market = await install('market', publication.commit, publication.requestId)
  expect(market[0]!.contentHash).toBe(draft[0]!.contentHash)
  const path = 'alice/official-skill/report-tools/v3'
  await origin.removeInstalled(path)
  await origin.ensureInstalled(path, { ...projected, files: [files[0]!, file('assets/a', 'substituted')] })
  await refresh()
  await expect(source.acquire(personal, market)).rejects.toThrow()
  // A clean but outdated checkout can still contain the previous version under the reused path.
  await origin.removeInstalled(path)
  await origin.ensureInstalled(path, projected)
  const restored = await source.acquire(personal, market)
  restored.release()
})

test('rejects corrupted managed hashes instead of treating the installation as unpinned', async t => {
  const { db, repository } = await fixture(t)
  await db.transaction(tx => tx.run(
    "UPDATE managed_package_installations SET installation_metadata=$1::jsonb WHERE package_kind='skill' AND scope_type='user'",
    [JSON.stringify({ contentHash: 'invalid' })]))
  await expect(repository.effectiveChatSkills(personal)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
})

async function twoSkills(t: TestContext) {
  const f = await fixture(t)
  await withAuditUser(personal.userId, () => f.db.transaction(async tx => {
    await tx.run(`INSERT INTO managed_packages (package_kind, id, package_code, name, summary) VALUES ('skill', 124, 'notes', 'Notes', 'Notes')`)
    await tx.run(`INSERT INTO managed_package_versions
      (package_kind, package_id, version_number, draft_commit, name, summary, confirmed_by, confirmed_at)
      VALUES ('skill', 124, 1, $1, 'Notes', 'Notes', $2, now())`, ['e'.repeat(40), personal.userId])
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, scope_type, user_id, package_id, package_code, version_number, source, source_commit, installed_at)
      VALUES ('skill', 'user', $1, 124, 'notes', 1, 'mine', $2, now())`, [personal.userId, 'e'.repeat(40)])
  }))
  await f.origin.ensureInstalled('alice/mine/report-tools/v2', snapshot)
  const pins = await f.repository.effectiveChatSkills(personal)
  const available = (signal?: AbortSignal) => f.source.acquireAvailable!(personal, pins, signal)
  return { ...f, available, pins }
}

const notes = { directories: [], files: [file('SKILL.md', '---\nname: notes\ndescription: Notes\n---\nTake notes.')] }

test('unavailable and malformed versions are isolated after one safe refresh without dropping verified skills', async t => {
  const { refresh, available, origin } = await twoSkills(t)
  await refresh()
  refresh.mockClear()
  refresh.mockRejectedValueOnce(new GitSkillUnavailable())
  const missing = await available()
  missing.release()
  expect([...missing.targets.keys()]).toEqual([code])
  expect([...missing.failures]).toEqual([['notes', 'SKILL_SOURCE_UNAVAILABLE']])
  expect(refresh).toHaveBeenCalledTimes(1)
  await origin.ensureInstalled('alice/mine/notes/v1', snapshot)
  const invalid = await available()
  invalid.release()
  expect(invalid.targets).toEqual(missing.targets)
  expect([...invalid.failures]).toEqual([['notes', 'SKILL_SOURCE_INVALID']])
  expect(refresh).toHaveBeenCalledTimes(2)
})

test('an unchanged snapshot is reused across refreshes while reused paths get independent immutable contents', async t => {
  const { root, origin, source, mine, available, refresh } = await twoSkills(t)
  const path = 'alice/mine/report-tools/v2'
  const first = await source.acquireAvailable!(personal, mine)
  first.release()
  const original = first.targets.get(code)!
  const asset = join(original, 'assets/a')
  const identity = await lstat(asset)
  expect(identity.nlink).toBe(1)
  expect(identity.ino).not.toBe((await lstat(join(root, path, 'assets/a'))).ino)
  await origin.ensureInstalled('alice/mine/notes/v1', notes)
  const next = await available(AbortSignal.timeout(5000))
  next.release()
  expect(next.failures.size).toBe(0)
  expect(next.targets.get(code)).toBe(original)
  expect((await lstat(asset)).ino).toBe(identity.ino)
  await origin.removeInstalled(path)
  await origin.ensureInstalled(path, { ...snapshot, files: [files[0]!, file('assets/a', 'reused')] })
  await refresh()
  const latest = await available()
  latest.release()
  expect(latest.targets.get(code)).not.toBe(original)
  expect(await readFile(join(latest.targets.get(code)!, 'assets/a'), 'utf8')).toBe('reused')
  expect(await readFile(asset, 'utf8')).toBe('pinned')
  expect((await lstat(asset)).mode & 0o222).toBe(0)
})

test('missing and unsafe working files recover from committed blobs without following or changing local files', async t => {
  const { root, origin, available, refresh } = await twoSkills(t)
  await origin.ensureInstalled('alice/mine/notes/v1', notes)
  await refresh()
  const asset = join(root, 'alice/mine/report-tools/v2/assets/a')
  const entry = join(root, 'alice/mine/notes/v1/SKILL.md')
  await rm(asset)
  await symlink(join(root, '.git/config'), asset)
  await rm(entry)
  const [one, two] = await Promise.all([available(), available()])
  one.release()
  two.release()
  expect(one.targets).toEqual(two.targets)
  expect(one.failures.size).toBe(0)
  expect(await readFile(join(one.targets.get(code)!, 'assets/a'), 'utf8')).toBe('pinned')
  expect(await readFile(join(one.targets.get('notes')!, 'SKILL.md'), 'utf8')).toContain('Take notes.')
  expect((await lstat(asset)).isSymbolicLink()).toBe(true)
  await expect(lstat(entry)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(refresh).toHaveBeenCalledTimes(1)
})

test('a tampered snapshot is never accepted, replaced, or allowed to displace another skill', async t => {
  const { origin, available } = await twoSkills(t)
  await origin.ensureInstalled('alice/mine/notes/v1', notes)
  const one = await available()
  one.release()
  const asset = join(one.targets.get(code)!, 'assets/a')
  await rm(asset)
  await writeFile(asset, 'untrusted')
  const repair = await available()
  repair.release()
  expect(repair.failures.size).toBe(0)
  const replacement = join(repair.targets.get(code)!, 'assets/a')
  expect(replacement).not.toBe(asset)
  expect(await readFile(replacement, 'utf8')).toBe('pinned')
  expect(await readFile(asset, 'utf8')).toBe('untrusted')
  await rm(replacement)
  await symlink(asset, replacement)
  const two = await available()
  two.release()
  expect((await lstat(replacement)).isSymbolicLink()).toBe(true)
  expect([...two.failures]).toEqual([[code, 'SKILL_SOURCE_INVALID']])
  expect([...two.targets.keys()]).toEqual(['notes'])
  expect(await readFile(asset, 'utf8')).toBe('untrusted')
})

test('checkout outage is distinct from cancellation, unauthorized scopes, and database failures', async t => {
  const { source, pins, available, refresh, db } = await twoSkills(t)
  await expect(source.acquireAvailable!({ ...project, projectId: '7777' }, pins)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(source.acquireAvailable!(personal, [pins[0]!, pins[0]!])).rejects.toThrow()
  await expect(available(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(refresh).not.toHaveBeenCalled()
  const error = new Error('database unavailable')
  refresh.mockRejectedValueOnce(error)
  await expect(available()).rejects.toBe(error)
  refresh.mockRejectedValueOnce(new GitSkillUnavailable())
  const offline = await available()
  offline.release()
  expect(offline.targets.size).toBe(0)
  expect([...offline.failures.values()]).toEqual(['SKILL_SOURCE_UNAVAILABLE', 'SKILL_SOURCE_UNAVAILABLE'])
  vi.spyOn(db, 'transaction').mockRejectedValueOnce(error)
  await expect(available()).rejects.toBe(error)
})

test('a project can load its new branch during two active personal turns, including a legacy link upgrade', async t => {
  const { source, refresh, origin, root, db, repository, mine } = await fixture(t)
  const path = 'alice/mine/report-tools/v2'
  await origin.ensureInstalled(path, snapshot)
  await refresh()
  const systemDirectory = join(root, '..', 'codex', 'skills')
  const resolver = new SkillChangeResolver(db, repository, { root, source, systemDirectory })
  await db.transaction(tx => markSkillChange(tx, personal.userId))
  const token = await resolver.forTurn(personal, null)!.current()
  const setup = async (scope: typeof project | typeof personal) => {
    const cwd = join(root, '..', scope.projectId)
    await mkdir(cwd, { recursive: true })
    const location = codexSkillLocation(cwd)
    const link = join(location.directory, code)
    const request = vi.fn(async () => ({ data: [{ cwd, errors: [], skills: [
      { name: code, scope: 'repo', enabled: true, path: join(link, 'SKILL.md') },
    ] }] }))
    const connection = { skillRevision: 0, request } as unknown as CodexConnection
    const start = () => prepareProjectSkills(connection, cwd, location, resolver.forTurn(scope, token)!, AbortSignal.timeout(5000))
    return { start, link, location, request }
  }
  const home = await setup(personal)
  const legacy = new Map([[code, await realpath(join(root, path))]])
  await (await stageSkills(home.location, compareSkills(token, mine, []), legacy)).commit()
  const first = await home.start()
  const second = await home.start()
  try {
    expect(home.request).toHaveBeenCalledTimes(1)
    expect(await realpath(home.link)).not.toBe(legacy.get(code))
    await origin.removeInstalled(path)
    await origin.ensureInstalled('alice/reports/report-tools/v3', snapshot)
    const other = await setup(project)
    const turn = await other.start()
    turn.release()
    expect(refresh).toHaveBeenCalledTimes(2)
    await expect(lstat(join(root, path))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(home.link, 'assets/a'), 'utf8')).toBe('pinned')
    expect(await readFile(join(other.link, 'assets/a'), 'utf8')).toBe('pinned')
    expect(await realpath(join(home.link, 'SKILL.md'))).toBe(second.loaded.get(code))
    expect(turn.loaded.get(code)).not.toBe(second.loaded.get(code))
  } finally {
    first.release()
    second.release()
  }
}, 30_000)

const systemLayouts = [
  { path: '_system/reports/report-tools/v3', pin: { sourceCode: 'reports', sourceType: 'repository', pathLayout: 'source' } },
  { path: '_system/official-skill/report-tools/v3',
    pin: { sourceCode: 'official-skill', sourceType: 'official', skillId: '123', pathLayout: 'source' } },
  { path: '_system/321/report-tools/v3', pin: { sourceCode: 'reports', sourceType: 'repository' } },
]

async function sharedFixture(t: TestContext, { path, pin }: typeof systemLayouts[number]) {
  const { root, db, source, origin, repository } = await fixture(t)
  const other = { ...personal, userId: 'other' }
  const store = new Store(db)
  await store.ensureLocalActor(other)
  await db.transaction(tx => tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [personal.userId]))
  const metadata = { revision: '00000000-0000-4000-8000-000000000001', title: 'Reports', summary: 'Reports',
    itemId: '321', sourceName: 'Reports', ...pin,
    version: 3, commit: 'b'.repeat(40), contentHash: hash }
  await db.transaction(async tx => {
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
      VALUES ('skill', $1, 'system', 'system', now(), $2::jsonb)`, [code, metadata])
    await markSystemSkillChange(tx)
  })
  await origin.ensureInstalled(path, snapshot)
  const systemDirectory = join(root, '..', 'codex', 'skills')
  await mkdir(systemDirectory, { recursive: true })
  const resolver = new SkillChangeResolver(db, repository, { root, source, systemDirectory })
  const link = join(systemDirectory, 'agent-server-' + code)
  const state = join(root, '.git', 'agent-server-system')
  const systemToken = () => db.transaction(tx => currentSkillToken(tx, '_system'))
  const inventory = async () => JSON.parse(await readFile(join(state, 'installed.json'), 'utf8'))
  const marker = () => readFile(join(state, '.change-token'), 'utf8').then(value => value.trim())
  const remove = () => store.systemSkills.remove(personal, { skillCode: code, expectedRevision: metadata.revision })
  return { root, other, repository, source, resolver, link, systemToken, inventory, marker, remove }
}

test.for(systemLayouts)('a shared pin loads from $path and uninstall updates only the shared Codex directory',
  { timeout: 30_000 }, async (layout, t) => {
  const { path } = layout
  const { root, other, repository, source, resolver, link, systemToken, inventory, marker, remove } = await sharedFixture(t, layout)
  const pins = (await repository.systemChatSkillSources(other)).map(row => row.reference)
  expect(pins).toHaveLength(1)
  expect(await repository.effectiveChatSkills(other)).toEqual([])
  const lease = await source.acquire({ ...other, system: true }, pins)
  try { expect(lease.targets.get(code)).toBe(await realpath(join(root, path))) }
  finally { lease.release() }
  await expect(source.acquire(other, pins)).rejects.toThrow()

  const cwd = join(root, '..', 'chat')
  await mkdir(cwd)
  const location = codexSkillLocation(cwd)
  const request = vi.fn().mockResolvedValueOnce({ data: [{ cwd, errors: [], skills: [
    { name: code, scope: 'user', enabled: true, path: join(link, 'SKILL.md') },
  ] }] }).mockResolvedValueOnce({ data: [{ cwd, errors: [], skills: [] }] })
  const connection = { skillRevision: 0, request } as unknown as CodexConnection
  const context = () => resolver.forTurn(other, null)!
  const start = () => prepareProjectSkills(connection, cwd, location, context(), AbortSignal.timeout(5000))
  const shared = await context().system!.acquire(AbortSignal.timeout(5000))
  try {
    expect(shared.token).toBe(await systemToken())
    expect(await marker()).toBe(shared.token)
    expect(await inventory()).toMatchObject({ pending: false, links: [{ code }] })
    expect((await lstat(link)).isSymbolicLink()).toBe(true)
    expect(await realpath(link)).toBe(shared.targets.get(code))
    expect(await realpath(link)).not.toBe(await realpath(join(root, path)))
  } finally { shared.release() }
  const first = await start()
  first.release()
  expect(first.loaded.get(code)).toEqual(await realpath(join(link, 'SKILL.md')))
  expect(first.token).toBeNull()
  expect(first.systemToken).toBe(shared.token)
  await expect(lstat(join(location.directory, code))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(join(location.directory, '.change-token'))).rejects.toMatchObject({ code: 'ENOENT' })

  await remove()
  await expect(source.acquire({ ...other, system: true }, pins)).rejects.toThrow()
  const next = await start()
  next.release()
  expect(next.token).toBeNull()
  expect(next.loaded.size).toBe(0)
  const removed = await marker()
  expect(removed).toBe(await systemToken())
  expect(removed).not.toBe(shared.token)
  expect(next.systemToken).toBe(removed)
  expect(await inventory()).toMatchObject({ pending: false, links: [] })
  expect(request).toHaveBeenCalledTimes(2)
  await expect(lstat(link)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(join(location.directory, '.change-token'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('other users reuse a shared snapshot and uninstall waits for the final turn to release it', async t => {
  const { resolver, source, other, link, marker, remove, systemToken } = await sharedFixture(t, systemLayouts[0]!)
  const verify = vi.spyOn(source, 'acquireAvailable')
  const acquire = (scope: typeof personal, signal = AbortSignal.timeout(5000)) =>
    resolver.forTurn(scope, null)!.system!.acquire(signal)
  const first = await acquire(personal)
  const second = await acquire(other)
  try {
    expect(second.token).toBe(first.token)
    expect(second.targets.get(code)).toBe(first.targets.get(code))
    expect(verify).toHaveBeenCalledTimes(1)
    await remove()
    first.release()
    // While another account still holds the snapshot, even a cancelled waiter must leave it intact.
    await expect(acquire(personal, AbortSignal.timeout(200))).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(await marker()).toBe(second.token)
    expect(await realpath(link)).toBe(second.targets.get(code))
    expect(await readFile(join(link, 'assets/a'), 'utf8')).toBe('pinned')
  } finally {
    first.release()
    second.release()
  }
  const next = await acquire(personal)
  next.release()
  expect(next.targets.size).toBe(0)
  expect(next.token).toBe(await systemToken())
  expect(next.token).not.toBe(second.token)
  await expect(lstat(link)).rejects.toMatchObject({ code: 'ENOENT' })
}, 30_000)

test('shared cache revalidates a replaced read-only entry before a different account uses it', async t => {
  const { resolver, other, link } = await sharedFixture(t, systemLayouts[0]!)
  const first = await resolver.forTurn(personal, null)!.system!.acquire(AbortSignal.timeout(5000))
  first.release()
  const file = join(link, 'SKILL.md')
  const body = await readFile(file, 'utf8')
  await chmod(file, 0o600)
  await writeFile(file, 'unexpected content')
  await chmod(file, 0o400)
  const next = await resolver.forTurn(other, null)!.system!.acquire(AbortSignal.timeout(5000))
  try {
    expect(await readFile(file, 'utf8')).toBe(body)
    expect(next.targets.get(code)).not.toBe(first.targets.get(code))
  } finally { next.release() }
}, 30_000)

test('first synchronization after uninstall records the empty state on an existing clone', async t => {
  const { resolver, other, marker, root, remove, systemToken, source, repository } = await sharedFixture(t, systemLayouts[0]!)
  const pins = (await repository.systemChatSkillSources(other)).map(row => row.reference)
  const lease = await source.acquire({ ...other, system: true }, pins)
  lease.release()
  await remove()
  const first = await resolver.forTurn(personal, null)!.system!.acquire(AbortSignal.timeout(5000))
  expect(await marker()).toBe(await systemToken())
  const second = await resolver.forTurn(other, null)!.system!.acquire(AbortSignal.timeout(1000))
  second.release()
  first.release()
  expect((await lstat(join(root, '.git'))).isDirectory()).toBe(true)
}, 30_000)
