import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'vitest'
import type { ConversationDetail, FileRef, Submission } from '@agent-server/protocol'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/mock.js'
import type { LibraryService } from '../src/modules/library/service.js'
import type { ProviderInput } from '../src/modules/turns/ports/turn-provider.js'
import { createAgentServer } from '../src/server.js'
import { ServiceError } from '../src/service-error.js'

const sourceId = '6b0267fc-84e5-4017-9e4e-ae75d84e6b10'
const spaceId = '46d0667e-8257-43b8-8299-b2b94917a309'
const otherSpaceId = '44fbcdbc-918b-4c16-a76b-6991bdcf2521'
const itemId = '681652dd-95ec-47c1-9bb7-c4fc6a364497'
const versionId = 'e7ac4ebe-2bfa-42e2-8812-26ee99a21a8e'
const fileRefs: FileRef[] = [{ kind: 'library-version', id: versionId }]
const first = { providerId: 'codex' as const, text: '总结本期资料', librarySpaceId: spaceId, fileRefs }

async function fixture(t: TestContext) {
  const member = { workspaceId: randomUUID(), userId: randomUUID() }
  const owner = { workspaceId: member.workspaceId, userId: randomUUID() }
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database, member.userId)
  let cleanup = () => store.close()
  t.onTestFinished(() => cleanup())
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  await database.transaction(async (tx) => {
    await tx.rows('INSERT INTO library_sources (workspace_id,source_id,kind) VALUES ($1,$2,$3)', [member.workspaceId, sourceId, 'model'])
    for (const id of [spaceId, otherSpaceId]) {
      await tx.rows('INSERT INTO library_spaces (workspace_id,space_id,source_id,name,name_key) VALUES ($1,$2,$3,$4,$4)', [member.workspaceId, id, sourceId, id])
      await tx.rows("INSERT INTO library_space_memberships (workspace_id,space_id,user_id,role) VALUES ($1,$2,$3,'owner'),($1,$2,$4,'member')",
        [member.workspaceId, id, owner.userId, member.userId])
    }
    await tx.rows("INSERT INTO library_items (workspace_id,item_id,source_id,name,item_type) VALUES ($1,$2,$3,'notes.md','markdown')", [member.workspaceId, itemId, sourceId])
    await tx.rows("INSERT INTO library_item_versions (workspace_id,version_id,item_id,revision,name,can_read) VALUES ($1,$2,$3,'1','notes.md',true)", [member.workspaceId, versionId, itemId])
    await tx.rows('INSERT INTO library_space_items (workspace_id,source_id,space_id,item_id) VALUES ($1,$2,$3,$4)',
      [member.workspaceId, sourceId, spaceId, itemId])
  })
  return { store, member, owner, database, closeWith: (close: () => Promise<void>) => { cleanup = close } }
}

const code = (expected: string) => (error: unknown) => error instanceof ServiceError && error.code === expected

test('scoped chats stay personal and reject wrong-space versions, retries and stale access', async (t) => {
  const { store, member, owner, database } = await fixture(t)
  await assert.rejects(store.submit(member, 'wrong-space', { ...first, librarySpaceId: otherSpaceId }), code('NOT_FOUND'))
  const submitted = await store.submit(member, 'first', first)
  assert.deepEqual((await store.detail(member, submitted.conversationId, 20)).messages[0]?.fileRefs, fileRefs)
  assert.equal((await store.detail(member, submitted.conversationId, 20)).conversation.librarySpaceId, spaceId)
  assert.deepEqual((await store.list(member, { view: 'library-space', librarySpaceId: spaceId, limit: 10 })).items.map((item) => item.id), [submitted.conversationId])
  assert.equal((await store.list(member, { view: 'library-space', librarySpaceId: otherSpaceId, limit: 10 })).items.length, 0)
  await assert.rejects(store.detail(owner, submitted.conversationId, 20), code('NOT_FOUND'))

  const original = (await store.claim('worker', 10_000))!
  await store.bindThread(original, randomUUID())
  const libraryInputs = [{ versionId, characters: 3, digest: 'a'.repeat(64) }]
  await store.beginDispatch(original, libraryInputs)
  await store.finish(original, 'failed', 'UPSTREAM_UNAVAILABLE')
  const retry = await store.submit(member, 'retry', { retryOfTurnId: submitted.turnId }, submitted.conversationId)
  const next = (await store.claim('worker', 10_000))!
  assert.equal(next.turnId, retry.turnId)
  assert.deepEqual(next.fileRefs, fileRefs)
  assert.deepEqual(next.previousLibraryInputs, libraryInputs)

  await database.transaction((tx) => tx.rows('UPDATE library_space_memberships SET active = false WHERE workspace_id = $1 AND space_id = $2 AND user_id = $3',
    [member.workspaceId, spaceId, member.userId]))
  await assert.rejects(store.beginDispatch(next, libraryInputs), code('NOT_FOUND'))
  await assert.rejects(store.detail(member, submitted.conversationId, 20), code('NOT_FOUND'))
  await assert.rejects(store.events(member, submitted.conversationId, 0), code('NOT_FOUND'))
  assert.equal((await store.list(member, { limit: 10 })).items.length, 0)
})

test('the execution boundary rechecks library permissions immediately before dispatch', async (t) => {
  const { store, member, closeWith } = await fixture(t)
  let allowed = true
  let dispatched = false
  let validatedSpace: string | null | undefined
  class RevokingProvider extends MockProvider {
    override run(input: ProviderInput) {
      assert.match(input.text, /固定版本/)
      allowed = false
      return super.run({
        ...input,
        async beforeDispatch() {
          await input.beforeDispatch()
          dispatched = true
        },
      })
    }
  }
  const library = {
    async prepareRefs(_actor: unknown, refs: FileRef[], requestedSpace?: string | null) {
      assert.deepEqual(refs, fileRefs)
      validatedSpace = requestedSpace
      if (!allowed) throw new ServiceError('NOT_FOUND', 404)
    },
    async resolveVersions() {
      return [{ name: 'notes.md', text: '固定版本' }]
    },
  } as unknown as LibraryService
  const server = createAgentServer({ store, provider: new RevokingProvider(), identity: () => member, library, allowLibraryExecution: true, pollMs: 15 })
  closeWith(server.close)
  const origin = await server.start(0)
  const options = await fetch(origin + '/api/v1/home/options')
  assert.equal((await options.json() as { data: { capabilities: { libraryVersions?: boolean } } }).data.capabilities.libraryVersions, true)
  const response = await fetch(origin + '/api/v1/conversations', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'first' }, body: JSON.stringify(first),
  })
  assert.equal(response.status, 201)
  const { data } = await response.json() as { data: Submission }
  let detail: ConversationDetail | undefined
  for (let attempt = 0; attempt < 30; attempt++) {
    detail = await store.detail(member, data.conversationId, 20)
    if (detail.turns.at(-1)?.status === 'failed') break
    await delay(20)
  }
  assert.equal(detail?.turns.at(-1)?.status, 'failed')
  assert.equal(detail?.turns.at(-1)?.errorCode, 'NOT_FOUND')
  assert.equal(dispatched, false)
  assert.equal(validatedSpace, spaceId)
  assert.equal((await fetch(origin + '/api/v1/conversations/' + data.conversationId)).status, 404)
  assert.equal((await fetch(origin + '/api/v1/conversations/' + data.conversationId + '/events')).status, 404)
})

test('the real-provider safety gate applies before any library or provider calls', async (t) => {
  const { store, member, closeWith } = await fixture(t)
  let used = false
  class UnexpectedProvider extends MockProvider {
    override run(input: ProviderInput) {
      used = true
      return super.run(input)
    }
  }
  const library = { async prepareRefs() { used = true } } as unknown as LibraryService
  const server = createAgentServer({ store, provider: new UnexpectedProvider(), identity: () => member, library, pollMs: 15 })
  closeWith(server.close)
  const origin = await server.start(0)
  const response = await fetch(origin + '/api/v1/conversations', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'first' }, body: JSON.stringify(first),
  })
  assert.equal(response.status, 422)
  assert.equal((await response.json() as { error: { code: string } }).error.code, 'LIBRARY_EXECUTION_DISABLED')
  assert.equal(used, false)
  assert.equal((await store.list(member, { limit: 10 })).items.length, 0)
})

for (const route of ['', '/messages', '/events']) {
  test(`blocks captured chat data when access is revoked during source permissions: ${route || 'detail'}`, async (t) => {
    const { store, member, database, closeWith } = await fixture(t)
    const submitted = await store.submit(member, 'captured-chat', first)
    let checked = false
    const library = {
      async prepareRefs() {
        await database.transaction((tx) => tx.rows(`
          UPDATE library_space_memberships SET active = false
          WHERE workspace_id = $1 AND space_id = $2 AND user_id = $3
        `, [member.workspaceId, spaceId, member.userId]))
        checked = true
      },
    } as unknown as LibraryService
    const server = createAgentServer({ store, provider: new MockProvider(), identity: () => member, library, pollMs: 15 })
    closeWith(server.close)
    const origin = await server.start(0)
    const result = await fetch(`${origin}/api/v1/conversations/${submitted.conversationId}${route}`)
    await result.body?.cancel()
    assert.equal(checked, true)
    assert.equal(result.status, 404)
  })
}

test('an existing SSE stream withholds its next batch when membership is revoked during the source check', async (t) => {
  const { store, member, database, closeWith } = await fixture(t)
  const submitted = await store.submit(member, 'captured-chat', first)
  await store.stop(member, submitted.conversationId, submitted.turnId)
  const cursor = (await store.detail(member, submitted.conversationId, 20)).cursor
  let checked = 0
  const library = {
    async prepareRefs() {
      checked++
      if (checked !== 2) return
      await database.transaction((tx) => tx.rows(`
        UPDATE library_space_memberships SET active = false
        WHERE workspace_id = $1 AND space_id = $2 AND user_id = $3
      `, [member.workspaceId, spaceId, member.userId]))
    },
  } as unknown as LibraryService
  const server = createAgentServer({ store, provider: new MockProvider(), identity: () => member, library, pollMs: 15 })
  closeWith(server.close)
  const origin = await server.start(0)
  const response = await fetch(`${origin}/api/v1/conversations/${submitted.conversationId}/events?after=${cursor}`, { signal: AbortSignal.timeout(5_000) })
  assert.equal(response.status, 200)
  await store.submit(member, 'next-chat', { text: '随后加入的资料消息' }, submitted.conversationId)
  assert.equal(await response.text(), '')
  assert.equal(checked, 2)
})
