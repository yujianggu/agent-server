import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('pins a private install, publishes a market snapshot and preserves old installs after an update and unlisting', async t => {
  const { request, remote, identities } = await start(t)
  const id = 'minutes-' + randomUUID()
  const path = '/' + id
  await data(await request('', 'owner', 'POST', { id, name: '会议纪要', summary: '整理会议' }), 201)
  assert.equal((await request('', 'other', 'POST', { id, name: '会议纪要', summary: '另一个工作区' })).status, 409)
  assert.equal((await request(path, 'owner', 'PATCH', { id: 'new-id', name: '会议纪要', summary: '整理会议' })).status, 400)
  assert.equal((await request(path + '/sources', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 })).status, 404)

  const first = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', skillFiles(id, 'First version')))
  assert.equal((await request(path + '/versions', 'owner', 'POST', { commit: first.commit })).status, 400)
  const v1 = await data<{ version: number }>(await request(path + '/versions', 'owner', 'POST', { commit: first.commit, scenario: '周会', result: '正确整理决议' }), 201)
  assert.equal(v1.version, 1)
  await data(await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 }))
  assert.throws(() => ref(remote, 'market'))
  assert.equal((await data<{ items: unknown[] }>(await request('/installations'))).items.length, 1)
  assert.equal((await data<{ items: unknown[] }>(await request('/market', 'member'))).items.length, 0)

  const publication = { version: 1, category: '办公', requestId: randomUUID() }
  await data(await request(path + '/publication', 'owner', 'PUT', publication))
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
  await data(await request(path + '/versions', 'owner', 'POST', { commit: second.commit, scenario: '复盘', result: '支持行动项' }), 201)
  await data(await request(path + '/publication', 'owner', 'PUT', { ...publication, version: 2, requestId: randomUUID() }))
  assert.notEqual(ref(remote, 'market'), firstMarket)
  const installed = await data<{ files: Array<{ content: string }> }>(await request(path + '/sources?view=installed', 'member'))
  assert.match(Buffer.from(installed.files[0]!.content, 'base64').toString(), /First version/)
  await data(await request(path + '/publication', 'owner', 'DELETE'))
  assert.equal((await request(path + '/sources?view=market', 'member')).status, 404)
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 2 })).status, 404)
  assert.deepEqual(await data(await request(path + '/sources?view=installed', 'member')), installed)
}, 60_000)
