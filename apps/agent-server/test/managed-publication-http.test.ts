import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { publicationOperationSchema } from '@agent-server/protocol'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { createAgentServer } from '../src/server.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'

const author = { userId: 'publication-owner' }
const other = { userId: 'publication-other' }
const id = 'weekly-review'
const commit = 'a'.repeat(40)
const marketCommit = 'b'.repeat(40)
const release = () => ({ requestId: randomUUID(), categoryId: 'office', version: 1 })
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })

async function fixture(t: TestContext, kind: 'skill' | 'plugin', enqueueBeforeStartup = false) {
  const database = await openDatabase(isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {})
  const store = new Store(database)
  const repository = kind === 'plugin' ? new ManagedPluginRepository(database) : new ManagedSkillRepository(database)
  await store.ensureLocalActor(author)
  await store.ensureLocalActor(other)
  await insertOfficialMarketSources(database)
  const owned = await repository.create(author, { id, name: 'Weekly review', summary: 'Review notes' })
  const expectedId = owned.workId!
  const source = { directories: [], files: [
    file(kind === 'plugin' ? 'skills/weekly-review/SKILL.md' : 'SKILL.md', '---\nname: weekly-review\ndescription: Weekly review\n---\nRead notes.'),
    ...(kind === 'plugin' ? [file('.codex-plugin/plugin.json', JSON.stringify({ name: id, version: '1.0.0', skills: './skills/' }))] : []),
  ] }
  const plugin = kind === 'plugin' ? validateManagedPlugin(id, source, true) : undefined
  await repository.createVersion(author, id, { commit, ...plugin })
  await repository.install(author, id, { source: 'mine', version: 1 })
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected Git call') }
  const publish = vi.fn(async (_branch: string, _path: string, draft: string, _marketPath: string,
    _base: string | null, _message: string, beforePush?: () => Promise<void>) => {
    if (draft !== commit || !beforePush) throw new Error('Missing fixed version or push fence')
    await beforePush()
    return { ...source, commit: marketCommit }
  })
  const git = vi.fn(async () => ({
    read: async () => ({ commit: null, directories: [], files: [] }), publish,
    write: unexpected, removeDraft: unexpected, archive: unexpected,
  }))
  let resume!: () => void
  const startup = new Promise<void>(resolve => { resume = resolve })
  if (enqueueBeforeStartup) await repository.enqueuePublication(author, id, release(), owned.workId)
  else vi.spyOn(repository, 'recoverPublications').mockImplementationOnce(() => startup)
  const options = { repository, git }
  const app = createAgentServer({ store, provider: new MockProvider(),
    ...(kind === 'skill' ? { managedSkills: options } : { managedPlugins: options }),
    identity: req => req.headers.authorization === 'other' ? other : author })
  t.onTestFinished(async () => { resume(); await app.close() })
  const origin = await app.start(0)
  const endpoint = origin + '/api/v1/' + kind + 's/' + id + '/publication-operation'
  const request = async (method = 'GET', body?: unknown, workId: string | null = expectedId, actor = 'author', query = '') =>
    fetch(endpoint + query, { method, headers: { authorization: actor, 'content-type': 'application/json',
      ...(workId === null ? {} : { ['x-' + kind + '-id']: workId }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { request, resume, publish, git, repository }
}

async function operation(response: Response, status = 200) {
  const body = await response.json() as { success: boolean; data: unknown }
  expect(response.status, JSON.stringify(body)).toBe(status)
  expect(body.success).toBe(true)
  const value = publicationOperationSchema.nullable().parse(body.data)
  expect(body.data).toEqual(value)
  return value
}

for (const kind of ['skill', 'plugin'] as const) {
  test(kind + ' operation validates author, exact work and payload before queueing, cancelling and waking recovery', async t => {
    const { request, resume, publish, git, repository } = await fixture(t, kind)
    const first = release()
    expect(await operation(await request())).toBeNull()
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const body = method === 'GET' ? undefined : method === 'PUT' ? first : { requestId: first.requestId }
      expect((await request(method, body, null)).status).toBe(400)
      expect((await request(method, body, '9999999')).status).toBe(409)
      expect((await request(method, body, undefined, 'other')).status).toBe(404)
      expect((await request(method, body, undefined, 'author', '?unexpected=1')).status).toBe(400)
    }
    expect((await request('PUT', { ...first, commit })).status).toBe(400)
    expect((await request('DELETE', first)).status).toBe(400)
    expect(await operation(await request('PUT', first), 202)).toMatchObject({ ...first, status: 'pending' })
    expect(await operation(await request('PUT', first), 202)).toMatchObject({ ...first, status: 'pending' })
    expect((await request('DELETE', { requestId: randomUUID() })).status).toBe(409)
    expect(await operation(await request())).toMatchObject({ ...first, status: 'pending' })
    expect(await operation(await request('DELETE', { requestId: first.requestId }))).toMatchObject({ ...first, status: 'cancelled' })
    expect(git).not.toHaveBeenCalled()
    const next = release()
    expect(await operation(await request('PUT', next), 202)).toMatchObject({ ...next, status: 'pending' })
    resume()
    await vi.waitFor(async () => expect(await operation(await request())).toMatchObject({ ...next, status: 'completed' }))
    expect(await repository.publication(author, id)).toMatchObject({ version: 1, commit: marketCommit })
    expect(publish).toHaveBeenCalledTimes(1)
  })
}

test('recovers already queued work as soon as the server starts', async t => {
  const { request, publish } = await fixture(t, 'skill', true)
  await vi.waitFor(async () => expect(await operation(await request())).toMatchObject({ status: 'completed' }))
  expect(publish).toHaveBeenCalledTimes(1)
})
