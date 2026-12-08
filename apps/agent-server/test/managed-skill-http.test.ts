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
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { createAgentServer } from '../src/server.js'

async function start(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'managed-skills-http-'))
  const remote = join(directory, 'remote.git')
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database)
  const workspaceId = randomUUID()
  const identities = { owner: { workspaceId, userId: randomUUID() }, member: { workspaceId, userId: randomUUID() },
    other: { workspaceId: randomUUID(), userId: randomUUID() } }
  const app = createAgentServer({ store, provider: new MockProvider(), managedSkills: {
    repository: new ManagedSkillRepository(database),
    git: new ManagedSkillGit({ remote, cacheDirectory: join(directory, 'cache') }),
  }, identity(request) {
    return identities[request.headers.authorization as keyof typeof identities] ?? null
  } })
  t.onTestFinished(async () => {
    try { await app.close() } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  for (const actor of Object.values(identities)) await store.ensureLocalActor(actor)
  const origin = await app.start(0)
  return { remote, identities, request(path: string, audience: keyof typeof identities = 'owner', method = 'GET', body?: unknown) {
    return fetch(`${origin}/api/v1/skills${path}`, { method, headers: { Authorization: audience,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  } }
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
  const { request, remote, identities } = await start(t)
  const id = 'minutes-' + randomUUID()
  const path = '/' + id
  await data(await request('', 'owner', 'POST', { id, name: '会议纪要', summary: '整理会议' }), 201)
  assert.equal((await request('', 'other', 'POST', { id, name: '会议纪要', summary: '另一个工作区' })).status, 409)
  assert.equal((await request(path, 'owner', 'PATCH', { id: 'new-id', name: '会议纪要', summary: '整理会议' })).status, 400)
  assert.equal((await request(path + '/sources', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 })).status, 404)

  const empty = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, '# 草稿')))
  const incomplete = { commit: empty.commit, scenario: '周会', result: '已试跑' }
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { approval: incomplete, category: '办公', requestId: randomUUID() })).status, 422)
  const rejectedInstall = await request(path + '/installation', 'owner', 'PUT', { source: 'mine', approval: incomplete })
  assert.equal(rejectedInstall.status, 422)
  const failure = await rejectedInstall.json() as { error: { code: string; message: string } }
  assert.equal(failure.error.code, 'SKILL_BODY_REQUIRED')
  assert.match(failure.error.message, /标题下补充.*保存后重试/)
  assert.deepEqual((await data<{ versions: unknown[] }>(await request(path + '/detail'))).versions, [])
  const first = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'First version', empty.commit)))
  assert.equal((await request(path + '/versions', 'owner', 'POST', { commit: first.commit })).status, 400)
  const approval = { commit: first.commit, scenario: '周会', result: '正确整理决议' }
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'mine', approval })).status, 404)
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'market', approval })).status, 400)
  assert.equal((await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1, approval })).status, 400)
  const privateInstall = await data<{ version: number; commit: string }>(await request(path + '/installation', 'owner', 'PUT', { source: 'mine', approval }))
  assert.equal(privateInstall.version, 1)
  assert.equal(privateInstall.commit, first.commit)
  assert.throws(() => ref(remote, 'market'))
  assert.equal((await data<{ items: unknown[] }>(await request('/installations'))).items.length, 1)
  assert.equal((await data<{ items: unknown[] }>(await request('/market', 'member'))).items.length, 0)

  const publication = { approval: { ...approval, result: '再次确认' }, category: '办公', requestId: randomUUID() }
  assert.equal((await request(path + '/publication', 'member', 'PUT', publication)).status, 404)
  const anotherRequest = { ...publication, requestId: randomUUID() }
  const [published, duplicate] = await Promise.all([publication, anotherRequest].map(async input =>
    data<{ version: number }>(await request(path + '/publication', 'owner', 'PUT', input))))
  assert.ok(published)
  assert.equal(published.version, 1)
  assert.deepEqual(duplicate, published)
  const firstMarket = ref(remote, 'market')
  assert.equal(execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', firstMarket], { encoding: 'utf8' }).includes(`skills/${identities.owner.workspaceId}/${id}/SKILL.md`), true)
  await data(await request(path + '/publication', 'owner', 'PUT', publication))
  assert.equal(ref(remote, 'market'), firstMarket)
  assert.equal((await data<{ items: unknown[] }>(await request('/market?category=' + encodeURIComponent('办公'), 'member'))).items.length, 1)
  assert.equal((await data<{ items: unknown[] }>(await request('/market', 'other'))).items.length, 0)
  await data(await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 1 }))
  assert.equal(ref(remote, 'market'), firstMarket)

  const second = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Second version', first.commit)))
  assert.equal((await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'Stale write', first.commit))).status, 409)
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { ...publication, requestId: randomUUID() })).status, 409)
  const newRelease = { ...publication, approval: { commit: second.commit, scenario: '复盘', result: '支持行动项' }, requestId: randomUUID() }
  const v2 = await data<{ version: number }>(await request(path + '/publication', 'owner', 'PUT', newRelease))
  assert.equal(v2.version, 2)
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { ...newRelease, requestId: publication.requestId })).status, 409)
  assert.equal((await request(path + '/publication', 'owner', 'PUT', { category: '办公', version: 1, requestId: randomUUID() })).status, 409)
  assert.equal((await data<{ status: string }>(await request(path + '/publication', 'owner', 'PUT', anotherRequest))).status, 'unlisted')
  assert.notEqual(ref(remote, 'market'), firstMarket)
  const installed = await data<{ files: Array<{ content: string }> }>(await request(path + '/sources?view=installed', 'member'))
  assert.match(Buffer.from(installed.files[0]!.content, 'base64').toString(), /First version/)
  await data(await request(path + '/publication', 'owner', 'DELETE'))
  assert.equal((await data<{ status: string }>(await request(path + '/publication', 'owner', 'PUT', newRelease))).status, 'unlisted')
  assert.equal((await request(path + '/sources?view=market', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 2 })).status, 404)
  assert.deepEqual(await data(await request(path + '/sources?view=installed', 'member')), installed)
}, 60_000)
