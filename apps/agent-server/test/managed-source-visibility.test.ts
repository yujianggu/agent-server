import type { IncomingMessage, ServerResponse } from 'node:http'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { createManagedPluginService } from '../src/modules/managed-plugins/service.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { createManagedSkillService } from '../src/modules/managed-skills/service.js'
import { createManagedSkillApi } from '../src/transport/http/managed-skills.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'

const author = { userId: 'source-author' }
const member = { userId: 'source-reader' }
const input = { id: 'meeting-notes', name: '会议纪要', summary: '整理会议纪要。' }
const draft = '1'.repeat(40)
const market = '2'.repeat(40)
const snapshot = (commit = draft) => ({ commit, directories: [], files: [{ path: 'SKILL.md',
  content: Buffer.from('---\nname: meeting-notes\ndescription: Take notes\n---\nWrite a clear summary.').toString('base64') }] })

async function fixture(t: TestContext, kind: 'skill' | 'plugin') {
  const database = await openDatabase({ databaseUrl: 'sqlite::memory:' })
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(author)
  await store.ensureLocalActor(member)
  await insertOfficialMarketSources(database)
  const repository = kind === 'plugin' ? new ManagedPluginRepository(database) : new ManagedSkillRepository(database)
  const owned = await repository.create(author, input)
  const git = {
    read: vi.fn(async (_branch: string, _path: string, commit?: string) => snapshot(commit)),
    archive: vi.fn(async () => Buffer.from('archive')), write: vi.fn(), publish: vi.fn(), removeDraft: vi.fn(),
  }
  const service = kind === 'plugin' ? createManagedPluginService({ repository, git }) : createManagedSkillService({ repository, git })
  async function publish(version: number, commit: string) {
    const metadata = kind === 'plugin' ? { packageVersion: version + '.0.0', packageDigest: String(version).repeat(64) } : {}
    await repository.createVersion(author, input.id, { commit: String(version).repeat(40), ...metadata })
    await repository.install(author, input.id, { source: 'mine', version })
    await repository.publish(author, input.id, { version, categoryId: 'office', requestId: 'release-' + version }, async () => commit)
  }
  return { database, repository, owned, git, service, publish }
}

test.for(['skill', 'plugin'] as const)('rechecks the %s listing and source after reading Git', async (kind, t) => {
  const { database, service, repository, git, publish } = await fixture(t, kind)
  await publish(1, market)
  const read = () => service.sources(member, input.id, 'market')
  expect(await read()).toEqual(snapshot(market))
  git.read.mockImplementationOnce(async () => {
    await publish(2, '3'.repeat(40))
    return snapshot(market)
  })
  await expect(read()).rejects.toMatchObject({ code: kind.toUpperCase() + '_MARKET_VERSION_CHANGED' })
  git.read.mockImplementationOnce(async () => {
    await database.transaction(tx => tx.run('UPDATE market_sources SET enabled = false WHERE kind = $1', [kind]))
    return snapshot('3'.repeat(40))
  })
  await expect(read()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await database.transaction(tx => tx.run('UPDATE market_sources SET enabled = true WHERE kind = $1', [kind]))
  await repository.install(member, input.id, { source: 'market', version: 2 })
  git.read.mockImplementationOnce(async () => {
    await repository.unlist(author, input.id)
    return snapshot('3'.repeat(40))
  })
  await expect(read()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await service.sources(member, input.id, 'installed')).toEqual(snapshot('3'.repeat(40)))
})

test('rejects a draft replaced under the same code during a Git read', async t => {
  const { repository, owned, git, service } = await fixture(t, 'plugin')
  git.read.mockImplementationOnce(async () => {
    await repository.remove(author, input.id, owned.workId)
    await repository.create(author, input)
    return snapshot()
  })
  await expect(service.sources(author, input.id, 'draft')).rejects.toMatchObject({ code: 'PLUGIN_SOURCE_CONFLICT' })
})

test('rechecks ownership after creating the trial archive', async t => {
  const { repository, owned, git, service } = await fixture(t, 'skill')
  git.archive.mockImplementationOnce(async () => {
    await repository.remove(author, input.id, owned.workId)
    return Buffer.from('archive')
  })
  await expect(service.trialPackage(author, input.id, draft)).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('prevents a disabled official Git binding from returning a version', async t => {
  const { repository, git } = await fixture(t, 'plugin')
  await repository.createVersion(author, input.id, { commit: draft, packageVersion: '1.0.0', packageDigest: 'a'.repeat(64) })
  const disabled = new Error('disabled')
  const service = createManagedPluginService({ repository, git: async () => {
    if (git.read.mock.calls.length) throw disabled
    return git
  } })
  await expect(service.sources(author, input.id, 'version', 1)).rejects.toBe(disabled)
})

test('rejects source snapshots from a replaced remote or a different commit', async t => {
  const { repository, git, service, publish } = await fixture(t, 'skill')
  await publish(1, market)
  const rebound = createManagedSkillService({ repository, git: async () => ({
    ...git, remote: git.read.mock.calls.length ? 'replacement' : 'initial',
  }) })
  await expect(rebound.sources(author, input.id, 'installed')).rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED' })
  git.read.mockResolvedValue(snapshot('9'.repeat(40)))
  await expect(service.sources(author, input.id, 'installed')).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  await expect(service.sources(member, input.id, 'market')).rejects.toMatchObject({ code: 'SKILL_MARKET_VERSION_CHANGED' })
  await expect(service.sources(author, input.id, 'version', 1)).rejects.toMatchObject({ code: 'SKILL_SOURCE_CONFLICT' })
  await expect(service.trialPackage(author, input.id, draft)).rejects.toMatchObject({ code: 'SKILL_SOURCE_CONFLICT' })
  expect(git.archive).not.toHaveBeenCalled()
})

test.for(['skill', 'plugin'] as const)('checks the current session before sending %s responses', async (kind, t) => {
  const { repository, git, publish } = await fixture(t, kind)
  await publish(1, market)
  const collection = kind === 'plugin' ? 'plugins' : 'skills'
  const api = createManagedSkillApi({ repository, git }, collection)
  const revoked = new Error('revoked')
  for (const route of ['meeting-notes/sources', 'meeting-notes/sources?view=market', 'meeting-notes/sources?view=installed',
    'meeting-notes/sources?view=version&version=1', 'meeting-notes/detail', 'market', 'market/categories', 'mine',
    'installations', 'installations?scope=project', 'installations?scope=system', 'installations?scope=effective']) {
    const { pathname, searchParams } = new URL('/' + collection + '/' + route, 'https://example.org')
    const response = { writeHead: vi.fn(), end: vi.fn() } as unknown as ServerResponse
    git.read.mockClear()
    await expect(api(author, pathname, searchParams, { method: 'GET' } as IncomingMessage, response, async () => {
      if (pathname.endsWith('/sources')) expect(git.read).toHaveBeenCalledOnce()
      throw revoked
    }), route).rejects.toBe(revoked)
    expect(response.writeHead).not.toHaveBeenCalled()
    expect(response.end).not.toHaveBeenCalled()
  }
})
