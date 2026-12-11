import { insertOfficialMarketSources } from './official-market-fixture.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { createManagedSkills } from '../src/modules/managed-skills/runtime.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { createAgentServer } from '../src/server.js'

async function start(t: TestContext, mode: 'fixture' | 'disabled' | 'runtime' = 'fixture') {
  const directory = mkdtempSync(join(tmpdir(), 'managed-skills-http-'))
  const remote = join(directory, 'remote.git')
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database)
  const identities = { owner: { userId: randomUUID() }, member: { userId: randomUUID() },
    other: { userId: randomUUID() } }
  const managed = mode === 'runtime' ? await createManagedSkills(database, {
    remote, storageDirectory: directory, initializeRemote: false, protectedPaths: [],
  }) : { repository: new ManagedSkillRepository(database), git: new ManagedSkillGit({ remote, cacheDirectory: join(directory, 'cache') }) }
  assert.ok(managed)
  const repository = managed.repository
  const app = createAgentServer({ store, provider: new MockProvider(), managedSkills: mode === 'disabled' ? undefined : managed, identity(request) {
    return identities[request.headers.authorization as keyof typeof identities] ?? null
  } })
  t.onTestFinished(async () => {
    try { await app.close() } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  for (const actor of Object.values(identities)) await store.ensureLocalActor(actor)
  const origin = await app.start(0)
  return {
    remote, identities, repository, projects: store.projectManagement, database,
    request(path: string, audience: keyof typeof identities | 'guest' = 'owner', method = 'GET', body?: unknown) {
      return fetch(`${origin}/api/v1/skills${path}`, { method, headers: { Authorization: audience,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    },
  }
}

async function data<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json() as { success: boolean; data: T }
  assert.equal(response.status, status, JSON.stringify(body))
  assert.equal(body.success, true)
  return body.data
}

function ref(remote: string, branch: string) {
  return execFileSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/' + branch], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function skillFiles(code: string, text: string, baseCommit: string | null = null) {
  return { baseCommit, directories: ['agents', 'assets', 'references', 'scripts'],
    files: [{ path: 'SKILL.md', content: Buffer.from(`---\nname: ${code}\ndescription: test skill\n---\n\n${text}`).toString('base64') }] }
}

test('production managed skill installs pin complete files in the owner directory and release the final reference', async t => {
  const { database, request, identities, projects, remote } = await start(t, 'runtime')
  await insertOfficialMarketSources(database)
  const id = 'installed-report'
  const install = '/' + id + '/installation'
  const path = 'users/' + identities.owner.userId + '/' + id
  const tree = (version: number) => 'installed-v67:' + path + '/v' + version + '/' + id
  const show = (object: string) => execFileSync('git', ['--git-dir', remote, 'show', object], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const trial = { scenario: '阅读报告', result: '已验证' }
  await data(await request('', 'owner', 'POST', { id, name: '报告', summary: '安装投影' }), 201)
  const first = skillFiles(id, 'first version')
  const draft = await data<{ commit: string }>(await request('/' + id + '/sources', 'owner', 'PUT', {
    ...first, files: [...first.files, { path: 'references/note.md', content: Buffer.from('pinned resource').toString('base64') }],
  }))
  await data(await request(install, 'owner', 'PUT', { source: 'mine', approval: { ...trial, commit: draft.commit } }))
  assert.equal(show(tree(1) + '/references/note.md'), 'pinned resource')
  const head = ref(remote, 'installed-v67')
  await data(await request(install, 'owner', 'PUT', { source: 'mine', version: 1 }))
  assert.equal(ref(remote, 'installed-v67'), head)
  const project = await projects.create(identities.owner, randomUUID(), { name: '安装投影', description: '', icon: 'folder' })
  const projectInstall = install + '?projectId=' + project.id
  await data(await request('/' + id + '/publication', 'owner', 'PUT', { version: 1, categoryId: 'review', requestId: randomUUID() }))
  await data(await request(projectInstall, 'owner', 'PUT', { source: 'market', version: 1 }))
  const existing = await data<{ source: string; commit: string }>(await request(install, 'owner', 'PUT', { source: 'market', version: 1 }))
  assert.equal(existing.source, 'mine')
  assert.equal(existing.commit, draft.commit)
  assert.equal(ref(remote, 'installed-v67'), head)
  assert.equal((await request(projectInstall, 'member', 'DELETE')).status, 403)
  assert.equal((await request(projectInstall, 'member', 'PUT', { source: 'market', version: 1 })).status, 403)
  const memberInstall = await data<{ source: string }>(await request(install, 'member', 'PUT', { source: 'market', version: 1 }))
  assert.equal(memberInstall.source, 'market')
  const memberPath = 'users/' + identities.member.userId + '/' + id + '/v1/' + id
  assert.match(show('installed-v67:' + memberPath + '/SKILL.md'), /first version/)
  const updated = await data<{ commit: string }>(await request('/' + id + '/sources', 'owner', 'PUT', skillFiles(id, 'second version', draft.commit)))
  await data(await request(install, 'owner', 'PUT', { source: 'mine', approval: { ...trial, commit: updated.commit } }))
  assert.match(show(tree(2) + '/SKILL.md'), /second version/)
  assert.match(show(tree(1) + '/SKILL.md'), /first version/)
  await data(await request(install, 'owner', 'DELETE'))
  assert.throws(() => show(tree(2) + '/SKILL.md'))
  assert.match(show(tree(1) + '/SKILL.md'), /first version/)
  await data(await request(projectInstall, 'owner', 'DELETE'))
  assert.throws(() => show(tree(1) + '/SKILL.md'))
  assert.match(show('installed-v67:' + memberPath + '/SKILL.md'), /first version/)
}, 60_000)

test('a missing pinned draft leaves the previous installation effective and the failed version publish-ineligible', async t => {
  const { request, identities, repository } = await start(t, 'runtime')
  const id = 'missing-installed-source'
  const install = '/' + id + '/installation'
  const trial = { scenario: '试跑', result: '成功' }
  await data(await request('', 'owner', 'POST', { id, name: '测试', summary: '安装失败恢复' }), 201)
  const draft = await data<{ commit: string }>(await request('/' + id + '/sources', 'owner', 'PUT', skillFiles(id, 'available')))
  await data(await request(install, 'owner', 'PUT', { source: 'mine', approval: { ...trial, commit: draft.commit } }))
  const v2 = await repository.createVersion(identities.owner, id, { ...trial, commit: 'e'.repeat(40) })
  assert.equal((await request(install, 'owner', 'PUT', { source: 'mine', version: v2.version })).ok, false)
  const active = await repository.installation(identities.owner, id)
  assert.equal(active?.version, 1)
  assert.equal(active?.commit, draft.commit)
  assert.equal((await repository.version(identities.owner, id, v2.version)).firstInstalledAt, undefined)
  await data(await request(install, 'owner', 'DELETE'))
  assert.equal(await repository.installation(identities.owner, id), null)
})

test('system installations are read-only and shared across platform users without managed Git', async t => {
  const { request, identities, database } = await start(t, 'disabled')
  const list = '/installations?scope=system'
  assert.equal((await request('/installations?scope=project')).status, 503)
  type Entry = { scope: string; source: string; skill: { id: string; name: string; summary: string }; installedAt: string }
  const { items } = await data<{ items: Entry[] }>(await request(list))
  assert.deepEqual(items.map(item => item.skill.id), ['skill-creator', 'skill-installer'])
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
    assert.equal((await request('/skill-creator/installation?scope=system', 'owner', method)).status, 400)
  }
  await database.transaction(tx => tx.run('UPDATE users SET active = false WHERE user_id = $1',
    [identities.other.userId]))
  assert.equal((await request(list, 'other')).status, 403)
})

test('deleting a managed skill with a built-in ID preserves its system installation', async t => {
  const { request, repository, identities } = await start(t)
  const id = 'skill-creator'
  await data(await request('', 'owner', 'POST', { id, name: '自定义技能', summary: '个人创作' }), 201)
  assert.deepEqual(await data(await request('/installations')), { items: [] })
  await repository.createVersion(identities.owner, id, { commit: 'e'.repeat(40), scenario: '创建', result: '成功' })
  await data(await request('/' + id + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 }))
  assert.equal((await request('/' + id + '/installation?scope=system', 'owner', 'DELETE')).status, 400)
  assert.equal((await request('/' + id + '/installation', 'owner', 'DELETE', { scope: 'system' })).status, 400)
  assert.equal((await request('/' + id, 'owner', 'DELETE')).status, 409)
  await data(await request('/' + id + '/installation', 'owner', 'DELETE'))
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
    source: 'mine', approval: { commit, scenario: '会议纪要', result: '已核对决议' },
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
  const trial = { scenario: '设备巡检', result: '核对异常设备' }
  const metadata = { id, name: '巡检', summary: '核查设备记录' }
  type Installation = { version: number; commit: string; projectId?: string }
  type Catalog = { items: { installation: Installation | null }[] }

  await data(await request('', 'owner', 'POST', metadata), 201)
  const v1 = await data<{ commit: string }>(await request(source, 'owner', 'PUT', skillFiles(id, 'Project approved instructions')))
  assert.equal((await request(install + '?projectId=', 'owner', 'PUT', { source: 'mine', version: 1 })).status, 400)
  const installed = await data<Installation>(await request(install + project, 'owner', 'PUT', { source: 'mine', approval: { ...trial, commit: v1.commit } }))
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
  await data(await request(install, 'owner', 'PUT', { source: 'mine', approval: { ...trial, commit: v2.commit } }))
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
  assert.equal((await data<Catalog>(await request('/market' + project))).items[0]!.installation?.version, 1)
  assert.equal((await request('/market' + project, 'member')).status, 403)
  assert.equal((await data<Catalog>(await request('/market', 'member'))).items[0]!.installation, null)
  assert.deepEqual(await data(await request(installedSource + '&projectId=' + projectId)), snapshot)
  const secondProject = await projects.create(identities.owner, randomUUID(), { name: '计量', description: '', icon: 'folder' })
  assert.deepEqual(await data(await request('/installations?projectId=' + secondProject.id)), { items: [] })

  const secondScope = '?projectId=' + secondProject.id
  await data(await request(install + secondScope, 'owner', 'PUT', { source: 'mine', version: 1 }))
  assert.equal((await request(install + project, 'member', 'PUT', { source: 'market', version: 2 })).status, 403)
  await data(await request(install + project, 'owner', 'PUT', { source: 'market', version: 2 }))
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
  await data(await request(install, 'owner', 'DELETE'))
  assert.equal((await request(path, 'owner', 'DELETE')).status, 409)
  assert.equal((await data<{ items: Installation[] }>(await request('/installations' + project))).items.length, 1)
  await data(await request(install + project, 'owner', 'DELETE'))
  const remaining = await data<{ items: Installation[] }>(await request('/installations' + secondScope))
  assert.equal(remaining.items[0]?.commit, v1.commit)
  await projects.remove(identities.owner, secondProject.id)
  await data(await request(path, 'owner', 'DELETE'))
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
  assert.equal((await request('', 'other', 'POST', { id, name: '会议纪要', summary: '另一个用户' })).status, 409)
  assert.equal((await request(path, 'owner', 'PATCH', { id: 'new-id', name: '会议纪要', summary: '整理会议' })).status, 400)
  assert.equal((await request(path + '/sources', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 })).status, 404)

  const empty = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, '# 草稿')))
  const incomplete = { commit: empty.commit, scenario: '周会', result: '已试跑' }
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { approval: incomplete, categoryId: 'office', requestId: randomUUID() })).status, 400)
  const rejectedInstall = await request(path + '/installation', 'owner', 'PUT', { source: 'mine', approval: incomplete })
  assert.equal(rejectedInstall.status, 422)
  const failure = await rejectedInstall.json() as { error: { code: string; message: string } }
  assert.equal(failure.error.code, 'SKILL_BODY_REQUIRED')
  assert.match(failure.error.message, /标题下补充.*保存后重试/)
  assert.deepEqual((await data<{ versions: unknown[] }>(await request(path + '/detail'))).versions, [])
  const first = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'First version', empty.commit)))
  assert.equal((await request(path + '/versions', 'owner', 'POST', { commit: first.commit })).status, 400)
  const approval = { commit: first.commit, scenario: '周会', result: '正确整理决议' }
  const publication = { version: 1, categoryId: 'office', requestId: randomUUID() }
  await data(await request(path + '/versions', 'owner', 'POST', approval), 201)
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
  assert.throws(() => ref(remote, 'market-v67'))
  assert.equal((await data<{ items: unknown[] }>(await request('/installations'))).items.length, 1)
  assert.equal((await data<{ items: unknown[] }>(await request('/market', 'member'))).items.length, 0)

  assert.equal((await request(path + '/publication', 'member', 'PUT', publication)).status, 404)
  const anotherRequest = { ...publication, requestId: randomUUID() }
  const [published, duplicate] = await Promise.all([publication, anotherRequest].map(async input =>
    data<{ version: number }>(await request(path + '/publication', 'owner', 'PUT', input))))
  assert.ok(published)
  assert.equal(published.version, 1)
  assert.deepEqual(duplicate, published)
  const firstMarket = ref(remote, 'market-v67')
  assert.equal(execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', firstMarket], { encoding: 'utf8' }).includes(`skills/${id}/SKILL.md`), true)
  await data(await request(path + '/publication', 'owner', 'PUT', publication))
  assert.equal(ref(remote, 'market-v67'), firstMarket)
  assert.equal((await data<{ items: unknown[] }>(await request('/market?category=' + encodeURIComponent('办公'), 'member'))).items.length, 1)
  assert.equal((await data<{ items: unknown[] }>(await request('/market', 'other'))).items.length, 1)
  await data(await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 1 }))
  assert.equal(ref(remote, 'market-v67'), firstMarket)

  const second = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Second version', first.commit)))
  assert.equal((await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Stale write', first.commit))).status, 409)
  const approval2 = { commit: second.commit, scenario: '复盘', result: '支持行动项' }
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { approval: approval2, categoryId: 'office', requestId: randomUUID() })).status, 400)
  await data(await request(path + '/installation', 'owner', 'PUT', { source: 'mine', approval: approval2 }))
  const newRelease = { ...publication, version: 2, requestId: randomUUID() }
  const v2 = await data<{ version: number }>(await request(path + '/publication', 'owner', 'PUT', newRelease))
  assert.equal(v2.version, 2)
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { ...newRelease, requestId: publication.requestId })).status, 409)
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { categoryId: 'office', version: 1, requestId: randomUUID() })).status, 409)
  assert.equal((await data<{ status: string }>(await request(path + '/publication', 'owner', 'PUT', anotherRequest))).status, 'unlisted')
  assert.notEqual(ref(remote, 'market-v67'), firstMarket)
  const installed = await data<{ files: Array<{ content: string }> }>(await request(path + '/sources?view=installed', 'member'))
  assert.match(Buffer.from(installed.files[0]!.content, 'base64').toString(), /First version/)
  await data(await request(path + '/publication', 'owner', 'DELETE'))
  assert.equal((await data<{ status: string }>(await request(path + '/publication', 'owner', 'PUT', newRelease))).status, 'unlisted')
  assert.equal((await request(path + '/sources?view=market', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 2 })).status, 404)
  assert.deepEqual(await data(await request(path + '/sources?view=installed', 'member')), installed)
}, 60_000)
