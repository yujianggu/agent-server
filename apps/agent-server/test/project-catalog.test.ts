import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer as httpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { LibraryItem } from '@agent-server/protocol'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { insertWithIdentity } from '../src/adapters/persistence/generated-identity.js'
import { Store } from '../src/adapters/persistence/index.js'
import type { Actor } from '../src/modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../src/service-error.js'
import { createProjectApi } from '../src/transport/http/projects.js'

test('links catalog versions for the project owner and rejects other users with access to the item', async (t) => {
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  const workspaceId = randomUUID()
  const owner = { workspaceId, userId: randomUUID() }
  const member = { workspaceId, userId: randomUUID() }
  const outsider = { workspaceId, userId: randomUUID() }
  for (const actor of [owner, member, outsider]) await store.ensureLocalActor(actor)
  const project = await store.projectManagement.create(owner, randomUUID(), {
    name: '质量项目', description: '项目所有权与资料权限分别校验', icon: 'folder',
  })
  const legacyId = randomUUID()
  const itemName = '质量巡检.md'
  const { sourceId, itemId } = await database.transaction(async tx => {
    const sourceId = await insertWithIdentity(tx, "INSERT INTO library_sources (workspace_id,kind) VALUES ($1,'model')", [workspaceId])
    assert.ok(sourceId)
    const itemId = await insertWithIdentity(tx, "INSERT INTO library_items (workspace_id,source_id,name,item_type) VALUES ($1,$2,$3,'markdown')",
      [workspaceId, sourceId, itemName])
    assert.ok(itemId)
    await tx.run(`INSERT INTO library_legacy_ids (workspace_id,resource_type,legacy_id,resource_id)
      VALUES ($1,'item',$2,$3)`, [workspaceId, legacyId, itemId])
    return { sourceId, itemId }
  })
  let item: LibraryItem = {
    id: itemId, sourceId, type: 'markdown', name: itemName, updatedAt: new Date().toISOString(),
    versionId: '9007199254740993', spaceIds: [], canPreview: true, canUseInChat: true,
  }
  const allowed = new Set<string>([owner.userId, member.userId, outsider.userId])
  let detailReads = 0
  async function authorizedItem(actor: Actor, fileId: string) {
    if (actor.workspaceId !== workspaceId || !allowed.has(actor.userId) || (fileId !== item.id && fileId !== legacyId)) {
      throw new ServiceError('NOT_FOUND', 404)
    }
    return item
  }
  const library = {
    async item(actor: Actor, fileId: string) {
      detailReads++
      return authorizedItem(actor, fileId)
    },
    itemSummary: authorizedItem,
    async preview(actor: Actor, fileId: string, versionId?: string) {
      const current = await authorizedItem(actor, fileId)
      assert.equal(current.canPreview, true)
      assert.equal(versionId, current.versionId)
      return { name: current.name, text: `正文 ${versionId}` }
    },
  }
  const api = createProjectApi(store.projectManagement, store, undefined, library, true)
  const server = httpServer((request, response) => {
    const actor = [owner, member, outsider].find((user) => user.userId === request.headers['x-test-actor']) ?? owner
    void api(actor, request.url ?? '/', request, response).catch((error: unknown) => {
      response.writeHead(error instanceof ServiceError ? error.status : 500)
      response.end(error instanceof Error ? error.message : String(error))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.onTestFinished(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))
  const files = `http://127.0.0.1:${(server.address() as AddressInfo).port}/projects/${project.id}/files`
  const read = (actor = owner, fileId?: string) => fetch(files + (fileId ? `/${fileId}` : ''), {
    headers: { 'x-test-actor': actor.userId },
  })
  const link = (actor = owner, fileId = item.id) => fetch(files, {
    method: 'POST', headers: { 'x-test-actor': actor.userId, 'content-type': 'application/json' },
    body: JSON.stringify({ fileId }),
  })
  async function data(response: Promise<Response>) {
    const result = await response
    assert.equal(result.status, 200, result.ok ? undefined : await result.text())
    return (await result.json() as { data: unknown }).data
  }
  const projected = () => ({ id: item.id, name: item.name, kind: 'catalog', versionId: item.versionId, canPreview: true, canUseInChat: true })
  const listing = (items: unknown[] = []) => ({ available: true, catalogAvailable: true, legacyAvailable: false, items })

  assert.deepEqual(await data(read()), listing())
  assert.equal((await read(owner, item.id)).status, 404)
  assert.equal((await link(outsider)).status, 403)
  assert.equal((await link(member)).status, 403)
  assert.deepEqual(await data(link(owner, legacyId)), projected())
  assert.deepEqual(await data(link()), projected())
  const readsBeforeList = detailReads
  assert.deepEqual(await data(read()), listing([projected()]))
  assert.equal((await read(member)).status, 403)
  assert.equal((await read(member, item.id)).status, 403)
  assert.equal((await read(outsider)).status, 403)
  assert.equal(detailReads, readsBeforeList)

  item = { ...item, versionId: '9007199254740994', name: '新版质量巡检.md' }
  assert.deepEqual(await data(read()), listing([projected()]))
  assert.deepEqual(await data(read(owner, item.id)), { ...projected(), text: `正文 ${item.versionId}` })
  assert.deepEqual(await data(read(owner, legacyId)), { ...projected(), text: `正文 ${item.versionId}` })
  allowed.delete(owner.userId)
  assert.deepEqual(await data(read()), listing())
  assert.equal((await read(owner, item.id)).status, 404)
  allowed.add(owner.userId)

  item = { ...item, versionId: null, canPreview: false, canUseInChat: false, sourceUrl: 'https://example.com/table' }
  assert.deepEqual(await data(read(owner, item.id)), {
    id: item.id, name: item.name, kind: 'catalog', canPreview: false, canUseInChat: false, sourceUrl: item.sourceUrl, text: '',
  })
})
