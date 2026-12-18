import { fixtureGitPath, insertOfficialMarketSources } from './official-market-fixture.js'
import assert from 'node:assert/strict'
import { errorSchema } from '@agent-server/protocol'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { test, vi, type TestContext } from 'vitest'
import { openDatabase, type Database, type DatabaseOptions } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { GitSkillUnavailable, ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { createManagedSkills } from '../src/modules/managed-skills/runtime.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { createAgentServer } from '../src/server.js'

async function start(t: TestContext, mode: 'fixture' | 'disabled' | 'runtime' = 'fixture',
  options: DatabaseOptions = { databaseUrl: process.env.TEST_DATABASE_URL }) {
  const directory = mkdtempSync(join(tmpdir(), 'managed-skills-http-'))
  const remote = join(directory, 'skills.git')
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  const database = await openDatabase(options)
  const store = new Store(database)
  const identities = { owner: { userId: randomUUID() }, member: { userId: randomUUID() },
    other: { userId: randomUUID() } }
  if (mode === 'runtime') {
    await insertOfficialMarketSources(database)
    vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
    vi.stubEnv('PATH', fixtureGitPath(directory))
    t.onTestFinished(() => { vi.unstubAllEnvs() })
  }
  const managed = mode === 'runtime' ? createManagedSkills(database, join(directory, 'workspace'))
    : { repository: new ManagedSkillRepository(database), git: new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'workspace') }) }
  assert.ok(managed)
  const repository = managed.repository
  const app = createAgentServer({ store, provider: new MockProvider(), managedSkills: mode === 'disabled' ? undefined : managed, identity(request) {
    return identities[request.headers.authorization as keyof typeof identities] ?? null
  } })
  t.onTestFinished(async () => {
    try { await app.close() } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  for (const actor of Object.values(identities)) await store.ensureLocalActor(actor)
  const usernames = { owner: 'owner.' + randomUUID(), member: 'member.' + randomUUID() }
  if (mode === 'runtime') {
    await database.transaction(async tx => {
      for (const role of ['owner', 'member'] as const) {
        await tx.run('UPDATE users SET username=$1 WHERE user_id=$2', [usernames[role], identities[role].userId])
      }
    })
  }
  const origin = await app.start(0)
  const workIds = new Map<string, string>()
  return {
    remote, identities, usernames, repository, projects: store.projectManagement, database,
    async request(path: string, audience: keyof typeof identities | 'guest' = 'owner', method = 'GET', body?: unknown,
      workId: string | null = workIds.get(audience + path.split('/').slice(0, 2).join('/')) ?? '1') {
      const result = await fetch(`${origin}/api/v1/skills${path}`, { method, headers: { Authorization: audience,
        ...(method === 'GET' || workId === null ? {} : { 'X-Skill-Id': workId }),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
      if (result.ok && (path === '' || path.endsWith('/detail'))) {
        const { data } = await result.clone().json() as { data: { id: string; workId: string; skill?: { id: string; workId: string } } }
        const skill = data.skill ?? data
        workIds.set(audience + '/' + skill.id, skill.workId)
      }
      return result
    },
  }
}

async function data<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json() as { success: boolean; data: T }
  assert.equal(response.status, status, JSON.stringify(body))
  assert.equal(body.success, true)
  return body.data
}

async function confirmReplacement(request: Awaited<ReturnType<typeof start>>['request'], path: string,
  input: object, currentSource: string, code: string) {
  const conflict = await request(path, 'owner', 'PUT', input)
  assert.equal(conflict.status, 409)
  const error = errorSchema.parse((await conflict.json() as { error: unknown }).error)
  assert.equal(error.code, 'SKILL_INSTALL_REPLACEMENT_REQUIRED')
  const details = error.details?.skillReplacement
  assert.ok(details)
  assert.equal(details.currentSource, currentSource)
  assert.equal(details.skillCode, code)
  assert.match(details.replacementToken, /^[a-f0-9]{64}$/)
  return request(path, 'owner', 'PUT', { ...input, replacementToken: details.replacementToken })
}

function ref(remote: string, branch: string) {
  return execFileSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/' + branch], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function skillFiles(code: string, text: string, baseCommit: string | null = null) {
  return { baseCommit, directories: ['agents', 'assets', 'references', 'scripts'],
    files: [{ path: 'SKILL.md', content: Buffer.from(`---\nname: ${code}\ndescription: test skill\n---\n\n${text}`).toString('base64') }] }
}

test('permanent deletion releases only the author code and rejects stale tabs after recreation', async t => {
  const { request, remote, database } = await start(t)
  const code = 'fresh-' + randomUUID()
  const path = '/' + code
  const meta = { id: code, name: '测试', summary: '隔离' }
  const create = async () => data<{ workId: string }>(await request('', 'owner', 'POST', meta), 201)
  const first = await create()
  assert.match(first.workId, /^[1-9][0-9]*$/)
  await data(await request('', 'other', 'POST', meta), 201)
  const saved = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(code, 'Version one')))
  const other = await data(await request(path + '/sources', 'other', 'PUT', skillFiles(code, 'Independent')))
  await data(await request(path + '/versions', 'owner', 'POST', { commit: saved.commit }), 201)
  assert.equal((await request(path, 'owner', 'DELETE', undefined, null)).status, 400)
  assert.equal((await request(path + '/archive', 'owner', 'POST')).status, 409)
  const head = ref(remote, 'draft/shared')
  await data(await request(path, 'owner', 'DELETE'))
  assert.notEqual(ref(remote, 'draft/shared'), head)
  assert.deepEqual(await data(await request(path + '/sources', 'other')), other)
  const versions = await database.transaction(tx => tx.rows(
    "SELECT 1 FROM managed_package_versions WHERE package_kind='skill' AND package_id=CAST($1 AS BIGINT)", [first.workId]))
  assert.deepEqual(versions, [])
  const second = await create()
  assert.notEqual(second.workId, first.workId)
  assert.equal((await request(path, 'owner', 'DELETE', undefined, first.workId)).status, 409)
  assert.equal((await request(path, 'owner', 'PATCH', { name: 'stale', summary: 'old' }, first.workId)).status, 409)
  assert.equal((await request(path + '/sources', 'owner', 'PUT', skillFiles(code, 'stale'), first.workId)).status, 409)
  assert.deepEqual(await data(await request(path + '/sources')), { commit: null, directories: [], files: [] })
  await data(await request(path + '/sources', 'owner', 'PUT', skillFiles(code, 'New work')))
}, 35_000)

test('a failed remote deletion keeps the draft reserved until the same work retries', async t => {
  const { request } = await start(t)
  const id = 'retry-' + randomUUID()
  const meta = { id, name: '清理失败', summary: '可重试' }
  const path = '/' + id
  const { workId } = await data<{ workId: string }>(await request('', 'owner', 'POST', meta), 201)
  await data(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Retry me')))
  const remove = vi.spyOn(ManagedSkillGit.prototype, 'removeDraft').mockRejectedValueOnce(new GitSkillUnavailable())
  t.onTestFinished(() => { remove.mockRestore() })
  assert.equal((await request(path, 'owner', 'DELETE')).status, 503)
  const list = await data<{ items: { deleting?: boolean; workId: string }[] }>(await request('/mine'))
  assert.equal(list.items[0]?.workId, workId)
  assert.equal(list.items[0]?.deleting, true)
  assert.equal((await request('', 'owner', 'POST', meta)).status, 409)
  assert.equal((await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Blocked'))).status, 409)
  await data(await request(path, 'owner', 'DELETE'))
  assert.equal(remove.mock.calls.length, 2)
  assert.deepEqual(await data(await request('/mine')), { items: [] })
})

test('a lost push acknowledgement cannot orphan a draft or permanently lock the code', async t => {
  const { request } = await start(t)
  const id = 'lost-reply'
  const path = '/' + id
  await data(await request('', 'owner', 'POST', { id, name: '保存', summary: '中断测试' }), 201)
  const write = ManagedSkillGit.prototype.write
  const spy = vi.spyOn(ManagedSkillGit.prototype, 'write')
  t.onTestFinished(() => { spy.mockRestore() })
  let previous: string | null = null
  for (const content of ['First remote write', 'Second write']) {
    spy.mockImplementationOnce(async function (this: ManagedSkillGit, ...args) {
      await write.call(this, ...args)
      throw new GitSkillUnavailable()
    })
    assert.equal((await request(path + '/sources', 'owner', 'PUT', skillFiles(id, content, previous))).status, 503)
    assert.equal((await request(path, 'owner', 'DELETE')).status, 409)
    const current: { commit: string } = await data(await request(path + '/sources'))
    assert.ok(current.commit)
    await data(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, content, current.commit)))
    previous = current.commit
  }
  await data(await request(path, 'owner', 'DELETE'))
  assert.deepEqual(await data(await request('/mine')), { items: [] })
}, 30_000)

test('production managed skill installs pin complete files in the owner directory and release the final reference', async t => {
  const { database, request, identities, usernames, projects, remote } = await start(t, 'runtime')
  await insertOfficialMarketSources(database)
  const id = 'installed-report'
  const install = '/' + id + '/installation'
  const show = (object: string) => execFileSync('git', ['--git-dir', remote, 'show', object], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  await data(await request('', 'owner', 'POST', { id, name: '报告', summary: '安装投影' }), 201)
  const tree = (source: 'mine' | 'official-skill', version: number, username = usernames.owner) =>
    `installed/shared:${username}/${source}/${id}/v${version}`
  const first = skillFiles(id, 'first version')
  const draft = await data<{ commit: string }>(await request('/' + id + '/sources', 'owner', 'PUT', {
    ...first, files: [...first.files, { path: 'references/note.md', content: Buffer.from('pinned resource').toString('base64') }],
  }))
  await data(await request(install, 'owner', 'PUT', { source: 'mine', approval: { commit: draft.commit } }))
  assert.equal(show(tree('mine', 1) + '/references/note.md'), 'pinned resource')
  const head = ref(remote, 'installed/shared')
  await data(await request(install, 'owner', 'PUT', { source: 'mine', version: 1 }))
  assert.equal(ref(remote, 'installed/shared'), head)
  const project = await projects.create(identities.owner, randomUUID(), { name: '安装投影', description: '', icon: 'folder' })
  const projectInstall = install + '?projectId=' + project.id
  await data(await request('/' + id + '/publication', 'owner', 'PUT', { version: 1, categoryId: 'review', requestId: randomUUID() }))
  await data(await request(projectInstall, 'owner', 'PUT', { source: 'market', version: 1 }))
  assert.match(show(tree('mine', 1) + '/SKILL.md'), /first version/)
  assert.match(show(tree('official-skill', 1) + '/SKILL.md'), /first version/)
  const existing = await data<{ source: string; commit: string }>(
    await confirmReplacement(request, install, { source: 'market', version: 1 }, 'mine', id))
  assert.equal(existing.source, 'market')
  assert.notEqual(existing.commit, draft.commit)
  assert.throws(() => show(tree('mine', 1) + '/SKILL.md'))
  const sharedHead = ref(remote, 'installed/shared')
  const stale = await request(install, 'owner', 'DELETE', { expectedSource: 'mine', expectedCommit: draft.commit })
  assert.equal(stale.status, 409)
  assert.equal(errorSchema.parse((await stale.json() as { error: unknown }).error).code, 'MARKET_INSTALLATION_CHANGED')
  assert.equal(ref(remote, 'installed/shared'), sharedHead)
  assert.equal((await request(projectInstall, 'member', 'DELETE')).status, 403)
  assert.equal((await request(projectInstall, 'member', 'PUT', { source: 'market', version: 1 })).status, 403)
  const memberInstall = await data<{ source: string }>(await request(install, 'member', 'PUT', { source: 'market', version: 1 }))
  assert.equal(memberInstall.source, 'market')
  const memberPath = tree('official-skill', 1, usernames.member)
  assert.match(show(memberPath + '/SKILL.md'), /first version/)
  const updated = await data<{ commit: string }>(await request('/' + id + '/sources', 'owner', 'PUT', skillFiles(id, 'second version', draft.commit)))
  await data(await confirmReplacement(request, install, { source: 'mine', approval: { commit: updated.commit } }, 'market', id))
  assert.match(show(tree('mine', 2) + '/SKILL.md'), /second version/)
  assert.match(show(tree('official-skill', 1) + '/SKILL.md'), /first version/)
  await data(await request(install, 'owner', 'DELETE'))
  assert.throws(() => show(tree('mine', 2) + '/SKILL.md'))
  assert.match(show(tree('official-skill', 1) + '/SKILL.md'), /first version/)
  await data(await request(projectInstall, 'owner', 'DELETE'))
  assert.throws(() => show(tree('official-skill', 1) + '/SKILL.md'))
  assert.match(show(memberPath + '/SKILL.md'), /first version/)
}, 60_000)

test('personal and project skill removals survive disabled sources and missing credentials', async t => {
  const { database, request, identities, projects, remote, repository } = await start(t, 'runtime', {})
  const id = 'offline-removal'
  const install = '/' + id + '/installation'
  const project = await projects.create(identities.owner, randomUUID(), { name: '项目卸载', description: '', icon: 'folder' })
  const projectInstall = install + '?projectId=' + project.id
  await data(await request('', 'owner', 'POST', { id, name: '报告', summary: '安装投影' }), 201)
  const draft = await data<{ commit: string }>(await request('/' + id + '/sources', 'owner', 'PUT', skillFiles(id, 'first')))
  await data(await request(projectInstall, 'owner', 'PUT', { source: 'mine', approval: { commit: draft.commit } }))
  await data(await request('/' + id + '/publication', 'owner', 'PUT', { version: 1, categoryId: 'review', requestId: randomUUID() }))
  const market = await data<{ commit: string }>(await request(install, 'member', 'PUT', { source: 'market', version: 1 }))
  const head = ref(remote, 'installed/shared')
  await database.transaction(tx => tx.run("UPDATE market_sources SET enabled=FALSE WHERE source_code='official-skill'"))
  await data(await request(install, 'member', 'DELETE', { expectedSource: 'market', expectedCommit: market.commit }))
  assert.equal(await repository.installation(identities.member, id), null)
  await database.transaction(tx => tx.run("UPDATE market_sources SET enabled=TRUE, git_credential_ciphertext=NULL WHERE source_code='official-skill'"))
  assert.equal((await request(projectInstall, 'member', 'DELETE')).status, 403)
  await data(await request(projectInstall, 'owner', 'DELETE', { expectedSource: 'mine', expectedCommit: draft.commit }))
  assert.equal(await repository.installation(identities.owner, id, project.id), null)
  assert.equal(ref(remote, 'installed/shared'), head)
  const pending = await database.transaction(tx => tx.rows(
    "SELECT scope_type FROM package_install_git_operations WHERE package_kind='skill' AND kind='remove' AND status='pending' ORDER BY scope_type"))
  assert.deepEqual(pending, [{ scope_type: 'project' }, { scope_type: 'user' }])
}, 60_000)

test('same-code skills from different authors keep distinct source directories for v1 and replace only the selected scope', async t => {
  const { request, database, identities, usernames, projects, remote } = await start(t, 'runtime')
  const code = 'weekly-report'
  const path = '/' + code
  const install = path + '/installation'
  const project = await projects.create(identities.owner, randomUUID(), { name: '隔离', description: '', icon: 'folder' })
  const local = install + '?projectId=' + project.id
  const create = async (author: 'owner' | 'member') => {
    await data(await request('', author, 'POST', { id: code, name: '周报', summary: author }), 201)
    const { commit } = await data<{ commit: string }>(await request(path + '/sources', author, 'PUT', skillFiles(code, author + ' content')))
    await data(await request(install, author, 'PUT', { source: 'mine', approval: { commit } }))
    const [row] = await database.transaction(tx => tx.rows<{ id: string | number }>(
      "SELECT id FROM managed_packages WHERE package_kind='skill' AND created_by_user_id=$1 AND package_code=$2", [identities[author].userId, code]))
    return String(row!.id)
  }
  const mine = await create('owner')
  const theirs = await create('member')
  assert.notEqual(mine, theirs)
  await data(await request(local, 'owner', 'PUT', { source: 'mine', version: 1 }))
  await data(await request(path + '/publication', 'member', 'PUT', { version: 1, categoryId: 'review', requestId: randomUUID() }))
  await data(await confirmReplacement(request, install, { source: 'market', version: 1 }, 'mine', code))
  const read = (source: 'mine' | 'official-skill') => execFileSync('git', ['--git-dir', remote, 'show',
    `installed/shared:${usernames.owner}/${source}/${code}/v1/SKILL.md`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.match(read('mine'), /owner content/)
  assert.match(read('official-skill'), /member content/)
  const active = async (suffix: string) => {
    const { files } = await data<{ files: { content: string }[] }>(await request(path + '/sources?view=installed' + suffix))
    return Buffer.from(files[0]!.content, 'base64').toString()
  }
  assert.match(await active(''), /member content/)
  assert.match(await active('&projectId=' + project.id), /owner content/)
  await data(await request(local, 'owner', 'DELETE'))
  assert.throws(() => read('mine'))
  assert.match(read('official-skill'), /member content/)
  await data(await confirmReplacement(request, install, { source: 'mine', version: 1 }, 'market', code))
  assert.match(read('mine'), /owner content/)
  assert.throws(() => read('official-skill'))
}, 60_000)

test('a missing pinned draft leaves the previous installation effective and the failed version publish-ineligible', async t => {
  const { request, identities, repository } = await start(t, 'runtime')
  const id = 'missing-installed-source'
  const install = '/' + id + '/installation'
  await data(await request('', 'owner', 'POST', { id, name: '测试', summary: '安装失败恢复' }), 201)
  const draft = await data<{ commit: string }>(await request('/' + id + '/sources', 'owner', 'PUT', skillFiles(id, 'available')))
  await data(await request(install, 'owner', 'PUT', { source: 'mine', approval: { commit: draft.commit } }))
  const v2 = await repository.createVersion(identities.owner, id, { commit: 'e'.repeat(40) })
  assert.equal((await request(install, 'owner', 'PUT', { source: 'mine', version: v2.version })).ok, false)
  const active = await repository.installation(identities.owner, id)
  assert.equal(active?.version, 1)
  assert.equal(active?.commit, draft.commit)
  assert.equal((await repository.version(identities.owner, id, v2.version)).firstInstalledAt, undefined)
  await data(await request(install, 'owner', 'DELETE'))
  assert.equal(await repository.installation(identities.owner, id), null)
})

async function registerSystemSkill(database: Database, code: string) {
  await database.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
    VALUES ('skill', $1, 'system', 'system', now(), $2::jsonb)`, [code, JSON.stringify({ title: '审核助手', summary: '检查记录' })]))
}

test('system installations are read-only and shared across platform users without managed Git', async t => {
  const { request, identities, database } = await start(t, 'disabled', {})
  const list = '/installations?scope=system'
  assert.equal((await request('/installations?scope=project')).status, 503)
  assert.deepEqual(await data(await request(list)), { items: [] })
  const code = 'review-' + randomUUID()
  await registerSystemSkill(database, code)
  type Entry = { scope: string; source: string; skill: { id: string; name: string; summary: string }; installedAt: string }
  const { items } = await data<{ items: Entry[] }>(await request(list))
  assert.deepEqual(items.map(item => item.skill), [{ id: code, name: '审核助手', summary: '检查记录' }])
  for (const item of items) {
    assert.equal(item.scope, 'system')
    assert.equal(item.source, 'system')
    assert.ok(item.skill.name && item.skill.summary && Number.isFinite(Date.parse(item.installedAt)))
    assert.equal('projectId' in item || 'commit' in item || 'version' in item, false)
  }
  assert.deepEqual(await data(await request(list, 'other')), { items })
  assert.equal((await request(list, 'guest')).status, 401)
  for (const path of [list + '&projectId=anything', list + '&scope=system', '/installations?scope=invalid']) {
    assert.equal((await request(path)).status, 400)
  }
  for (const method of ['PUT', 'DELETE']) {
    assert.equal((await request('/' + code + '/installation?scope=system', 'owner', method)).status, 400)
  }
  await database.transaction(tx => tx.run('UPDATE users SET active = false WHERE user_id = $1',
    [identities.other.userId]))
  assert.equal((await request(list, 'other')).status, 403)
})

test('deleting a managed skill with a built-in ID preserves its system installation', async t => {
  const { request, repository, identities, database } = await start(t, 'fixture', {})
  const id = 'shared-' + randomUUID()
  assert.deepEqual(await data(await request('/installations?scope=effective')), { items: [] })
  await registerSystemSkill(database, id)
  const effective = async () => (await data<{items: {skillCode: string; scope: string}[]}>(
    await request('/installations?scope=effective'))).items.filter(item => item.skillCode === id).map(item => item.scope)
  await data(await request('', 'owner', 'POST', { id, name: '自定义技能', summary: '个人创作' }), 201)
  assert.deepEqual(await data(await request('/installations')), { items: [] })
  await repository.createVersion(identities.owner, id, { commit: 'e'.repeat(40) })
  await data(await request('/' + id + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 }))
  assert.deepEqual(await effective(), ['user'])
  assert.equal((await request('/' + id + '/installation?scope=system', 'owner', 'DELETE')).status, 400)
  assert.equal((await request('/' + id + '/installation', 'owner', 'DELETE', { scope: 'system' })).status, 400)
  assert.equal((await request('/' + id, 'owner', 'DELETE')).status, 409)
  await data(await request('/' + id + '/installation', 'owner', 'DELETE'))
  assert.deepEqual(await effective(), ['system'])
  await data(await request('/' + id, 'owner', 'DELETE'))
  const { items } = await data<{ items: { skill: { id: string } }[] }>(await request('/installations?scope=system'))
  assert.ok(items.some(item => item.skill.id === id))
})

test('skill creation enforces directory names while existing skills retain their original IDs', async t => {
  const { database, request, identities, repository } = await start(t)
  await insertOfficialMarketSources(database)
  const metadata = { name: '会议纪要', summary: '整理记录' }
  const legacyId = '2fa-' + randomUUID()
  for (const id of [legacyId, '123', 'con', 'lpt1', 'meeting--notes', '会议纪要']) {
    const response = await request('', 'owner', 'POST', { ...metadata, id })
    assert.equal(response.status, 400, id)
  }
  assert.deepEqual(await data(await request('/mine')), { items: [] })

  await repository.create(identities.owner, { ...metadata, id: legacyId })
  const path = '/' + legacyId
  const { skill } = await data<{ skill: { id: string } }>(await request(path + '/detail'))
  assert.equal(skill.id, legacyId)
  await data(await request(path, 'owner', 'PATCH', { ...metadata, name: '既有技能' }))
  const { commit } = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT',
    skillFiles(legacyId, '整理会议决议。')))
  const { version } = await data<{ version: number }>(await request(path + '/installation', 'owner', 'PUT', {
    source: 'mine', approval: { commit },
  }))
  await data(await request(path + '/publication', 'owner', 'PUT', { version, categoryId: 'office', requestId: randomUUID() }))
  const installed = await data<{ skill: { id: string } }>(await request(path + '/installation', 'member', 'PUT', { source: 'market', version }))
  assert.equal(installed.skill.id, legacyId)
}, 30_000)

test('the same skill pins independent personal and private project snapshots', async t => {
  const { database, request, identities, projects } = await start(t)
  await insertOfficialMarketSources(database)
  const { id: projectId } = await projects.create(identities.owner, randomUUID(), { name: '质检', description: '', icon: 'folder' })
  const project = '?projectId=' + projectId
  const id = 'inspection-' + randomUUID()
  const path = '/' + id
  const install = path + '/installation'
  const source = path + '/sources'
  const installedSource = source + '?view=installed'
  const metadata = { id, name: '巡检', summary: '核查设备记录' }
  type Installation = { version: number; commit: string; projectId?: string }
  type Catalog = { items: { installation: Installation | null }[] }

  await data(await request('', 'owner', 'POST', metadata), 201)
  const v1 = await data<{ commit: string }>(await request(source, 'owner', 'PUT', skillFiles(id, 'Project approved instructions')))
  assert.equal((await request(install + '?projectId=', 'owner', 'PUT', { source: 'mine', version: 1 })).status, 400)
  const installed = await data<Installation>(await request(install + project, 'owner', 'PUT', { source: 'mine', approval: { commit: v1.commit } }))
  assert.equal(installed.projectId, projectId)
  assert.deepEqual(await data(await request('/installations')), { items: [] })
  for (const audience of ['member', 'other'] as const) {
    assert.equal((await request('/installations' + project, audience)).status, 403)
    assert.equal((await request(installedSource + '&projectId=' + projectId, audience)).status, 403)
    assert.equal((await request(install + project, audience, 'DELETE')).status, 403)
  }
  const snapshot = await data<{ files: { content: string }[] }>(await request(installedSource + '&projectId=' + projectId))
  assert.match(Buffer.from(snapshot.files[0]!.content, 'base64').toString(), /Project approved instructions/)
  assert.equal((await request(source, 'member')).status, 404)
  assert.equal((await request(install + project, 'member', 'PUT', { source: 'mine', version: 1 })).status, 403)
  assert.equal((await request(installedSource, 'member')).status, 404)

  const v2 = await data<{ commit: string }>(await request(source, 'owner', 'PUT', skillFiles(id, 'Personal updated instructions', v1.commit)))
  await data(await request(install, 'owner', 'PUT', { source: 'mine', approval: { commit: v2.commit } }))
  await data(await request(install, 'owner', 'DELETE'))
  await data(await request(path + '/publication', 'owner', 'PUT', {
    version: 2, categoryId: 'review', requestId: randomUUID(),
  }))
  await data(await request(install, 'owner', 'PUT', { source: 'market', version: 2 }))
  const personalDetail = await data<{ installation: Installation }>(await request(path + '/detail'))
  const projectDetail = await data<{ installation: Installation }>(await request(path + '/detail' + project))
  assert.equal(personalDetail.installation.version, 2)
  assert.equal(personalDetail.installation.projectId, undefined)
  assert.equal(projectDetail.installation.commit, v1.commit)
  const effectivePath = '/installations?scope=effective&projectId=' + projectId
  const chosen = async () => (await data<{ items: { skillCode: string }[] }>(await request(effectivePath)))
    .items.filter(item => item.skillCode === id)
  assert.deepEqual(await chosen(), [{ scope: 'project', projectId, skillCode: id, source: 'mine', version: 1, commit: v1.commit }])
  assert.equal((await request(effectivePath, 'member')).status, 403)
  assert.equal((await request(effectivePath + '&projectId=' + projectId)).status, 400)
  assert.equal((await data<Catalog>(await request('/market' + project))).items[0]!.installation?.version, 1)
  assert.equal((await request('/market' + project, 'member')).status, 403)
  assert.equal((await data<Catalog>(await request('/market', 'member'))).items[0]!.installation, null)
  assert.deepEqual(await data(await request(installedSource + '&projectId=' + projectId)), snapshot)
  const secondProject = await projects.create(identities.owner, randomUUID(), { name: '计量', description: '', icon: 'folder' })
  assert.deepEqual(await data(await request('/installations?projectId=' + secondProject.id)), { items: [] })

  const secondScope = '?projectId=' + secondProject.id
  await data(await request(install + secondScope, 'owner', 'PUT', { source: 'mine', version: 1 }))
  assert.equal((await request(install + project, 'member', 'PUT', { source: 'market', version: 2 })).status, 403)
  await data(await confirmReplacement(request, install + project, { source: 'market', version: 2 }, 'mine', id))
  const projectList = '/installations?scope=project'
  const projectRows = async (user: keyof typeof identities) =>
    (await data<{ items: (Installation & { projectName: string })[] }>(await request(projectList, user))).items
  assert.deepEqual((await projectRows('owner')).map(row => row.projectName).sort(), ['计量', '质检'])
  assert.equal((await projectRows('owner')).find(row => row.projectId === projectId)?.version, 2)
  assert.deepEqual(await projectRows('member'), [])
  assert.deepEqual(await projectRows('other'), [])
  assert.equal((await request(projectList + '&projectId=' + projectId)).status, 400)
  assert.equal((await request(projectList + '&scope=project')).status, 400)
  assert.equal((await request(install + '?scope=project', 'owner', 'DELETE')).status, 400)
  await data(await request(path + '/publication', 'owner', 'DELETE'))
  const updated = await data<{ files: { content: string }[] }>(await request(installedSource + '&projectId=' + projectId))
  assert.match(Buffer.from(updated.files[0]!.content, 'base64').toString(), /Personal updated instructions/)
  assert.equal((await request(path, 'owner', 'DELETE')).status, 409)
  assert.equal((await data<{ items: Installation[] }>(await request('/installations' + project))).items.length, 1)
  const detail = await data<{ usage: unknown }>(await request(path + '/detail'))
  assert.deepEqual(detail.usage, { users: 1, projects: 2, pending: false })
  await data(await request(path + '/archive', 'owner', 'POST'))
  assert.deepEqual(await data(await request('/mine')), { items: [] })
  assert.equal((await data<{ items: { id: string }[] }>(await request('/mine?archived=true'))).items[0]?.id, id)
  assert.equal((await request(path + '/detail')).status, 404)
  assert.equal((await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 2 })).status, 404)
  assert.deepEqual(await data(await request(installedSource + '&projectId=' + projectId)), updated)
  assert.deepEqual(await data(await request(installedSource + '&projectId=' + secondProject.id)), snapshot)
  assert.deepEqual(await data(await request(installedSource)), updated)
  await data(await request(install + project, 'owner', 'DELETE'))
  assert.deepEqual(await chosen(), [{ scope: 'user', skillCode: id, source: 'market', version: 2,
    commit: personalDetail.installation.commit }])
  await data(await request(install, 'owner', 'DELETE'))
  assert.deepEqual(await chosen(), [])
  const remaining = await data<{ items: Installation[] }>(await request('/installations' + secondScope))
  assert.equal(remaining.items[0]?.commit, v1.commit)
  await data(await request(install + secondScope, 'owner', 'DELETE'))
  await projects.remove(identities.owner, secondProject.id)
  await data(await request(path + '/restore', 'owner', 'POST'))
  assert.equal((await data<{ published: { status: string } }>(await request(path + '/detail'))).published.status, 'unlisted')
  assert.equal((await request(path, 'owner', 'DELETE')).status, 409)
  await data(await request(path + '/archive', 'owner', 'POST'))
}, 45_000)

test('requires explicit confirmation to import an archive with a different skill name', async t => {
  const { request } = await start(t)
  const id = 'imported-' + randomUUID()
  const route = '/' + id
  await data(await request('', 'owner', 'POST', { id, name: '归档技能', summary: '整理记录' }), 201)
  const entry = '\uFEFF---\r\n# Keep this comment\r\nname: |- # Keep the name comment\r\n  meeting-notes\r\ndescription: Organize notes\r\n---\r\n\r\nRead the [guide](references/guide.md) before replying.\r\n'
  const guide = { path: 'references/guide.md', content: Buffer.from('Keep this file intact.').toString('base64') }
  const input = { operation: 'import', baseCommit: null, directories: ['references'],
    files: [{ path: 'SKILL.md', content: Buffer.from(entry).toString('base64') }, guide] }

  for (const renameFrom of [undefined, 'other-name']) {
    const conflict = await request(route + '/sources', 'owner', 'PUT', { ...input, renameFrom })
    assert.equal(conflict.status, 422)
    const body = await conflict.json() as { error: { code: string; details: { importedSkillName: string } } }
    assert.equal(body.error.code, 'SKILL_ENTRY_NAME_MISMATCH')
    assert.equal(body.error.details.importedSkillName, 'meeting-notes')
    assert.deepEqual(await data(await request(route + '/sources')), { commit: null, directories: [], files: [] })
  }

  const rejected = await request(route + '/sources', 'owner', 'PUT', { ...input, operation: 'initialize', renameFrom: 'meeting-notes' })
  assert.equal(rejected.status, 400)
  const invalidName = await request(route + '/sources', 'owner', 'PUT', {
    ...input, files: [{ ...input.files[0]!, content: Buffer.from(entry.replace('meeting-notes', 'Meeting_Notes')).toString('base64') }, guide],
  })
  assert.equal(invalidName.status, 422)
  const invalidBody = await invalidName.json() as { error: { code: string } }
  assert.equal(invalidBody.error.code, 'SKILL_ENTRY_NAME_INVALID')
  const renamed = await data<{ commit: string; files: typeof input.files }>(
    await request(route + '/sources', 'owner', 'PUT', { ...input, renameFrom: 'meeting-notes' }))
  const expected = entry.replace('name: |- # Keep the name comment\r\n  meeting-notes', `name: "${id}" # Keep the name comment`)
  assert.equal(Buffer.from(renamed.files[0]!.content, 'base64').toString(), expected)
  assert.deepEqual(renamed.files.find(file => file.path === guide.path), guide)
  const repeated = await data<{ commit: string }>(
    await request(route + '/sources', 'owner', 'PUT', { ...input, renameFrom: 'meeting-notes' }))
  assert.equal(repeated.commit, renamed.commit)
  const changed = { ...input, renameFrom: 'meeting-notes',
    files: [input.files[0]!, { ...guide, content: Buffer.from('A different file.').toString('base64') }] }
  assert.equal((await request(route + '/sources', 'owner', 'PUT', changed)).status, 409)
  const aligned = { ...input, baseCommit: renamed.commit, files: renamed.files }
  const alignedImport = await data<{ commit: string }>(await request(route + '/sources', 'owner', 'PUT', aligned))
  assert.equal(alignedImport.commit, renamed.commit)
  assert.equal((await request(route + '/sources', 'owner', 'PUT', { ...aligned, renameFrom: 'meeting-notes' })).status, 400)

  const download = await request(route + '/trial-package?commit=' + renamed.commit)
  assert.equal(download.status, 200)
  const zip = unzipSync(new Uint8Array(await download.arrayBuffer()))
  assert.equal(Buffer.from(zip[id + '/SKILL.md']!).toString(), expected)
  assert.equal(Buffer.from(zip[id + '/' + guide.path]!).toString('base64'), guide.content)
}, 30_000)

test('pins a private install, publishes a market snapshot and preserves old installs after an update and unlisting', async t => {
  const { database, request, remote, identities } = await start(t)
  await insertOfficialMarketSources(database)
  const id = 'minutes-' + randomUUID()
  const path = '/' + id
  await data(await request('', 'owner', 'POST', { id, name: '会议纪要', summary: '整理会议' }), 201)
  assert.equal((await request('', 'owner', 'POST', { id, name: '会议纪要', summary: '同一作者' })).status, 409)
  await data(await request('', 'other', 'POST', { id, name: '会议纪要', summary: '另一个用户' }), 201)
  assert.equal((await request(path, 'owner', 'PATCH', { id: 'new-id', name: '会议纪要', summary: '整理会议' })).status, 400)
  assert.equal((await request(path + '/sources', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 })).status, 404)

  const empty = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, '# 草稿')))
  const incomplete = { commit: empty.commit }
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { approval: incomplete, categoryId: 'office', requestId: randomUUID() })).status, 400)
  const rejectedInstall = await request(path + '/installation', 'owner', 'PUT', { source: 'mine', approval: incomplete })
  assert.equal(rejectedInstall.status, 422)
  const failure = await rejectedInstall.json() as { error: { code: string; message: string } }
  assert.equal(failure.error.code, 'SKILL_BODY_REQUIRED')
  assert.match(failure.error.message, /标题下补充.*保存后重试/)
  assert.deepEqual((await data<{ versions: unknown[] }>(await request(path + '/detail'))).versions, [])
  const first = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'First version', empty.commit)))
  assert.equal((await request(path + '/versions', 'owner', 'POST', {})).status, 400)
  const approval = { commit: first.commit }
  const publication = { version: 1, categoryId: 'office', requestId: randomUUID() }
  const approved = await data<{ commit: string }>(await request(path + '/versions', 'owner', 'POST', approval), 201)
  assert.equal(approved.commit, first.commit)
  assert.equal('scenario' in approved || 'result' in approved, false)
  const uninstalled = await request(path + '/publication', 'owner', 'PUT', publication)
  assert.equal(uninstalled.status, 409)
  const blockedPublication = await uninstalled.json() as { error: { code: string } }
  assert.equal(blockedPublication.error.code, 'SKILL_INSTALL_REQUIRED')
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'mine', approval })).status, 404)
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'market', approval })).status, 400)
  assert.equal((await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1, approval })).status, 400)
  const privateInstall = await data<{ version: number; commit: string }>(await request(path + '/installation', 'owner', 'PUT', { source: 'mine', approval }))
  assert.equal(privateInstall.version, 1)
  assert.equal(privateInstall.commit, first.commit)
  const detail = await data<{ versions: { firstInstalledAt?: string }[] }>(await request(path + '/detail'))
  assert.ok(Number.isFinite(Date.parse(detail.versions[0]?.firstInstalledAt ?? '')))
  assert.throws(() => ref(remote, 'market/shared'))
  assert.equal((await data<{ items: unknown[] }>(await request('/installations'))).items.length, 1)
  assert.equal((await data<{ items: unknown[] }>(await request('/market', 'member'))).items.length, 0)

  assert.equal((await request(path + '/publication', 'member', 'PUT', publication)).status, 404)
  const anotherRequest = { ...publication, requestId: randomUUID() }
  const [published, duplicate] = await Promise.all([publication, anotherRequest].map(async input =>
    data<{ version: number }>(await request(path + '/publication', 'owner', 'PUT', input))))
  assert.ok(published)
  assert.equal(published.version, 1)
  assert.deepEqual(duplicate, published)
  const assertOfficialPin = async (version: number, commit: string) => {
    const cards = await database.transaction(tx => tx.rows(`SELECT m.version_number, m.market_commit,
      p.version_number AS release_version, p.market_commit AS release_commit
      FROM market_items m JOIN managed_package_releases p
        ON p.package_kind=m.kind AND p.package_id=m.skill_id AND p.request_id=m.request_id
      WHERE m.source_type='official' AND m.kind='skill' AND m.skill_code=$1`, [id]))
    assert.deepEqual(cards, [{ version_number: version, market_commit: commit, release_version: version, release_commit: commit }])
  }
  const firstMarket = ref(remote, 'market/shared')
  await assertOfficialPin(1, firstMarket)
  assert.equal(execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', firstMarket], { encoding: 'utf8' }).includes(`skills/${id}/SKILL.md`), true)
  await data(await request(path + '/publication', 'owner', 'PUT', publication))
  assert.equal(ref(remote, 'market/shared'), firstMarket)
  assert.equal((await data<{ items: unknown[] }>(await request('/market?category=' + encodeURIComponent('办公'), 'member'))).items.length, 1)
  assert.equal((await data<{ items: unknown[] }>(await request('/market', 'other'))).items.length, 1)
  await data(await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 1 }))
  assert.equal(ref(remote, 'market/shared'), firstMarket)

  const second = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Second version', first.commit)))
  assert.equal((await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Stale write', first.commit))).status, 409)
  const approval2 = { commit: second.commit }
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { approval: approval2, categoryId: 'office', requestId: randomUUID() })).status, 400)
  await data(await request(path + '/installation', 'owner', 'PUT', { source: 'mine', approval: approval2 }))
  const newRelease = { ...publication, version: 2, requestId: randomUUID() }
  const v2 = await data<{ version: number }>(await request(path + '/publication', 'owner', 'PUT', newRelease))
  assert.equal(v2.version, 2)
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { ...newRelease, requestId: publication.requestId })).status, 409)
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { categoryId: 'office', version: 1, requestId: randomUUID() })).status, 409)
  assert.equal((await data<{ status: string }>(await request(path + '/publication', 'owner', 'PUT', anotherRequest))).status, 'unlisted')
  assert.notEqual(ref(remote, 'market/shared'), firstMarket)
  await assertOfficialPin(2, ref(remote, 'market/shared'))
  const installed = await data<{ files: Array<{ content: string }> }>(await request(path + '/sources?view=installed', 'member'))
  assert.match(Buffer.from(installed.files[0]!.content, 'base64').toString(), /First version/)
  await data(await request(path + '/publication', 'owner', 'DELETE'))
  assert.equal((await data<{ status: string }>(await request(path + '/publication', 'owner', 'PUT', newRelease))).status, 'unlisted')
  assert.equal((await request(path + '/sources?view=market', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 2 })).status, 404)
  assert.deepEqual(await data(await request(path + '/sources?view=installed', 'member')), installed)
}, 60_000)
